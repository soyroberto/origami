'use strict';

const { Readable, Transform } = require('node:stream');
const { upstreamReason } = require('./diagnostics.cjs');

const MANIFEST_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_MAX_BYTES = 50 * 1024 * 1024;
const MAX_PATHS = 100000;
const CACHE_TTL_MS = 60000;
// The final negative lookahead also rejects a trailing newline (unlike $ alone).
const LIBRARY_ID = /^[a-z0-9][a-z0-9_-]{0,47}$(?![\s\S])/;
const INDEX_NAME = 'photos/onedrive/libraries.json';
const INDEX_MAX_BYTES = 4096;
const ACCOUNT_NAME = /^[a-z0-9]{3,24}$(?![\s\S])/;
const METADATA_TTL_MS = 30000;
const METADATA_NEGATIVE_TTL_MS = 5000;
const METADATA_CACHE_SIZE = 64;
const METADATA_TIMEOUT_MS = 5000;
const CONTENT_TYPES = Object.freeze({
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif'
});
const NOT_FOUND_CODES = new Set(['BlobNotFound', 'ContainerNotFound', 'ResourceNotFound']);

class BlobSourceError extends Error {
  constructor(status, code, reason = 'unavailable') {
    const notFound = status === 404 && code === 'BLOB_NOT_FOUND';
    super(notFound ? 'Blob not found' : 'Blob source unavailable');
    this.name = 'BlobSourceError';
    this.status = notFound ? 404 : 503;
    this.code = notFound ? 'BLOB_NOT_FOUND' : 'BLOB_UNAVAILABLE';
    this.upstreamReason = upstreamReason({ upstreamReason: reason });
    // No Azure message, URL, headers, credential details, or cause is retained.
  }
}

function unavailable(error) {
  return new BlobSourceError(503, 'BLOB_UNAVAILABLE', error ? upstreamReason(error) : 'unavailable');
}

function sanitized(error) {
  if (error instanceof BlobSourceError) return new BlobSourceError(error.status, error.code, error.upstreamReason);
  if (error && error.statusCode === 404 && NOT_FOUND_CODES.has(error.code)) {
    return new BlobSourceError(404, 'BLOB_NOT_FOUND', 'not_found');
  }
  return unavailable(error);
}

function checkAbort(signal) {
  if (signal && (signal.aborted || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw unavailable();
  }
}

function validPhotoName(name, photoName) {
  return typeof name === 'string' && photoName.test(name);
}

function discardResponse(response) {
  const raw = response && response.readableStreamBody;
  if (!(raw instanceof Readable)) return;
  const absorb = () => {};
  const cleanup = () => { raw.removeListener('error', absorb); raw.removeListener('close', cleanup); };
  raw.on('error', absorb);
  raw.once('close', cleanup);
  // destroyed/closed may already be true with a private error still queued.
  if (raw.closed) setImmediate(cleanup);
  if (!raw.destroyed) raw.destroy();
}

// Bound waits even if an injected SDK ignores abort. A late download is owned
// and destroyed; it cannot leak bytes, private errors, or repopulate caches.
function abortable(work, signal, discard) {
  if (!signal) return Promise.resolve(work);
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(unavailable());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    Promise.resolve(work).then(value => {
      if (settled) { if (discard) discard(value); return; }
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, error => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

// Own the upstream stream until close, including client cancellation. Upstream
// errors stay private; only our sanitized errors reach consumers. No full-photo
// buffering, SDK stream retries, or content-type trust is involved.
function boundedStream(raw, expectedBytes, maxBytes, signal, sanitize = sanitized) {
  if (!(raw instanceof Readable)) throw unavailable();

  let received = 0;
  let output;
  const removeRawListeners = () => {
    raw.removeListener('error', onRawError);
    raw.removeListener('close', onRawClose);
  };
  const onRawError = (error) => output.destroy(sanitize(error));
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
      callback(error ? sanitize(error) : null);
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

async function readBlob(containerClient, name, maxBytes, signal, sanitize = sanitized) {
  checkAbort(signal);
  const blob = containerClient.getBlobClient(name);
  const properties = await abortable(blob.getProperties({ abortSignal: signal }), signal);
  checkAbort(signal);
  const length = properties && properties.contentLength;
  const etag = properties && properties.etag;
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxBytes || typeof etag !== 'string' || !etag) throw unavailable();
  const response = await abortable(blob.download(0, undefined, {
    abortSignal: signal, conditions: { ifMatch: etag }, maxRetryRequests: 0
  }), signal, discardResponse);
  const stream = boundedStream(response && response.readableStreamBody, length, maxBytes, signal, sanitize);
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

function createBlobSource({ accountName, libraryId = 'spotify', containerClient, now = () => Date.now() } = {}) {
  if (typeof libraryId !== 'string' || !LIBRARY_ID.test(libraryId)) throw unavailable();
  containerClient = managedContainer(accountName, containerClient);
  const manifestName = 'photos/onedrive/' + libraryId + '/gallery.json';
  const photoName = new RegExp('^photos/onedrive/' + libraryId + '/[a-f0-9]{64}\\.(jpg|jpeg|png|webp|gif|avif)$(?![\\s\\S])');
  let cache = null;
  let refreshEpoch = 0;
  let activeMetadata = 0;
  const metadataCache = new Map();
  const metadataRefreshes = new Map();

  async function manifest(signal) {
    checkAbort(signal);
    if (cache && now() < cache.expiresAt) {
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
      if (epoch === refreshEpoch) cache = { value, expiresAt: now() + CACHE_TTL_MS };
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

  // Input is a CURRENT PHOTO path, never a JSON path or a free Blob name.
  // null denotes only an exact Azure BlobNotFound for this derived sidecar.
  async function openMetadata(blobName, signal) {
    checkAbort(signal);
    if (!validPhotoName(blobName, photoName) || activeMetadata >= 12) throw unavailable();
    activeMetadata++;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(onAbort, METADATA_TIMEOUT_MS);
    timer.unref();
    let state, epoch, stream;
    try {
      const current = await manifest(controller.signal);
      checkAbort(controller.signal);
      if (!current.images.includes(blobName)) throw unavailable();
      // Even cached positive/negative records require current membership.
      const hit = metadataCache.get(blobName);
      if (hit && now() < hit.expiresAt) {
        metadataCache.delete(blobName);
        metadataCache.set(blobName, hit);
        checkAbort(signal);
        return hit.value;
      }
      metadataCache.delete(blobName);
      state = metadataRefreshes.get(blobName);
      if (!state) { state = { epoch: 0, active: 0 }; metadataRefreshes.set(blobName, state); }
      epoch = ++state.epoch;
      state.active++;
      const { METADATA_MAX_BYTES, parsePhotoMetadata } = require('./photo-metadata.cjs');
      const metadataName = blobName.slice(0, blobName.lastIndexOf('/') + 1) + 'metadata/' + blobName.slice(blobName.lastIndexOf('/') + 1) + '.json';
      let value;
      try {
        // Do not reuse the broader legacy photo 404 mapping. ContainerNotFound,
        // ResourceNotFound and stream failures mean unavailable, never pending.
        const opened = await readBlob(containerClient, metadataName, METADATA_MAX_BYTES, controller.signal, unavailable);
        stream = opened.stream;
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        checkAbort(controller.signal);
        value = parsePhotoMetadata(Buffer.concat(chunks), blobName);
      } catch (error) {
        checkAbort(controller.signal);
        // Bodyless HEAD errors put the service code in details, not error.code.
        // Keep exact BlobNotFound matching; container/stream failures stay closed.
        if (error && error.statusCode === 404 && (error.code ?? error.details?.errorCode) === 'BlobNotFound') value = null;
        else throw unavailable(error);
      }
      const latest = await manifest(controller.signal);
      checkAbort(controller.signal);
      checkAbort(signal);
      if (!latest.images.includes(blobName)) throw unavailable();
      if (epoch === state.epoch) {
        for (const [key, entry] of metadataCache) if (now() >= entry.expiresAt) metadataCache.delete(key);
        while (metadataCache.size >= METADATA_CACHE_SIZE) metadataCache.delete(metadataCache.keys().next().value);
        metadataCache.set(blobName, { value, expiresAt: now() + (value === null ? METADATA_NEGATIVE_TTL_MS : METADATA_TTL_MS) });
      }
      return value;
    } catch (error) {
      if (!state || epoch === state.epoch) metadataCache.delete(blobName);
      throw unavailable(error);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      controller.abort();
      if (stream && !stream.destroyed) stream.destroy();
      if (state && --state.active === 0) metadataRefreshes.delete(blobName);
      activeMetadata--;
    }
  }

  return { manifest, openPhoto, openMetadata };
}

module.exports = { createBlobSource, createLibraryIndexSource, validatedLibraryIndex, BlobSourceError };
