'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Readable, PassThrough } = require('node:stream');
const { getEventListeners } = require('node:events');
const { createBlobSource, BlobSourceError } = require('../beta/blob-source.cjs');

const MANIFEST = 'photos/onedrive/spotify/gallery.json';
const MAX_MANIFEST = 2 * 1024 * 1024;
const MAX_PHOTO = 50 * 1024 * 1024;
const SECRET = 'https://private-account.blob.core.windows.net/$web?sig=PRIVATE_TOKEN';
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const name = (i, extension = 'jpg') => 'photos/onedrive/spotify/' + BigInt(i).toString(16).padStart(64, '0') + '.' + extension;

function safeError(status = 503) {
  return (error) => {
    assert.ok(error instanceof BlobSourceError);
    assert.equal(error.status, status);
    assert.equal(error.code, status === 404 ? 'BLOB_NOT_FOUND' : 'BLOB_UNAVAILABLE');
    assert.equal(error.message, status === 404 ? 'Blob not found' : 'Blob source unavailable');
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(JSON.stringify(error) + String(error) + error.stack, /PRIVATE_TOKEN|private-account/);
    return true;
  };
}

function fixture(images = [name(1)]) {
  const records = new Map();
  const calls = [];
  const streams = [];
  function put(blobName, bytes, extra = {}) {
    const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    records.set(blobName, { body, contentLength: body.length, etag: '"fixture-etag"', ...extra });
  }
  function setManifest(value, extra = {}) {
    put(MANIFEST, JSON.stringify(value), extra);
  }
  setManifest({ version: 1, images });
  for (const blobName of images) {
    if (typeof blobName === 'string') put(blobName, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
  const containerClient = {
    getBlobClient(blobName) {
      calls.push({ method: 'getBlobClient', blobName });
      const record = records.get(blobName);
      if (!record) throw Object.assign(new Error(SECRET), { statusCode: 404, code: 'BlobNotFound' });
      return {
        async getProperties(options) {
          calls.push({ method: 'getProperties', blobName, options });
          if (record.getProperties) return record.getProperties(options);
          if (record.propertiesError) throw record.propertiesError;
          return { contentLength: record.contentLength, etag: record.etag, contentType: 'text/html', cacheControl: SECRET };
        },
        async download(offset, count, options) {
          calls.push({ method: 'download', blobName, offset, count, options });
          if (record.downloadError) throw record.downloadError;
          const stream = record.makeStream ? await record.makeStream() : Readable.from([
            record.body.subarray(0, Math.floor(record.body.length / 2)),
            record.body.subarray(Math.floor(record.body.length / 2))
          ]);
          streams.push(stream);
          return { readableStreamBody: stream, contentType: 'text/html', cacheControl: SECRET };
        }
      };
    }
  };
  return { source: createBlobSource({ containerClient }), containerClient, records, calls, streams, put, setManifest };
}

async function consume(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function assertClean(stream, signal) {
  assert.equal(stream.destroyed, true);
  assert.equal(stream.listenerCount('error'), 0);
  assert.equal(stream.listenerCount('close'), 0);
  if (signal) assert.equal(getEventListeners(signal, 'abort').length, 0);
}

function clock(t) {
  const original = Date.now;
  let now = original();
  Date.now = () => now;
  t.after(() => { Date.now = original; });
  return (milliseconds) => { now += milliseconds; };
}

test('manifest validates all paths, deduplicates in order, returns the full catalogue', async () => {
  const photos = Array.from({ length: 10 }, (_, i) => name(i + 1));
  const f = fixture([photos[0], photos[0], ...photos.slice(1), photos[1]]);
  const first = await f.source.manifest();
  assert.deepEqual(first, { version: 1, images: photos });
  first.images[0] = name(999);
  first.images.push(name(998));
  assert.deepEqual(await f.source.manifest(), { version: 1, images: photos });
  assert.equal(f.calls.filter((call) => call.method === 'download').length, 1);
  await nextTurn();
  assertClean(f.streams[0]);
});

test('empty manifest is read, validated and cached; an empty library never skips remote failures', async () => {
  const f = fixture([]);
  assert.deepEqual(await f.source.manifest(), { version: 1, images: [] });
  const calls = f.calls.length;
  await assert.rejects(f.source.openPhoto(name(1)), safeError());
  assert.equal(f.calls.length, calls);
  const missing = fixture([]);
  missing.records.delete(MANIFEST);
  await assert.rejects(missing.source.openPhoto(name(1)), safeError(404));
  assert.deepEqual(missing.calls, [{ method: 'getBlobClient', blobName: MANIFEST }]);
});

test('manifest rejects malformed schemas, excessive path count, and every invalid tail path', async () => {
  const invalidNames = [
    '/' + name(1), name(1) + '\n', name(1) + '?sig=x', name(1) + '#fragment',
    name(1).replace('spotify', 'other'), name(1).replace('/spotify/', '/spotify/../spotify/'),
    'https://account.blob.core.windows.net/$web/' + name(1),
    name(1).replace(/0(?=0)/, 'A'), name(1).replace('.jpg', '.JPG'),
    name(1).replace('.jpg', '.svg'), name(1).replace('photos/', 'photos%2f'),
    'photos/onedrive/spotify/a.jpg', null, 42, {}, ['nested']
  ];
  const badManifests = [null, [], {}, { version: 2, images: [] }, { version: '1', images: [] },
    { version: 1, images: {} }, { version: 1, images: Array(100001).fill('') },
    ...invalidNames.map((bad) => ({ version: 1, images: [...Array.from({ length: 8 }, (_, i) => name(i + 1)), bad] }))];
  for (const value of badManifests) {
    const f = fixture();
    f.setManifest(value);
    await assert.rejects(f.source.manifest(), safeError());
  }
  const malformed = fixture();
  malformed.put(MANIFEST, '{invalid json');
  await assert.rejects(malformed.source.manifest(), safeError());
});

test('manifest byte limit is inclusive and overflow is denied before download', async () => {
  const f = fixture();
  const json = JSON.stringify({ version: 1, images: [name(1)] });
  f.put(MANIFEST, json + ' '.repeat(MAX_MANIFEST - Buffer.byteLength(json)));
  assert.deepEqual(await f.source.manifest(), { version: 1, images: [name(1)] });
  const tooLarge = fixture();
  tooLarge.records.get(MANIFEST).contentLength = MAX_MANIFEST + 1;
  await assert.rejects(tooLarge.source.manifest(), safeError());
  assert.equal(tooLarge.calls.some((call) => call.method === 'download'), false);
});

test('manifest streaming overflow, truncation and empty bytes fail closed and destroy upstream', async () => {
  for (const size of [1, 1000]) {
    const f = fixture();
    f.records.get(MANIFEST).contentLength = size;
    await assert.rejects(f.source.manifest(), safeError());
    await nextTurn();
    assertClean(f.streams[0]);
  }
  const f = fixture();
  f.records.get(MANIFEST).contentLength = MAX_MANIFEST;
  f.records.get(MANIFEST).makeStream = () => Readable.from([Buffer.alloc(MAX_MANIFEST), Buffer.from('x')]);
  await assert.rejects(f.source.manifest(), safeError());
  await nextTurn();
  assertClean(f.streams[0]);
  const empty = fixture();
  empty.put(MANIFEST, '');
  await assert.rejects(empty.source.manifest(), safeError());
  assert.equal(empty.streams.length, 0);
});

test('invalid names and valid paths absent from the manifest cannot reach a photo BlobClient', async () => {
  const f = fixture(Array.from({ length: 10 }, (_, i) => name(i + 1)));
  for (const bad of ['/' + name(1), name(1) + '\n', '../' + name(1), SECRET, name(1).replace('spotify', 'other'), undefined]) {
    await assert.rejects(f.source.openPhoto(bad), safeError());
  }
  assert.equal(f.calls.length, 0);
  await f.source.manifest();
  const count = f.calls.length;
  for (const extra of [name(99), name(1, 'png')]) {
    await assert.rejects(f.source.openPhoto(extra), safeError());
  }
  assert.equal(f.calls.length, count);
  for (const included of [name(9), name(10)]) {
    assert.deepEqual(await consume((await f.source.openPhoto(included)).stream), f.records.get(included).body);
  }
});

test('cache TTL is 60 seconds; refresh failure discards old sample, retries and can recover', async (t) => {
  const advance = clock(t);
  const f = fixture();
  await f.source.manifest();
  advance(59999);
  await f.source.manifest();
  assert.equal(f.calls.filter((call) => call.method === 'download').length, 1);
  advance(1);
  const record = f.records.get(MANIFEST);
  record.propertiesError = new Error(SECRET);
  await assert.rejects(f.source.manifest(), safeError());
  await assert.rejects(f.source.openPhoto(name(1)), safeError());
  assert.equal(f.calls.some((call) => call.blobName === name(1)), false);
  assert.equal(f.calls.filter((call) => call.method === 'getProperties').length, 3);
  f.setManifest({ version: 1, images: [name(2)] });
  assert.deepEqual(await f.source.manifest(), { version: 1, images: [name(2)] });
  await assert.rejects(f.source.openPhoto(name(1)), safeError());
});

test('missing and corrupt refreshed manifests never authorize the old sample', async (t) => {
  const advance = clock(t);
  for (const missing of [true, false]) {
    const f = fixture();
    await f.source.manifest();
    advance(60000);
    if (missing) f.records.delete(MANIFEST);
    else f.put(MANIFEST, 'private malformed JSON');
    await assert.rejects(f.source.openPhoto(name(1)), safeError(missing ? 404 : 503));
    assert.equal(f.calls.some((call) => call.blobName === name(1)), false);
  }
});

test('an older concurrent success cannot repopulate cache after a newer failed refresh', async () => {
  const f = fixture();
  const record = f.records.get(MANIFEST);
  let release;
  record.getProperties = () => new Promise((resolve) => { release = resolve; });
  const older = f.source.manifest();
  delete record.getProperties;
  record.propertiesError = new Error(SECRET);
  await assert.rejects(f.source.manifest(), safeError());
  release({ contentLength: record.contentLength, etag: record.etag });
  assert.deepEqual(await older, { version: 1, images: [name(1)] });
  await assert.rejects(f.source.manifest(), safeError());
});

test('photo metadata comes from extension and properties, with conditional download and exact SDK options', async () => {
  const extensions = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
  const types = ['image/jpeg', 'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];
  const photos = extensions.map((ext, i) => name(i + 1, ext));
  const f = fixture(photos);
  const controller = new AbortController();
  for (let i = 0; i < photos.length; i++) {
    const result = await f.source.openPhoto(photos[i], controller.signal);
    assert.ok(result.stream instanceof Readable);
    assert.deepEqual(Object.keys(result).sort(), ['contentLength', 'contentType', 'stream']);
    assert.equal(result.contentType, types[i]);
    assert.equal(result.contentLength, 4);
    assert.deepEqual(await consume(result.stream), f.records.get(photos[i]).body);
  }
  for (const call of f.calls) {
    if (call.method === 'getProperties') assert.deepEqual(call.options, { abortSignal: controller.signal });
    if (call.method === 'download') {
      assert.equal(call.offset, 0);
      assert.equal(call.count, undefined);
      assert.deepEqual(call.options, { abortSignal: controller.signal, conditions: { ifMatch: '"fixture-etag"' }, maxRetryRequests: 0 });
    }
  }
  await nextTurn();
  for (const raw of f.streams) assertClean(raw, controller.signal);
});

test('photo size and ETag must be valid before download', async () => {
  for (const contentLength of [0, -1, NaN, Infinity, 1.5, '4', undefined, MAX_PHOTO + 1]) {
    const f = fixture();
    f.records.get(name(1)).contentLength = contentLength;
    await assert.rejects(f.source.openPhoto(name(1)), safeError());
    assert.equal(f.calls.some((call) => call.method === 'download' && call.blobName === name(1)), false);
  }
  for (const etag of ['', undefined, null, 123]) {
    const f = fixture();
    f.records.get(name(1)).etag = etag;
    await assert.rejects(f.source.openPhoto(name(1)), safeError());
    assert.equal(f.calls.some((call) => call.method === 'download' && call.blobName === name(1)), false);
  }
});

test('photo exactly 50 MiB streams with backpressure rather than full-photo buffering', async () => {
  const f = fixture();
  const record = f.records.get(name(1));
  let generated = 0;
  record.contentLength = MAX_PHOTO;
  record.makeStream = () => Readable.from((function* () {
    for (let i = 0; i < 50; i++) { generated++; yield Buffer.alloc(1024 * 1024); }
  })());
  const result = await f.source.openPhoto(name(1));
  await nextTurn();
  assert.ok(generated < 50, 'producer must pause while caller has not consumed');
  let bytes = 0;
  for await (const chunk of result.stream) bytes += chunk.length;
  assert.equal(bytes, MAX_PHOTO);
  await nextTurn();
  assertClean(f.streams.at(-1));
});

test('photo stream rejects overflow, short body and upstream errors without leaking details', async () => {
  for (const body of [Buffer.alloc(5), Buffer.alloc(3), Buffer.alloc(0)]) {
    const f = fixture();
    f.records.get(name(1)).makeStream = () => Readable.from([body]);
    const result = await f.source.openPhoto(name(1));
    await assert.rejects(consume(result.stream), safeError());
    await nextTurn();
    assertClean(f.streams.at(-1));
  }
  const f = fixture();
  f.records.get(name(1)).makeStream = () => new Readable({ read() { this.destroy(new Error(SECRET)); } });
  const result = await f.source.openPhoto(name(1));
  await assert.rejects(consume(result.stream), safeError());
  await nextTurn();
  assertClean(f.streams.at(-1));
});

test('premature upstream close fails closed and removes its owned listeners', async () => {
  const f = fixture();
  f.records.get(name(1)).makeStream = () => new Readable({ read() { this.destroy(); } });
  const result = await f.source.openPhoto(name(1));
  await assert.rejects(consume(result.stream), safeError());
  await nextTurn();
  assertClean(f.streams.at(-1));
});

test('pre-aborted signal causes no I/O, even for cached manifests', async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort(new Error(SECRET));
  await assert.rejects(f.source.manifest(controller.signal), safeError());
  await assert.rejects(f.source.openPhoto(name(1), controller.signal), safeError());
  assert.equal(f.calls.length, 0);
  await f.source.manifest();
  const calls = f.calls.length;
  await assert.rejects(f.source.manifest(controller.signal), safeError());
  assert.equal(f.calls.length, calls);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('abort during manifest streaming destroys upstream, discards cache and removes abort listeners', async () => {
  const f = fixture();
  const controller = new AbortController();
  const raw = new PassThrough();
  f.records.get(MANIFEST).makeStream = () => raw;
  const pending = f.source.manifest(controller.signal);
  await nextTurn();
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  const rejected = assert.rejects(pending, safeError());
  controller.abort(new Error(SECRET));
  await rejected;
  await nextTurn();
  assertClean(raw, controller.signal);
  f.setManifest({ version: 1, images: [name(2)] });
  assert.deepEqual(await f.source.manifest(), { version: 1, images: [name(2)] });
});

test('abort and explicit consumer cancellation destroy photo stream and upstream without orphan listeners', async () => {
  for (const abort of [true, false]) {
    const f = fixture();
    const controller = new AbortController();
    const raw = new PassThrough();
    f.records.get(name(1)).makeStream = () => raw;
    const result = await f.source.openPhoto(name(1), controller.signal);
    if (abort) {
      const rejected = assert.rejects(consume(result.stream), safeError());
      controller.abort(new Error(SECRET));
      await rejected;
    } else {
      result.stream.destroy();
    }
    await nextTurn();
    assert.equal(result.stream.destroyed, true);
    assertClean(raw, controller.signal);
  }
});

test('abort between properties and download prevents photo download even if mock ignores signal', async () => {
  const f = fixture();
  const controller = new AbortController();
  f.records.get(name(1)).getProperties = () => {
    controller.abort();
    return { contentLength: 4, etag: '"etag"' };
  };
  await assert.rejects(f.source.openPhoto(name(1), controller.signal), safeError());
  assert.equal(f.calls.some((call) => call.method === 'download' && call.blobName === name(1)), false);
});

test('abort while download resolves still destroys returned stream when mock ignores signal', async () => {
  const f = fixture();
  const controller = new AbortController();
  const raw = new PassThrough();
  f.records.get(name(1)).makeStream = () => { controller.abort(); return raw; };
  await assert.rejects(f.source.openPhoto(name(1), controller.signal), safeError());
  await nextTurn();
  assertClean(raw, controller.signal);
});

test('only real Azure not-found status/code maps to 404; permission, ETag and all other errors map to sanitized 503', async () => {
  const errors = [
    [{ statusCode: 404, code: 'BlobNotFound' }, 404],
    [{ statusCode: 404, code: 'ContainerNotFound' }, 404],
    [{ statusCode: 404, code: 'ResourceNotFound' }, 404],
    [{ statusCode: 404 }, 503],
    [{ statusCode: 404, code: 'AuthenticationFailed' }, 503],
    [{ statusCode: 403, code: 'AuthorizationPermissionMismatch' }, 503],
    [{ statusCode: 412, code: 'ConditionNotMet' }, 503],
    [{ statusCode: 429, code: 'ServerBusy' }, 503],
    [{ statusCode: 500, code: 'BlobNotFound' }, 503],
    [{ code: 'ENOTFOUND' }, 503], [{ code: 'AbortError' }, 503]
  ];
  for (const [details, status] of errors) {
    for (const property of ['propertiesError', 'downloadError']) {
      const f = fixture();
      f.records.get(name(1))[property] = Object.assign(new Error(SECRET), details);
      await assert.rejects(f.source.openPhoto(name(1)), safeError(status));
    }
  }
  const f = fixture();
  f.records.delete(name(1));
  await assert.rejects(f.source.openPhoto(name(1)), safeError(404));
});

test('production factory uses ManagedIdentityCredential, fixed $web and bounded HTTP retries, entirely offline', () => {
  const calls = [];
  class ManagedIdentityCredential {
    constructor(...args) { calls.push(['credential', args]); }
  }
  class BlobServiceClient {
    constructor(url, credential, options) {
      assert.ok(credential instanceof ManagedIdentityCredential);
      calls.push(['service', url, options]);
    }
    getContainerClient(container) {
      calls.push(['container', container]);
      return { getBlobClient() { throw new Error('Network is forbidden in this test'); } };
    }
  }
  const entry = path.join(__dirname, '../beta/blob-source.cjs');
  const context = {
    module: { exports: {} }, Buffer,
    require(id) {
      if (id === 'node:stream') return require(id);
      if (id === './diagnostics.cjs') return require('../beta/diagnostics.cjs');
      if (id === '@azure/identity') return { ManagedIdentityCredential };
      if (id === '@azure/storage-blob') return { BlobServiceClient };
      throw new Error('Unexpected import: ' + id);
    }
  };
  vm.runInNewContext(fs.readFileSync(entry, 'utf8'), context, { filename: entry });
  const production = context.module.exports.createBlobSource({ accountName: 'fixtureaccount' });
  assert.equal(typeof production.manifest, 'function');
  assert.equal(typeof production.openPhoto, 'function');
  assert.equal(calls.length, 3);
  assert.equal(calls[0][0], 'credential');
  assert.equal(calls[0][1].length, 0);
  assert.equal(calls[1][0], 'service');
  assert.equal(calls[1][1], 'https://fixtureaccount.blob.core.windows.net');
  assert.equal(JSON.stringify(calls[1][2]), '{"retryOptions":{"maxTries":2}}');
  assert.deepEqual(calls[2], ['container', '$web']);
});

test('factory rejects unsafe library IDs and malformed account names before SDK imports', () => {
  for (const libraryId of ['Spotify', '', null, '../spotify', 'spotify/other', 'spotify\n', 'a'.repeat(65)]) {
    assert.throws(() => createBlobSource({ libraryId, containerClient: { getBlobClient() {} } }), safeError());
  }
  for (const accountName of [undefined, '', 'ab', 'UPPERCASE', 'a'.repeat(25), 'abc\n', 'abc/../../x', 'abc?sig=x', SECRET]) {
    assert.throws(() => createBlobSource({ accountName }), safeError());
  }
  assert.throws(() => createBlobSource({ containerClient: null }), safeError());
  assert.throws(() => createBlobSource({ containerClient: {} }), safeError());
  assert.throws(() => { throw new BlobSourceError(500, SECRET); }, safeError());
});

test('unexpected object chunks and missing/non-Node response bodies fail with sanitized errors', async () => {
  const f = fixture();
  f.records.get(name(1)).makeStream = () => Readable.from([{ privateDetails: SECRET }]);
  const result = await f.source.openPhoto(name(1));
  await assert.rejects(consume(result.stream), safeError());
  await nextTurn();
  assertClean(f.streams.at(-1));
  for (const body of [undefined, null, 'not a Node stream', {}]) {
    const other = fixture();
    other.records.get(name(1)).makeStream = () => body;
    await assert.rejects(other.source.openPhoto(name(1)), safeError());
  }
});

test('private errors from synchronous and asynchronous upstream destroy never escape on cancellation', async () => {
  for (const asynchronous of [false, true]) {
    const f = fixture();
    const controller = new AbortController();
    const raw = new Readable({
      read() {},
      destroy(error, callback) {
        if (asynchronous) setImmediate(() => callback(new Error(SECRET)));
        else callback(new Error(SECRET));
      }
    });
    f.records.get(name(1)).makeStream = () => raw;
    const result = await f.source.openPhoto(name(1), controller.signal);
    const rejected = assert.rejects(consume(result.stream), safeError());
    controller.abort(new Error(SECRET));
    await rejected;
    await nextTurn();
    await nextTurn();
    assertClean(raw, controller.signal);
  }
});

test('already destroyed streams are rejected, absorb queued private errors, then clean up', async () => {
  for (const alreadyClosed of [false, true]) {
    const f = fixture();
    const raw = new Readable({ read() {} });
    f.records.get(name(1)).makeStream = async () => {
      if (alreadyClosed) {
        raw.destroy();
        await nextTurn();
      } else {
        raw.destroy(new Error(SECRET));
      }
      return raw;
    };
    await assert.rejects(f.source.openPhoto(name(1)), safeError());
    await nextTurn();
    assertClean(raw);
  }
});

test('invalid abort signal is rejected before I/O or listener registration', async () => {
  const f = fixture();
  for (const signal of [{}, { aborted: false }, 'not-a-signal']) {
    await assert.rejects(f.source.manifest(signal), safeError());
    await assert.rejects(f.source.openPhoto(name(1), signal), safeError());
  }
  assert.equal(f.calls.length, 0);
});

test('library readers isolate manifests, full catalogues and caches on the same container', async () => {
  const f = fixture(Array.from({length: 12}, (_, i) => name(i + 1)));
  const readers = {spotify: f.source};
  for (const id of ['instagram', 'bing', 'mx2026', 'future-library']) {
    const images = Array.from({length: 12}, (_, i) => name(i + 1).replace('/spotify/', '/' + id + '/'));
    f.put('photos/onedrive/' + id + '/gallery.json', JSON.stringify({version: 1, images}));
    for (const photo of images) f.put(photo, Buffer.from([1, 2, 3]));
    readers[id] = createBlobSource({containerClient: f.containerClient, libraryId: id});
  }
  for (const [id, reader] of Object.entries(readers)) {
    const result = await reader.manifest();
    assert.equal(result.images.length, 12);
    assert.ok(result.images.every(photo => photo.startsWith('photos/onedrive/' + id + '/')));
    const before = f.calls.length;
    assert.deepEqual(await reader.manifest(), result);
    assert.equal(f.calls.length, before);
    const other = result.images[0].replace('/' + id + '/', id === 'spotify' ? '/instagram/' : '/spotify/');
    await assert.rejects(reader.openPhoto(other), safeError());
    assert.equal(f.calls.length, before);
    const last = result.images.at(-1);
    assert.deepEqual(await consume((await reader.openPhoto(last)).stream), f.records.get(last).body);
  }
  assert.equal(f.calls.filter(call => call.method === 'download' && call.blobName.endsWith('/gallery.json')).length, 5);
});
