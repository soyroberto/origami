'use strict';

const { Readable, Transform } = require('node:stream');

const MANIFEST_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_MAX_BYTES = 50 * 1024 * 1024;
const MAX_PATHS = 100000;
const CACHE_TTL_MS = 60000;
// The final negative lookahead also rejects a trailing newline (unlike $ alone).
const LIBRARY_ID = /^[a-z0-9][a-z0-9_-]{0,47}$(?![\s\S])/;
const INDEX_NAME = 'photos/onedrive/libraries.json';
const INDEX_MAX_BYTES = 4096;
const ACCOUNT_NAME = /^[a-z0-9]{3,24}$(?![\s\S])/;
const CONTENT_TYPES = Object.freeze({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif'
});
const NOT_FOUND_CODES = new Set(['BlobNotFound', 'ContainerNotFound', 'ResourceNotFound']);

class BlobSourceError extends Error {
  constructor(status, code) {
    const notFound = status === 404 && code === 'BLOB_NOT_FOUND';
    super(notFound ? 'Blob not found' : 'Blob source unavailable');
    this.name = 'BlobSourceError';
    this.status = notFound ? 404 : 503;
    this.code = notFound ? 'BLOB_NOT_FOUND' : 'BLOB_UNAVAILABLE';
    // No Azure message, URL, headers, credential details, or cause is retained.
  }
}

function unavailable() {
  return new BlobSourceError(503, 'BLOB_UNAVAILABLE');
}

function sanitized(error) {
  if (error instanceof BlobSourceError) return new BlobSourceError(error.status, error.code);
  if (error && error.statusCode === 404 && NOT_FOUND_CODES.has(error.code)) {
    return new BlobSourceError(404, 'BLOB_NOT_FOUND');
  }
  return unavailable();
}

function checkAbort(signal) {
  if (signal && (signal.aborted || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw unavailable();
  }
}

function validPhotoName(name, photoName) {
  return typeof name === 'string' && photoName.test(name);
}

// Own the upstream stream until close, including client cancellation. Upstream
// errors stay private; only our sanitized errors reach consumers. No full-photo
// buffering, SDK stream retries, or content-type trust is involved.
function boundedStream(raw, expectedBytes, maxBytes, signal) {
  if (!(raw instanceof Readable)) throw unavailable();

  let received = 0;
  let output;
  const removeRawListeners = () => {
    raw.removeListener('error', onRawError);
    raw.removeListener('close', onRawClose);
  };
  const onRawError = (error) => output.destroy(sanitized(error));
  const onRawClose = () => {
    if (!raw.readableEnded && !output.destroyed) output.destroy(unavailable());
    removeRawListeners();
  };
  const onAbort = () => output.destroy(unavailable());
  const absorbEarlyError = () => {};

  output = new Transform({
    // Accept unexpected upstream chunks only so they can fail with our error,
    // not an uncaught Node pipe TypeError; the returned stream stays byte-mode.
    writableObjectMode: true,
    writableHighWaterMark: 1,
    readableHighWaterMark: 64 * 1024,
    transform(chunk, encoding, callback) {
      let bytes;
      if (Buffer.isBuffer(chunk)) bytes = chunk;
      else if (chunk instanceof Uint8Array) bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      else if (typeof chunk === 'string') bytes = Buffer.from(chunk);
      else return callback(unavailable());
      received += bytes.length;
      if (received > maxBytes || received > expectedBytes) return callback(unavailable());
      callback(null, bytes);
    },
    flush(callback) {
      callback(received === expectedBytes && received > 0 ? null : unavailable());
    },
    destroy(error, callback) {
      if (signal) signal.removeEventListener('abort', onAbort);
      raw.unpipe(output);
      // Do not pass a potentially private consumer/upstream error to Azure.
      if (!raw.destroyed) raw.destroy();
      // Keep the private-error handler until upstream close. raw.closed can be
      // true BEFORE a queued error/close fires, so it is not a cleanup signal.
      callback(error ? sanitized(error) : null);
    }
  });
  // An abort can occur before the caller attaches its own error handler.
  output.once('error', absorbEarlyError);
  output.once('close', () => output.removeListener('error', absorbEarlyError));
  raw.on('error', onRawError);
  raw.once('close', onRawClose);
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  if (raw.destroyed || raw.readableEnded || (signal && signal.aborted)) {
    // A closed stream may already have emitted close, or have it queued. Keep
    // our error handler through the next event-loop turn, then remove it.
    if (raw.closed) setImmediate(removeRawListeners);
    output.destroy(unavailable());
    throw unavailable();
  }
  raw.pipe(output);
  return output;
}

function validatedManifest(data, photoName) {
  if (!data || Array.isArray(data) || data.version !== 1 || !Array.isArray(data.images) || data.images.length > MAX_PATHS) {
    throw unavailable();
  }
  const images = [];
  const seen = new Set();
  // Validate every entry; an invalid tail
  // must never turn an untrusted manifest into a partially valid allowlist.
  for (const name of data.images) {
    if (!validPhotoName(name, photoName)) throw unavailable();
    if (!seen.has(name)) {
      seen.add(name);
      images.push(name);
    }
  }
  return Object.freeze({ version: 1, images: Object.freeze(images) });
}

function managedContainer(accountName, containerClient) {
  try {
    // containerClient is an explicit unit-test seam, never a production config
    // option or request input. Production always uses Managed Identity alone.
    if (containerClient === undefined) {
      if (typeof accountName !== 'string' || !ACCOUNT_NAME.test(accountName)) throw unavailable();
      // Lazy loading keeps offline injection independent of installed Azure SDKs.
      const { ManagedIdentityCredential } = require('@azure/identity');
      const { BlobServiceClient } = require('@azure/storage-blob');
      const service = new BlobServiceClient(
        'https://' + accountName + '.blob.core.windows.net',
        new ManagedIdentityCredential(),
        { retryOptions: { maxTries: 2 } }
      );
      containerClient = service.getContainerClient('$web');
    }
    if (!containerClient || typeof containerClient.getBlobClient !== 'function') throw unavailable();
    return containerClient;
  } catch (error) {
    throw sanitized(error);
  }
}

async function readBlob(containerClient, name, maxBytes, signal) {
  checkAbort(signal);
  const blob = containerClient.getBlobClient(name);
  const properties = await blob.getProperties({ abortSignal: signal });
  checkAbort(signal);
  const length = properties && properties.contentLength;
  const etag = properties && properties.etag;
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxBytes || typeof etag !== 'string' || !etag) throw unavailable();
  const response = await blob.download(0, undefined, {
    abortSignal: signal, conditions: { ifMatch: etag }, maxRetryRequests: 0
  });
  const stream = boundedStream(response && response.readableStreamBody, length, maxBytes, signal);
  return { stream, contentLength: length };
}

function validatedLibraryIndex(data) {
  if (!data || Array.isArray(data) || Object.keys(data).sort().join(',') !== 'libraries,version' || data.version !== 1 ||
      !Array.isArray(data.libraries) || data.libraries.length > 20 ||
      !data.libraries.every(id => typeof id === 'string' && LIBRARY_ID.test(id)) ||
      new Set(data.libraries).size !== data.libraries.length) throw unavailable();
  return Object.freeze({ version: 1, libraries: Object.freeze([...data.libraries]) });
}

function createLibraryIndexSource({ accountName, containerClient, now = Date.now } = {}) {
  containerClient = managedContainer(accountName, containerClient);
  let cache = null, pending = null;
  async function index(signal) {
    checkAbort(signal);
    if (cache && now() < cache.expiresAt) return { version: 1, libraries: [...cache.value.libraries] };
    cache = null; // Missing/corrupt refresh never serves the previous allowlist.
    if (!pending) {
      pending = (async () => {
        try {
          // Own a bounded shared read; a disconnected request cannot cancel
          // another client's refresh, and concurrent requests coalesce.
          const timeout = AbortSignal.timeout(5000);
          const { stream } = await readBlob(containerClient, INDEX_NAME, INDEX_MAX_BYTES, timeout);
          const chunks = [];
          for await (const chunk of stream) chunks.push(chunk);
          checkAbort(timeout);
          const value = validatedLibraryIndex(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          cache = { value, expiresAt: now() + CACHE_TTL_MS };
          return value;
        } catch (error) { cache = null; throw sanitized(error); }
      })();
    }
    const current = pending;
    try {
      const value = await current;
      checkAbort(signal);
      return { version: 1, libraries: [...value.libraries] };
    } finally { if (pending === current) pending = null; }
  }
  return { index };
}

function createBlobSource({ accountName, libraryId = 'spotify', containerClient } = {}) {
  if (typeof libraryId !== 'string' || !LIBRARY_ID.test(libraryId)) throw unavailable();
  containerClient = managedContainer(accountName, containerClient);
  const manifestName = 'photos/onedrive/' + libraryId + '/gallery.json';
  const photoName = new RegExp('^photos/onedrive/' + libraryId + '/[a-f0-9]{64}\\.(jpg|jpeg|png|webp|gif|avif)$(?![\\s\\S])');
  let cache = null;
  let refreshEpoch = 0;

  async function manifest(signal) {
    checkAbort(signal);
    if (cache && Date.now() < cache.expiresAt) {
      return { version: 1, images: [...cache.value.images] };
    }
    // Expired data is discarded BEFORE I/O; failures never serve stale data.
    cache = null;
    const epoch = ++refreshEpoch;
    try {
      const { stream } = await readBlob(containerClient, manifestName, MANIFEST_MAX_BYTES, signal);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      checkAbort(signal);
      const value = validatedManifest(JSON.parse(Buffer.concat(chunks).toString('utf8')), photoName);
      // An older concurrent refresh cannot overwrite a newer failure/success.
      if (epoch === refreshEpoch) cache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
      return { version: 1, images: [...value.images] };
    } catch (error) {
      if (epoch === refreshEpoch) cache = null;
      throw sanitized(error);
    }
  }

  async function openPhoto(blobName, signal) {
    try {
      checkAbort(signal);
      if (!validPhotoName(blobName, photoName)) throw unavailable();
      const current = await manifest(signal);
      if (!current.images.includes(blobName)) throw unavailable();
      const result = await readBlob(containerClient, blobName, PHOTO_MAX_BYTES, signal);
      const extension = photoName.exec(blobName)[1];
      return { ...result, contentType: CONTENT_TYPES[extension] };
    } catch (error) {
      throw sanitized(error);
    }
  }

  return { manifest, openPhoto };
}

module.exports = { createBlobSource, createLibraryIndexSource, validatedLibraryIndex, BlobSourceError };
