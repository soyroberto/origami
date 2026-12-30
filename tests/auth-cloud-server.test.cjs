'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { resolveRuntime, parseAuthorizedIds } = require('../beta/cloud-config.cjs');
const { createServer } = require('../beta/server.cjs');

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const HOST = 'origami-unit.australiasoutheast-01.azurewebsites.net';
const ORIGIN = 'https://' + HOST;
const PREFIX = '/photos/onedrive/spotify/';
const IMAGE = PREFIX + 'a'.repeat(64) + '.jpg';
const PHOTO = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const CONFIG = { supabaseUrl: 'https://test-project.supabase.co', publishableKey: 'sb_publishable_unit_test_only_0123456789' };
function environment(changes = {}) { return {
  ORIGAMI_MODE: 'app-service', PORT: '8080', ORIGAMI_ORIGIN: ORIGIN, WEBSITE_HOSTNAME: HOST,
  ORIGAMI_STORAGE_ACCOUNT: 'saauxfotos', ORIGAMI_AUTHORIZED_UUIDS: JSON.stringify([ID]),
  ORIGAMI_LIBRARIES: '["spotify"]',
  SUPABASE_URL: CONFIG.supabaseUrl, SUPABASE_PUBLISHABLE_KEY: CONFIG.publishableKey, ...changes
}; }
function cookie(response) { return response.headers['set-cookie'][0].split(';')[0]; }
async function fixture(t, options = {}) {
  const env = environment(options.env);
  const runtime = resolveRuntime(env);
  const calls = { manifest: 0, photo: 0, verified: 0 };
  const token = [Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from(JSON.stringify({ sub: ID, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'),
    crypto.randomBytes(32).toString('base64url')].join('.');
  const photoSource = options.photoSource || {
    manifest: async () => { calls.manifest++; return {version: 1, images: [IMAGE.slice(1)]}; },
    openPhoto: async () => { calls.photo++; return {stream: Readable.from([PHOTO]), contentType: 'image/jpeg', contentLength: PHOTO.length}; }
  };
  const server = createServer({runtime, port: 0, photoSource, photoSources: options.photoSources,
    libraryIndexSource: options.libraryIndexSource || {index: async () => ({version: 1, libraries: options.libraryIds || ['spotify']})},
    verifyToken: async incoming => {
      calls.verified++;
      return incoming === token ? {data: {user: {id: ID, email: 'test@example.test', app_metadata: {provider: 'google'}}}, error: null} : {error: new Error('invalid'), data: {user: null}};
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const port = server.address().port;
  function request(url, input = {}) {
    return new Promise((resolve, reject) => {
      const body = input.body;
      const req = http.request({hostname: '127.0.0.1', port, path: url, method: input.method || 'GET', headers: {
        Host: HOST, Connection: 'close', ...(body === undefined ? {} : {'Content-Length': Buffer.byteLength(body)}), ...input.headers
      }}, res => {
        const chunks = [];
        res.on('data', value => chunks.push(value)); res.on('error', reject);
        res.on('end', () => { const bytes = Buffer.concat(chunks); let data;
          try { data = JSON.parse(bytes); } catch (_) {}
          resolve({status: res.statusCode, headers: res.headers, bytes, data});
        });
      });
      req.on('error', reject); req.setTimeout(7000, () => req.destroy(new Error('Test timeout')));
      if (body !== undefined) req.write(body); req.end();
    });
  }
  async function login() {
    const browser = cookie(await request('/api/client-config'));
    return request('/api/session', {method: 'POST', body: '{}', headers: {Origin: ORIGIN, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Cookie: browser}});
  }
  return {env, runtime, calls, server, request, login, token};
}

test('cloud runtime requires explicit HTTPS origin, exact account and a validated port', () => {
  const runtime = resolveRuntime(environment());
  assert.equal(runtime.bind, '0.0.0.0'); assert.equal(runtime.port, 8080); assert.equal(runtime.secureCookies, true);
  assert.equal(runtime.origin, ORIGIN);
  for (const changes of [
    {ORIGAMI_MODE: 'unknown'}, {ORIGAMI_ORIGIN: 'http://' + HOST}, {ORIGAMI_ORIGIN: ORIGIN + '/'},
    {ORIGAMI_ORIGIN: ORIGIN + '?x=1'}, {ORIGAMI_ORIGIN: 'https://user:secret@' + HOST},
    {ORIGAMI_ORIGIN: 'https://origami.azurewebsites.net.attacker.test'}, {ORIGAMI_ORIGIN: 'https://localhost:8683'},
    {WEBSITE_HOSTNAME: 'wrong.azurewebsites.net'}, {PORT: '65536'}, {PORT: '0'}, {PORT: '0080'}, {PORT: '1e3'},
    {PORT: undefined}, {ORIGAMI_STORAGE_ACCOUNT: 'anotheraccount'}, {ORIGAMI_AUTHORIZED_UUIDS: 'not-json'},
    {ORIGAMI_AUTHORIZED_UUIDS: '["test@example.test"]'}
  ]) assert.throws(() => resolveRuntime(environment(changes)));
  assert.equal(resolveRuntime(environment({PORT: undefined, SERVER_PORT: '8081'})).port, 8081);
  assert.equal(resolveRuntime(environment({ORIGAMI_ORIGIN: 'https://origami-unit.azurewebsites.net', WEBSITE_HOSTNAME: 'origami-unit.azurewebsites.net'})).hostname, 'origami-unit.azurewebsites.net');
});

test('local default remains loopback and refuses accidental Azure demo startup', () => {
  assert.deepEqual(resolveRuntime({PORT: '8080'}), {mode: 'local', port: 8683, bind: '127.0.0.1', secureCookies: false});
  assert.throws(() => resolveRuntime({WEBSITE_HOSTNAME: HOST}));
});

test('UUID configuration normalizes, deduplicates and fails closed', () => {
  assert.deepEqual(parseAuthorizedIds(JSON.stringify([ID, ID.toUpperCase()])), [ID]);
  assert.deepEqual(parseAuthorizedIds('[]'), []);
  for (const value of [undefined, '{}', '[null]', '["x@y.test"]', JSON.stringify(Array(65).fill(ID))]) assert.throws(() => parseAuthorizedIds(value));
});

test('cloud config uses environment only, publishes no grants and reads no blobs anonymously', async t => {
  const f = await fixture(t);
  const config = await f.request('/api/client-config');
  assert.deepEqual(config.data, {configured: true, ...CONFIG, callbackPath: '/auth/callback', mode: 'app-service', catalog: 'full', library: 'spotify', libraries: ['spotify']});
  assert.match(config.headers['set-cookie'][0], /; Secure/);
  assert.ok(!JSON.stringify(config.data).includes(ID));
  assert.deepEqual((await f.request('/api/health')).data, {ok: true, mode: 'app-service-auth-beta'});
  for (const url of [IMAGE, PREFIX + 'gallery.json', '/photos/onedrive/other/gallery.json']) assert.equal((await f.request(url)).status, 401);
  assert.deepEqual(f.calls, {manifest: 0, photo: 0, verified: 0});
});

test('cloud secure login delivers manifest and unchanged streamed image with private headers', async t => {
  const f = await fixture(t);
  const login = await f.login(); assert.equal(login.status, 200); assert.equal(login.data.authorized, true);
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure/);
  const headers = {Cookie: cookie(login)};
  assert.deepEqual((await f.request(PREFIX + 'gallery.json', {headers})).data, {version: 1, images: [IMAGE.slice(1)]});
  const image = await f.request(IMAGE, {headers}); assert.equal(image.status, 200); assert.deepEqual(image.bytes, PHOTO);
  assert.equal(image.headers['cache-control'], 'no-store'); assert.equal(image.headers.location, undefined);
  assert.equal(image.headers['content-type'], 'image/jpeg'); assert.equal(image.headers['strict-transport-security'], 'max-age=3600');
  assert.equal(f.calls.photo, 1);
});

test('cloud configured UUIDs do not inherit the local allowlist and support fail-closed revocation', async t => {
  const f = await fixture(t, {env: {ORIGAMI_AUTHORIZED_UUIDS: JSON.stringify([OTHER])}});
  const login = await f.login(); assert.equal(login.data.authorized, false);
  const headers = {Cookie: cookie(login)};
  assert.equal((await f.request(IMAGE, {headers})).status, 403); assert.equal(f.calls.photo, 0);
  f.env.ORIGAMI_AUTHORIZED_UUIDS = JSON.stringify([ID]);
  assert.equal((await f.request(IMAGE, {headers})).status, 200);
  f.env.ORIGAMI_AUTHORIZED_UUIDS = '{invalid';
  assert.equal((await f.request(IMAGE, {headers})).status, 403);
  f.env.ORIGAMI_AUTHORIZED_UUIDS = '[]';
  assert.equal((await f.request('/api/session', {headers})).data.authorized, false);
});

test('forwarded headers cannot change accepted hosts or mutation origins', async t => {
  const f = await fixture(t);
  for (const host of ['attacker.test', 'localhost:8080', HOST + ':8080']) {
    assert.equal((await f.request('/api/health', {headers: {Host: host, 'X-Forwarded-Host': HOST, 'X-Forwarded-Proto': 'https'}})).status, 403);
  }
  assert.equal((await f.request('/api/health', {headers: {'X-Forwarded-Host': 'attacker.test'}})).status, 200);
  assert.equal((await f.request('/api/logout', {method: 'POST', headers: {Origin: 'https://attacker.test', 'X-Forwarded-Host': HOST}})).status, 403);
  assert.equal((await f.request('/auth/callback?code=test', {headers: {Referer: CONFIG.supabaseUrl + '/auth/v1/callback'}})).status, 200);
});

test('cloud refuses unknown photo paths, repository files and root public photos', async t => {
  const f = await fixture(t); const headers = {Cookie: cookie(await f.login())};
  for (const url of [PREFIX + 'f1.jpeg', '/photos/onedrive/instagram/gallery.json', '/photos/onedrive/spotify/../a.jpg']) assert.ok([400,404].includes((await f.request(url, {headers})).status));
  for (const url of ['/f46.jpg', '/beta/config.local.json', '/beta/authorized-users.local.json', '/backend/', '/package.json', '/beta/cloud-config.cjs', '/.env', '/.git/config']) assert.equal((await f.request(url, {headers})).status, 404);
  assert.equal(f.calls.photo, 0);
});

test('logout clears Secure cookie and denies old cloud session before touching Blob', async t => {
  const f = await fixture(t); const headers = {Cookie: cookie(await f.login())};
  const logout = await f.request('/api/logout', {method: 'POST', headers: {...headers, Origin: ORIGIN}});
  assert.equal(logout.status, 200); assert.match(logout.headers['set-cookie'][0], /Max-Age=0; Secure/);
  assert.equal((await f.request(IMAGE, {headers})).status, 401); assert.equal(f.calls.photo, 0);
});

test('logout or UUID revocation while a Blob opens prevents first-byte delivery', async t => {
  for (const action of ['logout', 'revoke']) {
    let release, started; const ready = new Promise(resolve => {started = resolve;}); let stream;
    const f = await fixture(t, {photoSource: {manifest: async () => ({}), openPhoto: async () => {
      started(); await new Promise(resolve => {release = resolve;}); stream = Readable.from([PHOTO]);
      return {stream, contentType: 'image/jpeg', contentLength: PHOTO.length};
    }}});
    const headers = {Cookie: cookie(await f.login())}; const pending = f.request(IMAGE, {headers}); await ready;
    if (action === 'logout') await f.request('/api/logout', {method: 'POST', headers: {...headers, Origin: ORIGIN}});
    else f.env.ORIGAMI_AUTHORIZED_UUIDS = '[]';
    release(); const response = await pending; assert.equal(response.status, action === 'logout' ? 401 : 403);
    assert.notDeepEqual(response.bytes, PHOTO); assert.equal(stream.destroyed, true);
  }
});

test('Blob failures stay sanitized and never fall back to local or public photos', async t => {
  const f = await fixture(t, {photoSource: {manifest: async () => {throw new Error('secret Azure token');}, openPhoto: async () => {throw new Error('secret Azure token');}}});
  const headers = {Cookie: cookie(await f.login())};
  for (const url of [IMAGE, PREFIX + 'gallery.json']) {
    const result = await f.request(url, {headers}); assert.equal(result.status, 503);
    assert.deepEqual(result.data, {error: 'photo_unavailable'}); assert.equal(result.headers.location, undefined);
  }
});

test('eight simultaneous photo requests fit the cloud beta capacity', async t => {
  const f = await fixture(t); const headers = {Cookie: cookie(await f.login())};
  const results = await Promise.all(Array.from({length: 8}, () => f.request(IMAGE, {headers})));
  assert.ok(results.every(response => response.status === 200)); assert.equal(f.calls.photo, 8);
});

test('invalid cloud startup fails before listen and does not log configuration values', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'beta/server.cjs')], {encoding: 'utf8', env: {
    ...process.env, ...environment({SUPABASE_PUBLISHABLE_KEY: 'secret-value-do-not-log'})
  }});
  assert.equal(result.status, 1); assert.match(result.stderr, /startup rejected/); assert.ok(!result.stderr.includes('secret-value')); assert.equal(result.stdout, '');
});


test('real Blob adapter integration delivers the complete catalogue and no anonymous reads', async t => {
  const {createBlobSource} = require('../beta/blob-source.cjs');
  const paths = Array.from({length: 9}, (_, i) => PREFIX.slice(1) + String(i + 1).repeat(64) + '.jpg');
  const blobReads = [];
  const source = createBlobSource({containerClient: {getBlobClient(name) {
    blobReads.push(name);
    const bytes = name === PREFIX.slice(1) + 'gallery.json' ? Buffer.from(JSON.stringify({version: 1, images: paths})) : PHOTO;
    return {
      getProperties: async () => ({contentLength: bytes.length, etag: '"unit-etag"'}),
      download: async (_offset, _length, options) => {
        assert.equal(options.conditions.ifMatch, '"unit-etag"'); assert.equal(options.maxRetryRequests, 0);
        return {readableStreamBody: Readable.from([bytes])};
      }
    };
  }}});
  const f = await fixture(t, {photoSource: source});
  assert.equal((await f.request('/' + paths[0])).status, 401); assert.equal(blobReads.length, 0);
  const headers = {Cookie: cookie(await f.login())};
  const manifest = await f.request(PREFIX + 'gallery.json', {headers});
  assert.deepEqual(manifest.data, {version: 1, images: paths});
  const photos = await Promise.all(paths.map(name => f.request('/' + name, {headers})));
  assert.ok(photos.every(response => response.status === 200 && response.bytes.equals(PHOTO)));
  assert.ok(blobReads.includes(paths[8]));
  const absent = PREFIX.slice(1) + 'f'.repeat(64) + '.jpg';
  assert.equal((await f.request('/' + absent, {headers})).status, 503);
  assert.ok(!blobReads.includes(absent));
});

test('UUID revocation during streaming stops remaining bytes', async t => {
  let release, started;
  const first = new Promise(resolve => {started = resolve;});
  const source = {manifest: async () => ({}), openPhoto: async () => ({
    stream: Readable.from((async function* () {
      yield PHOTO.subarray(0, 2); started();
      await new Promise(resolve => {release = resolve;}); yield PHOTO.subarray(2);
    })()), contentType: 'image/jpeg', contentLength: PHOTO.length
  })};
  const f = await fixture(t, {photoSource: source}); const headers = {Cookie: cookie(await f.login())};
  const pending = f.request(IMAGE, {headers});
  const rejected = assert.rejects(pending);
  await first; f.env.ORIGAMI_AUTHORIZED_UUIDS = '[]'; release();
  await rejected;
  assert.equal((await f.request(IMAGE, {headers})).status, 403);
});

test('fresh cloud process does not accept opaque cookies from a previous instance', async t => {
  const old = await fixture(t); const oldCookie = cookie(await old.login());
  const fresh = await fixture(t);
  assert.equal((await fresh.request('/api/session', {headers: {Cookie: oldCookie}})).status, 401);
  assert.equal((await fresh.request(IMAGE, {headers: {Cookie: oldCookie}})).status, 401);
  assert.equal(fresh.calls.photo, 0);
  assert.equal((await fresh.login()).data.authorized, true);
});

test('cloud ignores obsolete ORIGAMI_LIBRARIES without installing defaults or a duplicate allowlist', () => {
  for (const value of [undefined, '', 'not-json', '["unconfigured"]']) assert.equal(resolveRuntime(environment({ORIGAMI_LIBRARIES: value})).libraryIds, undefined);
  const custom = resolveRuntime(environment({ORIGAMI_ORIGIN: 'https://fx.rober.to'}));
  assert.equal(custom.origin, 'https://fx.rober.to'); assert.equal(custom.hostname, 'fx.rober.to');
  for (const origin of ['http://fx.rober.to', 'https://fx.rober.to/', 'https://fx.rober.to.attacker.test', 'https://other.rober.to', 'https://FX.rober.to', 'https://fx.rober.to:443']) assert.throws(() => resolveRuntime(environment({ORIGAMI_ORIGIN: origin})));
});

test('four private libraries deliver complete separate catalogues without anonymous or unconfigured reads', async t => {
  const {createBlobSource} = require('../beta/blob-source.cjs');
  const ids = ['spotify', 'instagram', 'bing', 'mx2026'];
  const records = new Map(), blobReads = [], photoSources = {};
  for (const id of ids) {
    const images = Array.from({length: 12}, (_, i) => 'photos/onedrive/' + id + '/' + (i + 1).toString(16).padStart(64, '0') + '.jpg');
    records.set('photos/onedrive/' + id + '/gallery.json', Buffer.from(JSON.stringify({version: 1, images})));
    for (const image of images) records.set(image, PHOTO);
  }
  const containerClient = {getBlobClient(name) {
    blobReads.push(name);
    const bytes = records.get(name);
    assert.ok(bytes, 'Unexpected or cross-library Blob access: ' + name);
    return {
      getProperties: async () => ({contentLength: bytes.length, etag: '"unit"'}),
      download: async () => ({readableStreamBody: Readable.from([bytes])})
    };
  }};
  for (const libraryId of ids) photoSources[libraryId] = createBlobSource({containerClient, libraryId});
  const f = await fixture(t, {libraryIds: ids, photoSources});
  assert.deepEqual((await f.request('/api/client-config')).data.libraries, ids);
  for (const id of ids) assert.equal((await f.request('/photos/onedrive/' + id + '/gallery.json')).status, 401);
  assert.equal(blobReads.length, 0);
  const headers = {Cookie: cookie(await f.login())};
  for (const id of ids) {
    const response = await f.request('/photos/onedrive/' + id + '/gallery.json', {headers});
    assert.equal(response.status, 200); assert.equal(response.data.images.length, 12);
    assert.ok(response.data.images.every(photo => photo.startsWith('photos/onedrive/' + id + '/')));
    const photo = await f.request('/' + response.data.images.at(-1), {headers});
    assert.equal(photo.status, 200); assert.deepEqual(photo.bytes, PHOTO);
  }
  const before = blobReads.length;
  for (const route of ['/photos/onedrive/unconfigured/gallery.json', '/photos/onedrive/spotify/instagram/gallery.json']) {
    assert.equal((await f.request(route, {headers})).status, 404);
  }
  assert.equal(blobReads.length, before);
  f.env.ORIGAMI_AUTHORIZED_UUIDS = JSON.stringify([OTHER]);
  for (const id of ids) assert.equal((await f.request('/photos/onedrive/' + id + '/gallery.json', {headers})).status, 403);
  assert.equal(blobReads.length, before);
  await f.request('/api/logout', {method: 'POST', body: '{}', headers: {...headers, Origin: ORIGIN, 'Content-Type': 'application/json'}});
  for (const id of ids) assert.equal((await f.request('/photos/onedrive/' + id + '/gallery.json', {headers})).status, 401);
  assert.equal(blobReads.length, before);
});


test('index drives menu and private route additions/removals in the same cloud process, ignoring old variable', async t => {
  let ids = ['spotify']; let indexReads = 0;
  const instagram = '/photos/onedrive/instagram/gallery.json';
  const f = await fixture(t, {env: {ORIGAMI_LIBRARIES: '["unconfigured"]'}, libraryIndexSource: {index: async () => {indexReads++; return {version:1,libraries:[...ids]};}},
    photoSources: {instagram: {manifest: async () => ({version:1,images:[]})}}});
  assert.equal((await f.request(instagram)).status,401); assert.equal(indexReads,0);
  const headers = {Cookie:cookie(await f.login())};
  assert.equal((await f.request(instagram,{headers})).status,404);
  ids = ['spotify','instagram'];
  assert.deepEqual((await f.request('/api/client-config')).data.libraries,ids);
  assert.deepEqual((await f.request('/api/session',{headers})).data.libraries,ids);
  assert.equal((await f.request(instagram,{headers})).status,200);
  ids = ['instagram'];
  assert.equal((await f.request(IMAGE,{headers})).status,404); assert.equal(f.calls.photo,0);
  assert.equal((await f.request('/api/session',{headers})).data.library,'instagram');
  ids=[];
  assert.deepEqual((await f.request('/api/client-config')).data.libraries,[]);
  assert.equal((await f.request('/api/client-config')).data.library,null);
  assert.equal((await f.request(instagram,{headers})).status,404);
});

test('failed or malformed index never uses ORIGAMI_LIBRARIES/defaults or grants anonymous access',async t=>{
  let broken=false;
  const f=await fixture(t,{libraryIndexSource:{index:async()=>{if(broken)throw new Error('private Azure credential');return {version:1,libraries:['spotify']};}}});
  const headers={Cookie:cookie(await f.login())}; broken=true;
  assert.equal((await f.request('/api/client-config')).status,503);
  assert.equal((await f.request('/api/session',{headers})).status,503);
  const response=await f.request(IMAGE,{headers}); assert.equal(response.status,503); assert.deepEqual(response.data,{error:'libraries_unavailable'});
  assert.equal(f.calls.photo,0); assert.equal((await f.request(IMAGE)).status,401);
  const malformed=await fixture(t,{libraryIndexSource:{index:async()=>({version:1,libraries:['spotify','spotify']})}});
  assert.equal((await malformed.request('/api/client-config')).status,503);
});

test('library removed during photo open prevents first-byte delivery even with cached photo manifest',async t=>{
  let ids=['spotify'], release, started; const ready=new Promise(resolve=>{started=resolve;});
  const f=await fixture(t,{libraryIndexSource:{index:async()=>({version:1,libraries:ids})},photoSource:{openPhoto:async()=>{
    started(); await new Promise(resolve=>{release=resolve;}); return {stream:Readable.from([PHOTO]),contentType:'image/jpeg',contentLength:PHOTO.length};
  }}});
  const headers={Cookie:cookie(await f.login())}; const pending=f.request(IMAGE,{headers}); await ready;
  ids=[]; release(); const result=await pending; assert.equal(result.status,404); assert.notDeepEqual(result.bytes,PHOTO);
});


test('cloud session renewal refreshes both separate HttpOnly Secure cookies', async t => {
  const f = await fixture(t);
  const login = await f.login();
  assert.equal(login.status, 200);
  assert.equal(login.headers['set-cookie'].length, 2);
  assert.match(login.headers['set-cookie'][0], /^origami_beta_session=/);
  assert.match(login.headers['set-cookie'][1], /^origami_beta_browser=/);
  for (const value of login.headers['set-cookie']) {
    assert.match(value, /; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
    assert.doesNotMatch(value, /Domain=/);
  }
});

test('logout during asynchronous catalogue validation prevents either renewal cookie from being issued', async t => {
  let block = false, release, notify;
  const started = new Promise(resolve => { notify = resolve; });
  const f = await fixture(t, {libraryIndexSource: {index: async () => {
    if (block) { notify(); await new Promise(resolve => { release = resolve; }); }
    return {version: 1, libraries: ['spotify']};
  }}});
  const config = await f.request('/api/client-config');
  const browser = cookie(config);
  block = true;
  const pending = f.request('/api/session', {method: 'POST', headers: {Origin: ORIGIN, Cookie: browser, Authorization: 'Bearer ' + f.token}});
  await started;
  const logout = await f.request('/api/logout', {method: 'POST', headers: {Origin: ORIGIN, Cookie: browser}});
  assert.equal(logout.status, 200);
  release();
  const result = await pending;
  assert.equal(result.status, 409);
  assert.equal(result.data.error, 'session_cancelled');
  assert.equal(result.headers['set-cookie'], undefined);
  assert.equal((await f.request(IMAGE, {headers: {Cookie: browser}})).status, 401);
});
