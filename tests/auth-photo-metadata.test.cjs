'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { Readable, PassThrough } = require('node:stream');
const { getEventListeners } = require('node:events');
const { createServer } = require('../beta/server.cjs');
const { createBlobSource, BlobSourceError } = require('../beta/blob-source.cjs');
const { parsePhotoMetadata, validatePhotoMetadata } = require('../beta/photo-metadata.cjs');

// Entirely invented fixtures: no Azure, Supabase, OneDrive, personal files, or
// production config is accessed. Listening loopback sockets are finite tests.
const ID = '00000000-0000-4000-8000-000000000001';
const HOST = 'origami-metadata-unit.azurewebsites.net';
const ORIGIN = 'https://' + HOST;
const SECRET = 'https://private-account.blob.core.windows.net/$web?sig=PRIVATE_TOKEN';
const CONFIG = { supabaseUrl: 'https://test-project.supabase.co', publishableKey: 'sb_publishable_unit_test_only_0123456789' };
const photo = (i = 1, lib = 'spotify', ext = 'jpg') => 'photos/onedrive/' + lib + '/' + BigInt(i).toString(16).padStart(64, '0') + '.' + ext;
const sidecar = name => name.replace(/\/([^/]+)$/, '/metadata/$1.json');
const route = name => '/api/photos/' + name.split('/').slice(2).join('/') + '/metadata';
const turn = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function record(name = photo()) { return {
  version: 1, photoPath: name,
  capture: { value: '2024-02-29T23:59:59', precision: 'second', utcOffsetMinutes: -360, source: 'exif' },
  location: { latitude: 0, longitude: 0, source: 'exif' },
  place: null, extractedAt: '2026-12-07T08:00:00Z'
}; }
const parse = data => parsePhotoMetadata(Buffer.from(typeof data === 'string' ? data : JSON.stringify(data)), photo());
function unavailable(error) {
  assert.ok(error instanceof BlobSourceError);
  assert.equal(error.status, 503);
  assert.equal(error.code, 'BLOB_UNAVAILABLE');
  assert.equal(error.cause, undefined);
  assert.doesNotMatch(String(error) + error.stack + JSON.stringify(error), /PRIVATE_TOKEN|private-account/);
  return true;
}

function blobs(images = [photo()]) {
  const records = new Map(), calls = [], streams = [];
  let now = 0;
  function put(name, value, extra = {}) {
    const body = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
    records.set(name, { body, contentLength: body.length, etag: '"fixture"', ...extra });
  }
  const manifestName = 'photos/onedrive/spotify/gallery.json';
  put(manifestName, { version: 1, images });
  for (const name of images) put(sidecar(name), record(name));
  const containerClient = { getBlobClient(name) {
    calls.push({ method: 'client', name });
    const entry = records.get(name);
    if (!entry) throw Object.assign(new Error(SECRET), { statusCode: 404, code: 'BlobNotFound' });
    return {
      async getProperties(options) {
        calls.push({ method: 'properties', name, options });
        if (entry.properties) return entry.properties(options);
        if (entry.propertiesError) throw entry.propertiesError;
        return { contentLength: entry.contentLength, etag: entry.etag };
      },
      async download(offset, count, options) {
        calls.push({ method: 'download', name, offset, count, options });
        if (entry.downloadError) throw entry.downloadError;
        const raw = entry.stream ? await entry.stream(options) : Readable.from([entry.body]);
        streams.push(raw);
        return { readableStreamBody: raw };
      }
    };
  } };
  const source = createBlobSource({ containerClient, now: () => now });
  return { source, containerClient, records, calls, streams, put, manifestName,
    advance: ms => { now += ms; }, reads: name => calls.filter(call => call.method === 'client' && call.name === name).length };
}

async function api(t, options = {}) {
  const state = { allowed: true, ids: ['spotify'], images: [photo()], brokenIndex: false, brokenAuth: false,
    index: 0, manifest: 0, metadata: 0, photo: 0, verified: 0 };
  const source = options.source || {
    async manifest(signal) { state.manifest++; return { version: 1, images: [...state.images] }; },
    async openMetadata(name, signal) { state.metadata++; return options.openMetadata ? options.openMetadata(name, signal, state) : record(name); },
    async openPhoto() { state.photo++; return { stream: Readable.from([Buffer.from('synthetic image')]), contentType: 'image/jpeg', contentLength: 15 }; }
  };
  const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from(JSON.stringify({ sub: ID, exp: Math.floor(Date.now() / 1000) + (options.expiry || 3600) })).toString('base64url'),
    crypto.randomBytes(32).toString('base64url')].join('.');
  const runtime = options.local ? { mode: 'local', port: 0 } : {
    mode: 'app-service', port: 0, hostname: HOST, origin: ORIGIN, accountName: 'fixtureaccount', config: CONFIG,
    authorizedIds: () => state.allowed ? [ID] : []
  };
  const server = createServer({ runtime, port: 0, config: CONFIG, photoSource: source,
    resolvePlace: options.resolvePlace,
    // Cloud-only production path; local test uses only an injected empty allowlist
    // reader is not needed because an anonymous metadata request ends at auth.
    libraryIndexSource: { async index(signal) {
      state.index++;
      if (state.brokenIndex) throw new Error(SECRET);
      return { version: 1, libraries: [...state.ids] };
    } },
    verifyToken: async incoming => {
      state.verified++;
      if (state.brokenAuth) throw new Error(SECRET);
      return incoming === token ? { data: { user: { id: ID } }, error: null } : { error: new Error(SECRET) };
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const port = server.address().port;
  let lastRequest;
  function request(url, input = {}) {
    return new Promise((resolve, reject) => {
      const body = input.body;
      const req = http.request({ hostname: '127.0.0.1', port, path: url, method: input.method || 'GET', headers: {
        Host: options.local ? 'localhost:' + port : HOST, Connection: 'close',
        ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...input.headers
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
        res.on('end', () => {
          const bytes = Buffer.concat(chunks); let data;
          try { data = JSON.parse(bytes); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, bytes, data });
        });
      });
      lastRequest = req;
      req.on('error', reject); req.setTimeout(8000, () => req.destroy(new Error('Test timeout')));
      if (body !== undefined) req.write(body); req.end();
    });
  }
  async function login() {
    const browser = (await request('/api/client-config')).headers['set-cookie'][0].split(';')[0];
    const response = await request('/api/session', { method: 'POST', body: '{}', headers: {
      Origin: ORIGIN, Cookie: browser, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'
    } });
    assert.equal(response.status, 200);
    return { Cookie: response.headers['set-cookie'][0].split(';')[0] };
  }
  return { state, source, server, request, login, abortRequest: () => lastRequest.destroy() };
}

function safeResponse(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers.location, undefined);
  assert.doesNotMatch(response.bytes.toString(), /PRIVATE_TOKEN|private-account|exifdump|access_token/i);
}

// Schema/parser ----------------------------------------------------------------
test('v1 preserves zero coordinates, all precisions and sources, explicit offsets and unknown data', () => {
  assert.deepEqual(parse(record()), record());
  for (const [precision, value] of [['date', '0001-01-01'], ['minute', '2000-02-29T00:00'], ['second', '9999-12-31T23:59:59']]) {
    for (const source of ['exif', 'onedrive-photo']) {
      const data = record(); data.capture = { value, precision, utcOffsetMinutes: null, source };
      assert.deepEqual(parse(data), data);
    }
  }
  for (const offset of [-1439, 0, 1439]) { const data = record(); data.capture.utcOffsetMinutes = offset; assert.equal(parse(data).capture.utcOffsetMinutes, offset); }
  for (const [latitude, longitude] of [[-90, -180], [90, 180], [0, 0]]) {
    const data = record(); data.location = { latitude, longitude, source: 'onedrive-location' }; assert.deepEqual(parse(data), data);
  }
  const data = record(); data.capture = data.location = null; data.extractedAt = '2026-12-07T08:00:00.123456Z';
  assert.deepEqual(parse(data), data);
  assert.ok(Object.isFrozen(parse(record()))); assert.ok(Object.isFrozen(parse(record()).location));
});

test('Python-compatible second precision retains 1-9 fractional digits and explicit UTC forms', () => {
  for (const fraction of ['1', '123456', '1234567', '123456789']) {
    for (const zone of ['Z', '+00:00']) {
      const data = record();
      data.capture.value = '2024-02-29T23:59:59.' + fraction;
      data.extractedAt = '2026-12-07T08:00:00.' + fraction + zone;
      assert.deepEqual(parse(data), data);
    }
  }
  const data = record(); data.extractedAt = '2026-12-07T08:00:00+00:00'; assert.deepEqual(parse(data), data);
});

test('exact keys, version, path association, nested schema, null place and accessors are strict', () => {
  const cases = [null, [], {}, { ...record(), version: 2 }, { ...record(), version: '1' },
    { ...record(), photoPath: photo(2) }, { ...record(), photoPath: photo(1, 'instagram') },
    { ...record(), place: {} }, { ...record(), place: 'country' }, { ...record(), extra: SECRET },
    { ...record(), capture: [] }, { ...record(), location: [] }, { ...record(), location: { latitude: 0, source: 'exif' } }];
  for (const field of Object.keys(record())) { const data = record(); delete data[field]; cases.push(data); }
  for (const field of Object.keys(record().capture)) { const data = record(); delete data.capture[field]; cases.push(data); }
  for (const field of Object.keys(record().location)) { const data = record(); delete data.location[field]; cases.push(data); }
  for (const field of ['capture', 'location']) { const data = record(); data[field].extra = null; cases.push(data); }
  for (const data of cases) assert.throws(() => parse(data));
  const access = record(); Object.defineProperty(access, 'place', { get() { throw new Error('getter must never run'); } });
  assert.throws(() => validatePhotoMetadata(access, photo()), /Invalid photo metadata/);
  assert.throws(() => validatePhotoMetadata(Object.assign(Object.create({ inherited: true }), record()), photo()));
  assert.throws(() => validatePhotoMetadata({ ...record(), [Symbol('extra')]: 1 }, photo()));
});

test('capture rejects invalid Gregorian calendars, timestamp precision and declared offsets', () => {
  for (const value of ['0000-01-01T00:00:00', '1900-02-29T00:00:00', '2023-02-29T00:00:00', '2024-04-31T00:00:00',
    '2024-00-01T00:00:00', '2024-13-01T00:00:00', '2024-01-00T00:00:00', '2024-01-01T24:00:00',
    '2024-01-01T00:60:00', '2024-01-01T00:00:60', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00.1234567890',
    '2024-01-01T00:00:00+01:00', '2024-1-1T00:00:00', '2024-01-01T00:00', '2024-01-01T00:00:00\n', '', null]) {
    const data = record(); data.capture.value = value; assert.throws(() => parse(data), String(value));
  }
  for (const precision of ['year', 'toString', null, 1, {}, ['second'], 'date', 'minute']) { const data = record(); data.capture.precision = precision; assert.throws(() => parse(data)); }
  for (const offset of [-1440, 1440, 0.5, '0', false]) { const data = record(); data.capture.utcOffsetMinutes = offset; assert.throws(() => parse(data)); }
  const data = record(); data.capture = { value: '2024-01-01', precision: 'date', utcOffsetMinutes: 0, source: 'exif' }; assert.throws(() => parse(data));
  data.capture.source = 'upload'; assert.throws(() => parse(data));
});

test('location rejects nonfinite/out-of-range pairs, one-sided values, extra fields and unknown sources', () => {
  for (const [latitude, longitude] of [[NaN, 0], [Infinity, 0], [0, -Infinity], [90.1, 0], [0, 180.1], [-90.1, 0], [0, -180.1],
    [null, 0], [0, null], ['0', 0], [0, false]]) {
    const data = record(); data.location = { latitude, longitude, source: 'exif' }; assert.throws(() => validatePhotoMetadata(data, photo()));
  }
  const data = record(); data.location.source = 'guess'; assert.throws(() => parse(data));
  data.location = { ...record().location, altitude: 0 }; assert.throws(() => parse(data));
});

test('extractedAt accepts explicit UTC seconds/fractions only with real calendar and valid time', () => {
  for (const value of ['2026-12-07', '2026-12-07T08:00Z', '2026-12-07T08:00:00+00:01', '2026-12-07T08:00:00',
    '2023-02-29T08:00:00Z', '0000-01-01T00:00:00Z', '2026-12-07T24:00:00Z', '2026-12-07T08:00:60Z',
    '2026-12-07T08:00:00.Z', '2026-12-07T08:00:00.1234567890Z', '2026-12-07T08:00:00Z\n', '2026-12-07T08:00:00-00:00', null, 0]) {
    const data = record(); data.extractedAt = value; assert.throws(() => parse(data));
  }
});

test('parser rejects duplicate/escaped keys, prototype keys, malformed JSON, invalid UTF8 and BOM', () => {
  const text = JSON.stringify(record());
  const bad = [text.replace('"version":1', '"version":1,"version":1'), text.replace('"version":1', '"version":1,"\\u0076ersion":1'),
    text.replace('"latitude":0', '"latitude":0,"latitude":1'), text.replace('"precision":"second"', '"precision":"second","precision":"date"'),
    text.replace('"version":1', '"__proto__":{},"version":1'), text.replace('"version":1', '"constructor":{},"version":1'),
    text.replace('"version":1', '"prototype":{},"version":1'), text.replace('"version":1', '"\\u005f_proto__":{},"version":1'),
    text + '{}', text.slice(0, -1) + ',}', '{', '[]', '{"x":01}', '{"x":1e999}', '{"x":"\\ud800"}', '{"x":"\\udc00"}',
    '{"x":"\\q"}', '{"x":"\\u00XX"}', '{"x":"\n"}', '/*comment*/' + text, '\uFEFF' + text, '['.repeat(10) + '0' + ']'.repeat(10)];
  for (const value of bad) assert.throws(() => parse(value), value);
  assert.throws(() => parsePhotoMetadata(Buffer.concat([Buffer.from(text.slice(0, -1)), Buffer.from([0xff]), Buffer.from('}')]), photo()));
  assert.throws(() => parsePhotoMetadata('not bytes', photo()));
  assert.equal({}.polluted, undefined);
});

test('parser limit is inclusive at 4KiB, rejects empty bytes and one-byte overflow', () => {
  const text = JSON.stringify(record()); const bytes = Buffer.from(text + ' '.repeat(4096 - Buffer.byteLength(text)));
  assert.deepEqual(parsePhotoMetadata(bytes, photo()), record());
  assert.throws(() => parsePhotoMetadata(Buffer.concat([bytes, Buffer.from(' ')]), photo()));
  assert.throws(() => parsePhotoMetadata(Buffer.alloc(0), photo()));
});

// Blob reader ------------------------------------------------------------------
test('openMetadata derives only the exact sidecar and binds validated data to current manifest', async () => {
  const f = blobs(); assert.deepEqual(await f.source.openMetadata(photo()), record());
  assert.deepEqual(new Set(f.calls.map(call => call.name)), new Set([f.manifestName, sidecar(photo())]));
  const download = f.calls.find(call => call.method === 'download' && call.name === sidecar(photo()));
  assert.equal(download.offset, 0); assert.equal(download.count, undefined);
  assert.equal(download.options.conditions.ifMatch, '"fixture"'); assert.equal(download.options.maxRetryRequests, 0);
  assert.ok(download.options.abortSignal instanceof AbortSignal);
  await turn(); assert.ok(f.streams.every(raw => raw.destroyed));
});

test('all six public extensions and separate library readers bind only their own sidecars', async () => {
  const extensions = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
  const images = extensions.map((ext, i) => photo(i + 1, 'spotify', ext));
  const f = blobs(images);
  for (const name of images) assert.deepEqual(await f.source.openMetadata(name), record(name));
  const otherName = photo(1, 'mx2026', 'png');
  f.put('photos/onedrive/mx2026/gallery.json', { version: 1, images: [otherName] }); f.put(sidecar(otherName), record(otherName));
  const other = createBlobSource({ containerClient: f.containerClient, libraryId: 'mx2026' });
  assert.deepEqual(await other.openMetadata(otherName), record(otherName));
  const before = f.calls.length; await assert.rejects(other.openMetadata(images[0]), unavailable);
  await assert.rejects(f.source.openMetadata(otherName), unavailable); assert.equal(f.calls.length, before);
});

test('reader rejects arbitrary JSON/Blob paths, unsafe hashes/extensions, cross-library and nonmanifest photos before sidecar I/O', async () => {
  const f = blobs();
  for (const name of [sidecar(photo()), '/' + photo(), photo() + '\n', photo() + '?sig=x', photo().replace('.jpg', '.svg'),
    photo().replace('.jpg', '.JPG'), photo().replace('0000', 'AAAA'), photo(1, 'instagram'), '../' + photo(), SECRET, 'photos/onedrive/libraries.json', null]) {
    await assert.rejects(f.source.openMetadata(name), unavailable);
  }
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.source.openMetadata(photo(2)), unavailable);
  assert.equal(f.reads(sidecar(photo(2))), 0);
});

test('missing exact metadata Blob alone is pending; missing manifest/container/resource never is', async () => {
  const f = blobs(); f.records.delete(sidecar(photo())); assert.equal(await f.source.openMetadata(photo()), null);
  assert.equal(await f.source.openMetadata(photo()), null); assert.equal(f.reads(sidecar(photo())), 1);
  for (const [details, pending] of [
    [{ statusCode: 404, code: 'BlobNotFound' }, true], [{ statusCode: 404, code: 'ContainerNotFound' }, false],
    [{ statusCode: 404, code: 'ResourceNotFound' }, false], [{ statusCode: 404 }, false],
    [{ statusCode: 500, code: 'BlobNotFound' }, false], [{ statusCode: 403, code: 'AuthorizationPermissionMismatch' }, false],
    [{ statusCode: 412, code: 'ConditionNotMet' }, false], [{ statusCode: 429, code: 'ServerBusy' }, false], [{ code: 'ENOTFOUND' }, false]
  ]) {
    for (const key of ['propertiesError', 'downloadError']) {
      const other = blobs(); other.records.get(sidecar(photo()))[key] = Object.assign(new Error(SECRET), details);
      if (pending) assert.equal(await other.source.openMetadata(photo()), null);
      else await assert.rejects(other.source.openMetadata(photo()), unavailable);
    }
  }
  const missingManifest = blobs(); missingManifest.records.delete(missingManifest.manifestName);
  await assert.rejects(missingManifest.source.openMetadata(photo()), unavailable);
  assert.equal(missingManifest.reads(sidecar(photo())), 0);
});

async function realSdkHeadError(code, status = 404) {
  const { ContainerClient } = require('@azure/storage-blob');
  let calls = 0;
  const client = new ContainerClient('https://fixtureaccount.blob.core.windows.net/fixture', undefined, {
    retryOptions: { maxTries: 1 },
    // The pinned SDK's HTTP-client seam uses legacy toJson headers. No network.
    httpClient: { async sendRequest(request) {
      calls++;
      return { request, status, bodyAsText: '', headers: { toJson: () => code ? { 'x-ms-error-code': code } : {} } };
    } }
  });
  let caught;
  try { await client.getBlobClient('invented-metadata.json').getProperties(); } catch (error) { caught = error; }
  assert.ok(caught); assert.equal(calls, 1); assert.equal(caught.statusCode, status);
  assert.equal(caught.code, undefined); assert.equal(caught.details?.errorCode, code || undefined);
  return caught;
}

test('real Azure SDK bodyless HEAD BlobNotFound is pending through the authorized API', async t => {
  const error = await realSdkHeadError('BlobNotFound');
  const f = blobs(); f.records.get(sidecar(photo())).propertiesError = error;
  const app = await api(t, { source: f.source }); const headers = await app.login();
  safeResponse(await app.request(route(photo())), 401);
  for (const path of [route(photo()), route(photo()).replace('/metadata', '/place')]) {
    const response = await app.request(path, { headers }); safeResponse(response, 200);
    assert.deepEqual(response.data, { status: 'pending', data: null });
  }
  assert.equal(f.reads(sidecar(photo())), 1);
});

test('real Azure SDK bodyless HEAD container/resource/missing-code errors never become pending', async () => {
  for (const [code, status] of [['ContainerNotFound', 404], ['ResourceNotFound', 404], [null, 404], ['BlobNotFound', 500], ['AuthorizationPermissionMismatch', 403]]) {
    const f = blobs(); f.records.get(sidecar(photo())).propertiesError = await realSdkHeadError(code, status);
    await assert.rejects(f.source.openMetadata(photo()), unavailable);
  }
});

test('corrupt, wrong-photo, duplicate-key and invalid UTF8 sidecars are unavailable, never ready/pending', async () => {
  const text = JSON.stringify(record());
  for (const data of ['{bad', { ...record(), photoPath: photo(2) }, text.replace('"version":1', '"version":1,"version":1'),
    Buffer.concat([Buffer.from(text), Buffer.from([0xff])]), { ...record(), place: {} }]) {
    const f = blobs(); f.put(sidecar(photo()), data); await assert.rejects(f.source.openMetadata(photo()), unavailable);
    await assert.rejects(f.source.openMetadata(photo()), unavailable); assert.equal(f.reads(sidecar(photo())), 2);
  }
});

test('HEAD limits/ETag prevent downloads; exact 4KiB succeeds and overflow/truncation/empty streams fail closed', async () => {
  for (const extra of [{ contentLength: 4097 }, { contentLength: 0 }, { contentLength: -1 }, { contentLength: 1.5 },
    { contentLength: '100' }, { contentLength: Infinity }, { etag: '' }, { etag: null }]) {
    const f = blobs(); Object.assign(f.records.get(sidecar(photo())), extra);
    await assert.rejects(f.source.openMetadata(photo()), unavailable);
    assert.equal(f.calls.some(call => call.method === 'download' && call.name === sidecar(photo())), false);
  }
  const f = blobs(); const text = JSON.stringify(record()); f.put(sidecar(photo()), text + ' '.repeat(4096 - Buffer.byteLength(text)));
  assert.deepEqual(await f.source.openMetadata(photo()), record());
  for (const body of [Buffer.alloc(0), Buffer.alloc(1), Buffer.alloc(4097)]) {
    const other = blobs(); other.records.get(sidecar(photo())).stream = () => Readable.from([body]);
    await assert.rejects(other.source.openMetadata(photo()), unavailable); await turn(); assert.ok(other.streams.at(-1).destroyed);
  }
});

test('stream errors including BlobNotFound, early close and non-byte chunks cannot become pending', async () => {
  for (const stream of [
    () => new Readable({ read() { this.destroy(Object.assign(new Error(SECRET), { statusCode: 404, code: 'BlobNotFound' })); } }),
    () => new Readable({ read() { this.destroy(); } }), () => Readable.from([{ secret: SECRET }])
  ]) {
    const f = blobs(); f.records.get(sidecar(photo())).stream = stream;
    await assert.rejects(f.source.openMetadata(photo()), unavailable); await turn(); assert.ok(f.streams.at(-1).destroyed);
  }
});

test('positive 30s/negative 5s cache TTL is bounded and refresh failures never return stale data', async () => {
  const f = blobs(); await f.source.openMetadata(photo());
  f.put(sidecar(photo()), { ...record(), capture: null });
  f.advance(29999); assert.deepEqual(await f.source.openMetadata(photo()), record()); assert.equal(f.reads(sidecar(photo())), 1);
  f.advance(1); assert.equal((await f.source.openMetadata(photo())).capture, null); assert.equal(f.reads(sidecar(photo())), 2);
  f.advance(30000); f.records.get(sidecar(photo())).propertiesError = new Error(SECRET);
  await assert.rejects(f.source.openMetadata(photo()), unavailable); await assert.rejects(f.source.openMetadata(photo()), unavailable);
  f.put(sidecar(photo()), record()); assert.deepEqual(await f.source.openMetadata(photo()), record());
  const missing = blobs(); missing.records.delete(sidecar(photo())); assert.equal(await missing.source.openMetadata(photo()), null);
  missing.put(sidecar(photo()), record()); missing.advance(4999); assert.equal(await missing.source.openMetadata(photo()), null);
  missing.advance(1); assert.deepEqual(await missing.source.openMetadata(photo()), record());
});

test('cache holds at most 64 entries with LRU eviction and does not leak records across callers', async () => {
  const images = Array.from({ length: 65 }, (_, i) => photo(i + 1)); const f = blobs(images);
  for (const name of images.slice(0, 64)) await f.source.openMetadata(name);
  await f.source.openMetadata(images[0]); await f.source.openMetadata(images[64]);
  await f.source.openMetadata(images[0]); assert.equal(f.reads(sidecar(images[0])), 1);
  await f.source.openMetadata(images[1]); assert.equal(f.reads(sidecar(images[1])), 2);
  const value = await f.source.openMetadata(images[0]); assert.throws(() => { value.location.latitude = 88; }, TypeError);
  assert.equal((await f.source.openMetadata(images[0])).location.latitude, 0);
});

test('cached positive/negative sidecars never bypass renewed manifest membership or manifest failure', async () => {
  for (const negative of [false, true]) {
    const f = blobs(); if (negative) f.records.delete(sidecar(photo())); await f.source.openMetadata(photo());
    f.advance(60000); f.put(f.manifestName, { version: 1, images: [] });
    await assert.rejects(f.source.openMetadata(photo()), unavailable); assert.equal(f.reads(sidecar(photo())), 1);
  }
  const f = blobs(); await f.source.openMetadata(photo()); f.advance(60000); f.put(f.manifestName, 'corrupt');
  await assert.rejects(f.source.openMetadata(photo()), unavailable); assert.equal(f.reads(sidecar(photo())), 1);
});

test('manifest removal during metadata stream discards record and cache before return', async () => {
  const f = blobs(); const raw = new PassThrough(); f.records.get(sidecar(photo())).stream = () => raw;
  const pending = f.source.openMetadata(photo()); const rejected = assert.rejects(pending, unavailable); await turn();
  f.advance(60000); f.put(f.manifestName, { version: 1, images: [] }); raw.end(JSON.stringify(record())); await rejected;
  f.put(f.manifestName, { version: 1, images: [photo()] }); f.advance(60000); f.put(sidecar(photo()), { ...record(), capture: null });
  assert.equal((await f.source.openMetadata(photo())).capture, null);
});

test('older concurrent success cannot repopulate cache after a newer metadata refresh failed', async () => {
  const f = blobs(); await f.source.manifest(); const gate = deferred(); const entry = f.records.get(sidecar(photo()));
  entry.properties = () => gate.promise; const older = f.source.openMetadata(photo()); await turn();
  delete entry.properties; entry.propertiesError = new Error(SECRET);
  await assert.rejects(f.source.openMetadata(photo()), unavailable);
  gate.resolve({ contentLength: entry.contentLength, etag: entry.etag }); assert.deepEqual(await older, record());
  await assert.rejects(f.source.openMetadata(photo()), unavailable); assert.equal(f.reads(sidecar(photo())), 3);
});

test('pre-aborted/invalid signals cause no I/O, including cached positive/negative records', async () => {
  for (const negative of [false, true]) {
    const f = blobs(); const controller = new AbortController(); controller.abort();
    for (const signal of [controller.signal, {}, { aborted: false }, 'bad']) await assert.rejects(f.source.openMetadata(photo(), signal), unavailable);
    assert.equal(f.calls.length, 0);
    if (negative) f.records.delete(sidecar(photo())); await f.source.openMetadata(photo());
    const calls = f.calls.length; await assert.rejects(f.source.openMetadata(photo(), controller.signal), unavailable); assert.equal(f.calls.length, calls);
  }
});

test('cancellation during metadata streaming destroys upstream, cleans listeners and discards cache', async () => {
  const f = blobs(); const raw = new PassThrough(); const controller = new AbortController();
  f.records.get(sidecar(photo())).stream = () => raw;
  const pending = f.source.openMetadata(photo(), controller.signal); const rejected = assert.rejects(pending, unavailable); await turn();
  controller.abort(new Error(SECRET)); await rejected; await turn();
  assert.ok(raw.destroyed); assert.equal(raw.listenerCount('error'), 0); assert.equal(raw.listenerCount('close'), 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  f.put(sidecar(photo()), record()); assert.deepEqual(await f.source.openMetadata(photo()), record());
});

test('abort while HEAD or download ignores signal settles promptly and destroys a late response', async () => {
  for (const stage of ['head', 'download']) {
    const f = blobs(); await f.source.manifest(); const controller = new AbortController(); const gate = deferred(); const entry = f.records.get(sidecar(photo()));
    let raw;
    if (stage === 'head') entry.properties = () => gate.promise;
    else entry.stream = async () => { await gate.promise; raw = new PassThrough(); return raw; };
    const pending = f.source.openMetadata(photo(), controller.signal); const rejected = assert.rejects(pending, unavailable); await turn();
    controller.abort(); await rejected;
    gate.resolve({ contentLength: entry.contentLength, etag: entry.etag }); await turn(); await turn();
    if (raw) assert.ok(raw.destroyed);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});

test('a late already-destroyed download absorbs queued private errors after cancellation', async () => {
  const f = blobs(); await f.source.manifest(); const controller = new AbortController(); const gate = deferred(); let raw;
  f.records.get(sidecar(photo())).stream = async () => {
    await gate.promise;
    raw = new Readable({ read() {} }); raw.destroy(new Error(SECRET)); return raw;
  };
  const pending = f.source.openMetadata(photo(), controller.signal); const rejected = assert.rejects(pending, unavailable); await turn();
  controller.abort(); await rejected; gate.resolve(); await turn(); await turn();
  assert.ok(raw.destroyed); assert.equal(raw.listenerCount('error'), 0); assert.equal(raw.listenerCount('close'), 0);
});

test('standalone reader has a hard 5s deadline and at most 12 concurrent reads', async t => {
  // PassThrough mocks have no socket to keep Node 22 alive while the production
  // deadline is intentionally unrefed; this reference belongs only to the test.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const f = blobs(); await f.source.manifest(); const gates = [];
  f.records.get(sidecar(photo())).stream = () => { const raw = new PassThrough(); gates.push(raw); return raw; };
  const start = Date.now();
  const pending = Array.from({ length: 12 }, () => f.source.openMetadata(photo()));
  const rejected = pending.map(work => assert.rejects(work, unavailable)); await turn();
  await assert.rejects(f.source.openMetadata(photo()), unavailable); assert.equal(gates.length, 12);
  await Promise.all(rejected); assert.ok(Date.now() - start >= 4900); assert.ok(Date.now() - start < 7500);
  await turn(); assert.ok(gates.every(raw => raw.destroyed));
  f.put(sidecar(photo()), record()); assert.deepEqual(await f.source.openMetadata(photo()), record());
});

// HTTP API ---------------------------------------------------------------------
test('AuthFirst applies to the entire namespace, malformed filenames, encodings, methods and bodies without index/manifest/Blob reads', async t => {
  const f = await api(t);
  const paths = [route(photo()), '/api/photos', '/api/photos/unknown/nope', '/api/photos/spotify/metadata.json',
    '/api/photos/spotify/../secret.json', '/api/photos/spotify/%ZZ', '/api/photos//spotify/a.jpg/metadata',
    '/api%2fphotos%2fspotify/nope', route(photo()) + '?token=PRIVATE_TOKEN'];
  for (const url of paths) safeResponse(await f.request(url), 401);
  safeResponse(await f.request(route(photo()), { method: 'POST', body: 'invalid' }), 401);
  safeResponse(await f.request(route(photo()), { method: 'DELETE' }), 401);
  assert.equal(f.state.index, 0); assert.equal(f.state.manifest, 0); assert.equal(f.state.metadata, 0);
  const headers = await f.login(); f.state.allowed = false; const count = f.state.index;
  for (const url of paths) safeResponse(await f.request(url, { headers }), 403);
  assert.equal(f.state.index, count); assert.equal(f.state.manifest, 0); assert.equal(f.state.metadata, 0);
});

test('API ready and pending envelopes distinguish processed null fields from absent JSON and always no-store', async t => {
  for (const value of [record(), { ...record(), capture: null, location: null }, null]) {
    const f = await api(t, { openMetadata: () => value }); const headers = await f.login();
    const response = await f.request(route(photo()), { headers }); safeResponse(response, 200);
    assert.deepEqual(response.data, { status: value === null ? 'pending' : 'ready', data: value });
    assert.equal(f.state.metadata, 1); assert.equal(f.state.manifest, 2);
  }
});

test('API denies disabled/cross-library/not-in-manifest and arbitrary JSON or Blob paths before metadata I/O', async t => {
  const f = await api(t); const headers = await f.login();
  for (const url of [route(photo(1, 'instagram')), route(photo(2)), route(photo(1, 'unconfigured')),
    '/api/photos/spotify/' + 'a'.repeat(64) + '.svg/metadata', '/api/photos/spotify/gallery.json/metadata',
    '/api/photos/spotify/metadata/' + 'a'.repeat(64) + '.jpg.json', '/api/photos/libraries.json',
    '/api/photos/spotify/' + 'A'.repeat(64) + '.jpg/metadata', '/api/photos/spotify/' + 'a'.repeat(64) + '.jpg.json/metadata']) {
    safeResponse(await f.request(url, { headers }), 404);
  }
  assert.equal(f.state.metadata, 0);
  f.state.ids = []; safeResponse(await f.request(route(photo()), { headers }), 404); assert.equal(f.state.metadata, 0);
});

test('no metadata folders, modules or sidecars are added to existing /photos/ or public asset routes', async t => {
  const f = await api(t); const headers = await f.login();
  for (const url of ['/' + sidecar(photo()), '/photos/onedrive/spotify/metadata/', '/beta/photo-metadata.cjs', '/photo-metadata.cjs',
    '/metadata/' + 'a'.repeat(64) + '.jpg.json', '/photos/onedrive/spotify/' + 'a'.repeat(64) + '.jpg/metadata']) {
    safeResponse(await f.request(url, { headers }), 404);
  }
  assert.equal(f.state.metadata, 0); assert.equal(f.state.photo, 0);
  safeResponse(await f.request('/' + sidecar(photo())), 401);
});

test('API errors are sanitized 503; generic or legacy 404 cannot masquerade as pending', async t => {
  for (const failure of [new Error(SECRET), new BlobSourceError(404, 'BLOB_NOT_FOUND'),
    Object.assign(new Error(SECRET), { statusCode: 404, code: 'ContainerNotFound' })]) {
    const f = await api(t, { openMetadata: () => { throw failure; } }); const headers = await f.login();
    const response = await f.request(route(photo()), { headers }); safeResponse(response, 503);
    assert.deepEqual(response.data, { error: 'metadata_unavailable' });
  }
  for (const value of [undefined, {}, { ...record(), photoPath: photo(1, 'instagram') }, { ...record(), version: 2 }]) {
    const f = await api(t, { openMetadata: () => value }); const headers = await f.login(); safeResponse(await f.request(route(photo()), { headers }), 503);
  }
});

test('logout/revocation/library disable/manifest removal/index outage during metadata I/O all fail closed', async t => {
  for (const action of ['logout', 'revoke', 'library', 'manifest', 'index']) {
    const started = deferred(), release = deferred();
    const f = await api(t, { openMetadata: async name => { started.resolve(); await release.promise; return record(name); } });
    const headers = await f.login(); const pending = f.request(route(photo()), { headers }); await started.promise;
    if (action === 'logout') await f.request('/api/logout', { method: 'POST', headers: { ...headers, Origin: ORIGIN } });
    if (action === 'revoke') f.state.allowed = false;
    if (action === 'library') f.state.ids = [];
    if (action === 'manifest') f.state.images = [];
    if (action === 'index') f.state.brokenIndex = true;
    release.resolve(); const response = await pending;
    safeResponse(response, { logout: 401, revoke: 403, library: 404, manifest: 404, index: 503 }[action]);
    assert.equal(response.data.data, undefined);
  }
});

test('expiry or failed Supabase revalidation during metadata I/O prevents delivery', async t => {
  const original = Date.now; let now = original(); Date.now = () => now; t.after(() => { Date.now = original; });
  for (const action of ['expiry', 'validation']) {
    const started = deferred(), release = deferred();
    const f = await api(t, { expiry: action === 'expiry' ? 10 : 3600, openMetadata: async name => {
      started.resolve(); await release.promise; return record(name);
    } });
    const headers = await f.login(); const pending = f.request(route(photo()), { headers }); await started.promise;
    if (action === 'validation') f.state.brokenAuth = true;
    now += action === 'expiry' ? 11000 : 15001; release.resolve(); safeResponse(await pending, 401);
  }
});

test('logout during FINAL asynchronous manifest recheck is not bypassed by earlier authorization', async t => {
  const gate = deferred(), started = deferred(); let reads = 0;
  const source = { async manifest() {
    if (++reads === 2) { started.resolve(); await gate.promise; }
    return { version: 1, images: [photo()] };
  }, async openMetadata() { return record(); } };
  const f = await api(t, { source }); const headers = await f.login(); const pending = f.request(route(photo()), { headers });
  await started.promise; await f.request('/api/logout', { method: 'POST', headers: { ...headers, Origin: ORIGIN } }); gate.resolve();
  safeResponse(await pending, 401);
});

test('library disabled during FINAL manifest recheck cannot deliver an earlier catalogue result', async t => {
  const gate = deferred(), started = deferred(); let reads = 0;
  const source = { async manifest() {
    if (++reads === 2) { started.resolve(); await gate.promise; }
    return { version: 1, images: [photo()] };
  }, async openMetadata() { return record(); } };
  const f = await api(t, { source }); const headers = await f.login(); const pending = f.request(route(photo()), { headers });
  await started.promise; f.state.ids = []; gate.resolve(); safeResponse(await pending, 404);
});

test('real reader integration handles missing/corrupt/service errors without cloud requests and caches never bypass API auth/catalogue', async t => {
  const b = blobs(); const f = await api(t, { source: b.source }); const headers = await f.login();
  safeResponse(await f.request(route(photo()), { headers }), 200); assert.equal(b.reads(sidecar(photo())), 1);
  f.state.allowed = false; safeResponse(await f.request(route(photo()), { headers }), 403); assert.equal(b.reads(sidecar(photo())), 1);
  f.state.allowed = true; f.state.ids = []; safeResponse(await f.request(route(photo()), { headers }), 404); assert.equal(b.reads(sidecar(photo())), 1);
  f.state.ids = ['spotify']; b.advance(60000); b.put(b.manifestName, { version: 1, images: [] });
  safeResponse(await f.request(route(photo()), { headers }), 404); assert.equal(b.reads(sidecar(photo())), 1);
  for (const kind of ['missing', 'corrupt', 'container']) {
    const other = blobs(); if (kind === 'missing') other.records.delete(sidecar(photo()));
    if (kind === 'corrupt') other.put(sidecar(photo()), '{corrupt');
    if (kind === 'container') other.records.get(sidecar(photo())).propertiesError = Object.assign(new Error(SECRET), { statusCode: 404, code: 'ContainerNotFound' });
    const a = await api(t, { source: other.source }); const h = await a.login(); const response = await a.request(route(photo()), { headers: h });
    safeResponse(response, kind === 'missing' ? 200 : 503); if (kind === 'missing') assert.deepEqual(response.data, { status: 'pending', data: null });
  }
});

test('negative cache still rechecks session/UUID/index and current manifest on every API call', async t => {
  const b = blobs(); b.records.delete(sidecar(photo())); const f = await api(t, { source: b.source }); const headers = await f.login();
  safeResponse(await f.request(route(photo()), { headers }), 200); assert.equal(b.reads(sidecar(photo())), 1);
  f.state.brokenIndex = true; safeResponse(await f.request(route(photo()), { headers }), 503);
  f.state.brokenIndex = false; f.state.allowed = false; safeResponse(await f.request(route(photo()), { headers }), 403);
  f.state.allowed = true; await f.request('/api/logout', { method: 'POST', headers: { ...headers, Origin: ORIGIN } });
  safeResponse(await f.request(route(photo()), { headers }), 401); assert.equal(b.reads(sidecar(photo())), 1);
});

test('API shares the 12-photo concurrency slots, denies excess before reads and releases slots on completion', async t => {
  const release = deferred(), allStarted = deferred(); let count = 0;
  const f = await api(t, { openMetadata: async name => { if (++count === 12) allStarted.resolve(); await release.promise; return record(name); } });
  const headers = await f.login(); const pending = Array.from({ length: 12 }, () => f.request(route(photo()), { headers })); await allStarted.promise;
  safeResponse(await f.request(route(photo()), { headers }), 503); safeResponse(await f.request('/' + photo(), { headers }), 503);
  assert.equal(f.state.metadata, 12); assert.equal(f.state.photo, 0); release.resolve();
  for (const response of await Promise.all(pending)) safeResponse(response, 200);
  safeResponse(await f.request(route(photo()), { headers }), 200);
});

test('API 5s deadline bounds an injected source ignoring cancellation and stops late responses', async t => {
  const release = deferred(); let signal;
  const f = await api(t, { openMetadata: async (name, inputSignal) => { signal = inputSignal; await release.promise; return record(name); } });
  const headers = await f.login(); const start = Date.now(); const response = await f.request(route(photo()), { headers });
  safeResponse(response, 503); assert.ok(Date.now() - start >= 4900); assert.ok(Date.now() - start < 7500); assert.ok(signal.aborted);
  release.resolve(); await turn(); await turn(); assert.equal(f.state.metadata, 1);
  safeResponse(await f.request(route(photo()), { headers }), 200);
});

test('client disconnect aborts real sidecar stream; cache stays empty and later request recovers', async t => {
  const b = blobs(); const raw = new PassThrough(); b.records.get(sidecar(photo())).stream = () => raw;
  const f = await api(t, { source: b.source }); const headers = await f.login(); const pending = f.request(route(photo()), { headers });
  const rejected = assert.rejects(pending); while (!b.streams.includes(raw)) await turn();
  f.abortRequest(); await rejected; await turn(); await turn(); assert.ok(raw.destroyed);
  b.put(sidecar(photo()), record()); safeResponse(await f.request(route(photo()), { headers }), 200); assert.equal(b.reads(sidecar(photo())), 2);
});

test('API origin/host checks remain strict and metadata responses never issue redirect or credential URLs', async t => {
  const f = await api(t); const headers = await f.login();
  safeResponse(await f.request(route(photo()), { headers: { ...headers, Origin: 'https://attacker.test' } }), 403);
  safeResponse(await f.request(route(photo()), { headers: { ...headers, Referer: 'https://attacker.test/path' } }), 403);
  safeResponse(await f.request(route(photo()), { headers: { ...headers, Host: 'attacker.test', 'X-Forwarded-Host': HOST } }), 403);
  safeResponse(await f.request(route(photo()), { method: 'HEAD', headers }), 405);
  assert.equal(f.state.metadata, 0);
});

// Offline place enrichment shares the existing private metadata authorization.
const placeRoute = name => route(name).replace(/metadata$/, 'place');
const syntheticPlace = Object.freeze({label: 'Cerca de Localidad de prueba, Región de prueba, España',
  locality: 'Localidad de prueba', region: 'Región de prueba', country: 'España', countryCode: 'ES',
  approximate: true, distanceKm: 1, source: 'geonames-offline', attribution: 'GeoNames · CC BY 4.0',
  attributionUrl: 'https://www.geonames.org/'});

test('place API authenticates before existence and never resolves arbitrary request coordinates', async t => {
  let calls = 0;
  const a = await api(t, {resolvePlace(lat, lon) { calls++; assert.equal(lat, 0); assert.equal(lon, 0); return syntheticPlace; }});
  safeResponse(await a.request(placeRoute(photo())), 401);
  assert.equal(a.state.metadata, 0); assert.equal(calls, 0);
  const headers = await a.login();
  const response = await a.request(placeRoute(photo()) + '?latitude=90&longitude=180', {headers});
  safeResponse(response, 200);
  assert.deepEqual(response.data, {status: 'ready', data: syntheticPlace});
  assert.equal(calls, 1);
  const metadata = await a.request(route(photo()), {headers});
  assert.equal(metadata.data.data.place, null, 'storage/API v1 metadata is not mutated by geocoding');
  a.state.allowed = false;
  safeResponse(await a.request(placeRoute(photo()), {headers}), 403);
  assert.equal(calls, 1);
});

test('place API validates enabled library and manifest membership before resolving', async t => {
  let calls = 0;
  const a = await api(t, {resolvePlace() {calls++; return syntheticPlace;}});
  const headers = await a.login();
  safeResponse(await a.request(placeRoute(photo(2)), {headers}), 404);
  safeResponse(await a.request(placeRoute(photo(1, 'foreign')), {headers}), 404);
  assert.equal(calls, 0);
  a.state.ids = [];
  safeResponse(await a.request(placeRoute(photo()), {headers}), 404);
  assert.equal(calls, 0);
});

test('place API distinguishes pending, no coordinates and a remote unresolvable location', async t => {
  for (const mode of ['pending', 'no-location', 'unavailable']) {
    let calls = 0;
    const a = await api(t, {openMetadata(name) {
      if (mode === 'pending') return null;
      const value = record(name); if (mode === 'no-location') value.location = null;
      return value;
    }, resolvePlace() {calls++; return null;}});
    const headers = await a.login();
    const response = await a.request(placeRoute(photo()), {headers});
    safeResponse(response, 200); assert.deepEqual(response.data, {status: mode, data: null});
    assert.equal(calls, mode === 'unavailable' ? 1 : 0);
  }
});

test('place API sanitizes resolver errors and rechecks UUID after resolution', async t => {
  const a = await api(t, {resolvePlace() {throw new Error(SECRET);}});
  const headers = await a.login();
  safeResponse(await a.request(placeRoute(photo()), {headers}), 503);
  const b = await api(t, {resolvePlace() {b.state.allowed = false; return syntheticPlace;}});
  const other = await b.login();
  safeResponse(await b.request(placeRoute(photo()), {headers: other}), 403);
});

test('private geographical catalogue and resolver are never public assets', async t => {
  const a = await api(t);
  const headers = await a.login();
  for (const path of ['/place-resolver.cjs', '/data/geonames-cities500.json.gz', '/beta/data/geonames-cities500.json.gz']) {
    safeResponse(await a.request(path, {headers}), 404);
  }
});

test('place API refuses a result after synchronous catalogue work exceeded its 5s deadline', async t => {
  const actualNow = Date.now;
  let advanced = false;
  const a = await api(t, {resolvePlace() { advanced = true; return syntheticPlace; }});
  const headers = await a.login();
  t.mock.method(Date, 'now', () => actualNow() + (advanced ? 5001 : 0));
  const response = await a.request(placeRoute(photo()), {headers});
  safeResponse(response, 503);
  assert.equal(response.data.error, 'metadata_unavailable');
});

test('place API integrates the shipped offline catalogue without changing stored metadata', async t => {
  const a = await api(t, {openMetadata(name) {
    const value = record(name);
    value.location = {latitude: -37.8136, longitude: 144.9631, source: 'exif'};
    return value;
  }});
  const headers = await a.login();
  const response = await a.request(placeRoute(photo()), {headers});
  safeResponse(response, 200);
  assert.equal(response.data.status, 'ready');
  assert.equal(response.data.data.label, 'Cerca de Melbourne, Victoria, Australia');
  assert.equal(response.data.data.approximate, true);
  assert.equal(response.data.data.source, 'geonames-offline');
  const metadata = await a.request(route(photo()), {headers});
  assert.equal(metadata.data.data.place, null);
});
