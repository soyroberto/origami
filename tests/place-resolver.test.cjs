'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { createPlaceResolver, resolvePlace } = require('../beta/place-resolver.cjs');
const moduleFilename = require.resolve('../beta/place-resolver.cjs');
const moduleSource = fs.readFileSync(moduleFilename, 'utf8');
const RADIUS_KM = 6371.0088;
const MAX_BYTES = 128 * 1024 * 1024;

function catalogue(places = []) {
  return {
    version: 1,
    source: {
      name: 'GeoNames',
      license: 'CC BY 4.0',
      urls: ['https://download.geonames.org/export/dump/cities500.zip'],
      sha256: { 'cities500.zip': 'a'.repeat(64) }
    },
    places
  };
}

function expectCatalogueError(operation) {
  assert.throws(operation, error => error.message === 'Invalid offline place catalogue.' &&
    error.code === 'PLACE_INVALID_CATALOGUE');
}

function point(latitude, longitude) {
  if (latitude === 90) return [0, 0, 1];
  if (latitude === -90) return [0, 0, -1];
  const lat = latitude * Math.PI / 180;
  const lon = longitude * Math.PI / 180;
  const c = Math.cos(lat);
  if (Math.abs(longitude) === 180) return [-c, 0, Math.sin(lat)];
  return [c * Math.cos(lon), c * Math.sin(lon), Math.sin(lat)];
}

function sphericalDistance(a, b) {
  const cross = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
  return RADIUS_KM * Math.atan2(cross, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
}

function bruteForce(rows, latitude, longitude) {
  const query = point(latitude, longitude);
  let best;
  let distance = Infinity;
  for (const row of rows) {
    const candidate = sphericalDistance(query, point(row[1], row[2]));
    if (candidate < distance || (candidate === distance && (!best || row[0] < best[0]))) {
      best = row;
      distance = candidate;
    }
  }
  return { row: best, distance };
}

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Execute a fresh module in a VM with a bounded, read-only fake filesystem.
// No test creates or changes beta/data, and no fake filesystem reads real data.
function isolatedModule(bytes = zlib.gzipSync(JSON.stringify(catalogue([[1, 0, 0, 'Origen', 'ES', 'Región']]))), config = {}) {
  const calls = { fs: [], require: [], close: 0, angles: 0, gunzip: [] };
  const filename = '/offline/beta/data/geonames-cities500.json.gz';
  const stat = {
    dev: 1, ino: 2, size: bytes.length, mtimeMs: 3, ctimeMs: 4,
    isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false
  };
  let fstats = 0;
  const fakeFs = {
    constants: fs.constants,
    lstatSync(path) {
      calls.fs.push(['lstat', path]);
      if (config.missing) throw Object.assign(new Error('PRIVATE /secret/catalogue'), { code: 'ENOENT' });
      if (path === '/offline/beta/data') {
        return { ...stat, isFile: () => false, isDirectory: () => !config.badDirectory, isSymbolicLink: () => Boolean(config.directorySymlink) };
      }
      assert.equal(path, filename);
      return {
        ...stat,
        size: config.size === undefined ? bytes.length : config.size,
        isFile: () => !config.nonRegular,
        isSymbolicLink: () => Boolean(config.symlink)
      };
    },
    openSync(path, flags) {
      calls.fs.push(['open', path, flags]);
      assert.equal(path, filename);
      if (config.openError) throw new Error('PRIVATE /secret/open');
      return 42;
    },
    fstatSync(descriptor) {
      assert.equal(descriptor, 42);
      calls.fs.push(['fstat']);
      fstats += 1;
      if (config.fstatError) throw new Error('PRIVATE /secret/fstat');
      return {
        ...stat,
        ino: config.replaced ? 99 : stat.ino,
        mtimeMs: config.changed && fstats > 1 ? 99 : stat.mtimeMs
      };
    },
    readSync(descriptor, buffer, offset, length, position) {
      assert.equal(descriptor, 42);
      calls.fs.push(['read', length]);
      if (config.readError) throw new Error('PRIVATE /secret/read');
      return bytes.copy(buffer, offset, position, Math.min(bytes.length, position + length));
    },
    closeSync(descriptor) {
      assert.equal(descriptor, 42);
      calls.close += 1;
      if (config.closeError) throw new Error('PRIVATE /secret/close');
    }
  };
  const fakeZlib = {
    gunzipSync(buffer, options) {
      calls.gunzip.push(options);
      if (config.gunzip) return config.gunzip(buffer, options);
      return zlib.gunzipSync(buffer, options);
    }
  };
  const math = Object.create(Math);
  math.atan2 = (...args) => {
    calls.angles += 1;
    return Math.atan2(...args);
  };
  const exports = {};
  const sandbox = {
    module: { exports }, exports, __dirname: '/offline/beta', Buffer, URL, TextDecoder,
    Math: math, Intl: config.Intl || Intl,
    fetch() { assert.fail('Network fetch is forbidden'); },
    WebSocket: class { constructor() { assert.fail('WebSocket is forbidden'); } },
    require(name) {
      calls.require.push(name);
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:zlib') return fakeZlib;
      assert.fail(`Non-permitted dependency or network module: ${name}`);
    }
  };
  vm.runInNewContext(moduleSource, sandbox, { filename: moduleFilename, timeout: 10000 });
  // VM catalogue/options have the VM's prototypes, as strict validation requires.
  function create(options) {
    sandbox.optionsJson = JSON.stringify(options);
    return vm.runInNewContext('module.exports.createPlaceResolver(JSON.parse(optionsJson))', sandbox);
  }
  return { api: sandbox.module.exports, calls, create };
}

test('exports synchronous resolver factory and lazy singleton entry point', () => {
  assert.equal(typeof createPlaceResolver, 'function');
  assert.equal(typeof resolvePlace, 'function');
  const loaded = isolatedModule();
  assert.deepEqual(loaded.calls.require, ['node:fs', 'node:zlib']);
  assert.equal(loaded.calls.fs.length, 0);
  const resolver = loaded.api.createPlaceResolver();
  assert.equal(loaded.calls.fs.length, 0);
  assert.throws(() => resolver.resolve('0', 0), error => error.code === 'PLACE_INVALID_COORDINATES');
  assert.equal(loaded.calls.fs.length, 0);
  const first = resolver.resolve(0, 0);
  assert.equal(first.locality, 'Origen');
  assert.equal(loaded.calls.close, 1);
  assert.equal(loaded.calls.fs.filter(call => call[0] === 'open').length, 1);
  assert.strictEqual(resolver.resolve(0, 0), first);
  assert.equal(loaded.api.resolvePlace(0, 0).locality, 'Origen');
  assert.equal(loaded.api.createPlaceResolver().resolve(0, 0).locality, 'Origen');
  assert.equal(loaded.calls.fs.filter(call => call[0] === 'open').length, 1, 'default index is shared');
  const flags = loaded.calls.fs.find(call => call[0] === 'open')[2];
  if (fs.constants.O_NOFOLLOW) assert.ok(flags & fs.constants.O_NOFOLLOW);
  assert.equal(loaded.calls.gunzip[0].maxOutputLength, MAX_BYTES);
});

test('zero latitude/longitude are valid; output is approximate, attributed and Spanish', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([[1, 0, 0, 'Origen', 'ES', 'Región']]) });
  const result = resolver.resolve(0, 0);
  assert.deepEqual(result, {
    label: 'Cerca de Origen, Región, España', locality: 'Origen', region: 'Región', country: 'España',
    countryCode: 'ES', approximate: true, distanceKm: 0, source: 'geonames-offline',
    attribution: 'GeoNames · CC BY 4.0', attributionUrl: 'https://www.geonames.org/'
  });
  assert.ok(Object.isFrozen(result));
  assert.equal('address' in result, false);
  assert.equal('street' in result, false);
  assert.equal('latitude' in result, false);
  assert.equal('longitude' in result, false);
});

test('Spanish country rendering and graceful country-code fallback', () => {
  const rows = [[1, 0, 0, 'Uno', 'US', ''], [2, 10, 10, 'Dos', 'DE', ''], [3, 20, 20, 'Tres', 'AA', '']];
  const resolver = createPlaceResolver({ catalogue: catalogue(rows) });
  assert.equal(resolver.resolve(0, 0).country, 'Estados Unidos');
  assert.equal(resolver.resolve(10, 10).country, 'Alemania');
  assert.equal(resolver.resolve(20, 20).country, 'AA');
  const loaded = isolatedModule(undefined, { Intl: { DisplayNames: class { constructor() { throw new Error('No ICU'); } } } });
  assert.equal(loaded.api.resolvePlace(0, 0).country, 'ES');
});

test('duplicate label segments are reduced without changing the locality/admin fields', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([
    [1, 0, 0, ' Madrid ', 'ES', 'madrid'],
    [2, 10, 10, 'España', 'ES', 'España'],
    [3, 20, 20, 'Peña', 'ES', 'Pen\u0303a'],
    [4, 30, 30, 'تهران\u200cنو', 'IR', '']
  ]) });
  const madrid = resolver.resolve(0, 0);
  assert.equal(madrid.label, 'Cerca de Madrid, España');
  assert.equal(madrid.region, 'madrid');
  assert.equal(resolver.resolve(10, 10).label, 'Cerca de España');
  assert.equal(resolver.resolve(20, 20).label, 'Cerca de Peña, España');
  assert.ok(resolver.resolve(30, 30).label.includes('تهران\u200cنو'));
});

test('dateline neighbors and exact +/-180 locations use spherical nearest, not flat longitude', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([
    [1, 0, -179.9, 'Oeste', 'FJ', ''],
    [2, 0, 179, 'Este lejano', 'FJ', ''],
    [3, 20, 180, 'Meridiano', 'FJ', '']
  ]) });
  assert.equal(resolver.resolve(0, 179.95).locality, 'Oeste');
  assert.equal(resolver.resolve(20, -180).locality, 'Meridiano');
  assert.equal(resolver.resolve(20, -180).distanceKm, 0);
  assert.equal(resolver.resolve(20, 180).distanceKm, 0);
});

test('poles do not depend on longitude; near-pole nearest uses sphere geometry', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([
    [1, 90, 25, 'Polo norte', 'NO', ''],
    [2, -90, -150, 'Polo sur', 'AQ', ''],
    [3, 89.8, 170, 'Norte cercano', 'NO', ''],
    [4, 89.5, -10, 'Norte lejano', 'NO', '']
  ]) });
  for (const longitude of [-180, -120, 0, 75, 180]) {
    assert.equal(resolver.resolve(90, longitude).locality, 'Polo norte');
    assert.equal(resolver.resolve(90, longitude).distanceKm, 0);
    assert.equal(resolver.resolve(-90, longitude).locality, 'Polo sur');
    assert.equal(resolver.resolve(-90, longitude).distanceKm, 0);
  }
  assert.equal(resolver.resolve(89.81, -179).locality, 'Norte cercano');
});

test('empty catalogue, remote ocean, antipodes and exact distance threshold return sensible results', () => {
  assert.equal(createPlaceResolver({ catalogue: catalogue() }).resolve(0, 0), null);
  const data = catalogue([[1, 0, 0, 'Origen', 'ES', '']]);
  assert.equal(createPlaceResolver({ catalogue: data }).resolve(0, 180), null);
  assert.equal(createPlaceResolver({ catalogue: data }).resolve(-40, -140), null);
  const global = createPlaceResolver({ catalogue: data, maxDistanceKm: 21000 });
  const antipode = global.resolve(0, 180);
  assert.equal(antipode.locality, 'Origen');
  assert.equal(antipode.distanceKm, Math.round(Math.PI * RADIUS_KM * 1000) / 1000);
  assert.ok(Number.isFinite(antipode.distanceKm));
  const distance = sphericalDistance(point(0, 0), point(0, 1));
  assert.equal(createPlaceResolver({ catalogue: data, maxDistanceKm: distance }).resolve(0, 1).locality, 'Origen');
  assert.equal(createPlaceResolver({ catalogue: data, maxDistanceKm: distance - 1e-8 }).resolve(0, 1), null);
  assert.equal(createPlaceResolver({ catalogue: data, maxDistanceKm: 0 }).resolve(0, 0).distanceKm, 0);
  assert.equal(createPlaceResolver({ catalogue: data, maxDistanceKm: 0 }).resolve(0, 1e-8), null);
});

test('KD nearest agrees with independent brute force across seeded global fixtures', () => {
  const random = seededRandom(0xc0ffee);
  const rows = Array.from({ length: 1500 }, (_, i) => [
    i + 1, random() * 180 - 90, random() * 360 - 180, `Lugar ${i + 1}`, 'ES', `Región ${i % 7}`
  ]);
  rows.push([1501, 90, 120, 'Polo', 'NO', ''], [1502, 0, -179.99, 'Dateline', 'FJ', '']);
  const resolver = createPlaceResolver({ catalogue: catalogue(rows), cacheSize: 0, maxDistanceKm: 21000 });
  const queries = [[0, 0], [90, -100], [-90, 180], [0, 179.99], [89.999, -179.999], [-89.99, 179.9]];
  for (let i = 0; i < 250; i += 1) queries.push([random() * 180 - 90, random() * 360 - 180]);
  for (const [latitude, longitude] of queries) {
    const expected = bruteForce(rows, latitude, longitude);
    const actual = resolver.resolve(latitude, longitude);
    assert.equal(actual.locality, expected.row[3], `nearest at ${latitude},${longitude}`);
    assert.equal(actual.distanceKm, Math.round(expected.distance * 1000) / 1000);
  }
});

test('balanced index handles ordered/coincident fixtures and breaks exact ties by geoname ID', () => {
  const rows = Array.from({ length: 12000 }, (_, i) => [i + 1, 0, -179 + i * 358 / 12000, `Orden ${i}`, 'ES', '']);
  const resolver = createPlaceResolver({ catalogue: catalogue(rows), maxDistanceKm: 21000 });
  for (const longitude of [-180, -90, 0, 90, 180]) {
    assert.equal(resolver.resolve(0, longitude).locality, bruteForce(rows, 0, longitude).row[3]);
  }
  const repeated = Array.from({ length: 4096 }, (_, i) => [4096 - i, 1, 2, `Coincidente ${4096 - i}`, 'ES', '']);
  assert.equal(createPlaceResolver({ catalogue: catalogue(repeated) }).resolve(1, 2).locality, 'Coincidente 1');
});

test('close-to-antipode candidates are compared accurately despite chord-distance cancellation', () => {
  const rows = [[1, 0, 180, 'Antípoda exacta', 'ES', ''], [2, 0, 179.9999999, 'Antípoda cercana', 'ES', '']];
  const resolver = createPlaceResolver({ catalogue: catalogue(rows), maxDistanceKm: 21000 });
  assert.equal(resolver.resolve(0, 0).locality, bruteForce(rows, 0, 0).row[3]);
});

test('LRU uses exact coordinate keys, refreshes hits, is bounded and caches immutable results', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([[1, 0, 0, 'Origen', 'ES', '']]), cacheSize: 2 });
  const a = resolver.resolve(0, 0);
  const b = resolver.resolve(0, 0.01);
  assert.strictEqual(resolver.resolve(0, 0), a);
  resolver.resolve(0, 0.02);
  assert.strictEqual(resolver.resolve(0, 0), a, 'recently hit entry remains');
  assert.notStrictEqual(resolver.resolve(0, 0.01), b, 'least recently used entry was evicted');
  assert.throws(() => { a.label = 'Poisoned'; }, TypeError);
  assert.throws(() => { a.locality = 'Poisoned'; }, TypeError);
  assert.throws(() => { a.distanceKm = 12345; }, TypeError);
  assert.throws(() => { a.untrusted = true; }, TypeError);
  assert.equal(resolver.resolve(0, 0).label, 'Cerca de Origen, España');
  assert.strictEqual(resolver.resolve(-0, -0), resolver.resolve(0, 0));
  const near = createPlaceResolver({ catalogue: catalogue([
    [1, 0, 0, 'A', 'ES', ''], [2, 0, 0.0002, 'B', 'ES', '']
  ]) });
  assert.equal(near.resolve(0, 0.000099).locality, 'A');
  assert.equal(near.resolve(0, 0.000101).locality, 'B', 'no rounded cell may choose the wrong nearest');
  const disabled = createPlaceResolver({ catalogue: catalogue([[1, 0, 0, 'Origen', 'ES', '']]), cacheSize: 0 });
  assert.notStrictEqual(disabled.resolve(0, 0), disabled.resolve(0, 0));
});

test('default cache is capped at 256 and null results use LRU caching too', () => {
  const resolver = createPlaceResolver({ catalogue: catalogue([[1, 0, 0, 'Origen', 'ES', '']]) });
  const first = resolver.resolve(0, 0);
  for (let i = 1; i <= 256; i += 1) resolver.resolve(0, i / 10000);
  assert.notStrictEqual(resolver.resolve(0, 0), first);
  const loaded = isolatedModule();
  const cached = loaded.create({ cacheSize: 1 });
  assert.equal(cached.resolve(0, 180), null);
  const firstWork = loaded.calls.angles;
  assert.ok(firstWork > 0);
  assert.equal(cached.resolve(0, 180), null);
  assert.equal(loaded.calls.angles, firstWork, 'null cache hit does not query index');
  cached.resolve(0, 0);
  cached.resolve(0, 180);
  assert.ok(loaded.calls.angles > firstWork, 'null entry is evicted like any LRU entry');
});

test('caller catalogue mutation after construction cannot change results or nearest selection', () => {
  const data = catalogue([[1, 0, 0, 'Original', 'ES', 'Región'], [2, 10, 10, 'Segundo', 'US', 'Estado']]);
  const resolver = createPlaceResolver({ catalogue: data });
  data.places[0].splice(0, 6, 99, 10, 10, 'Poisoned', 'US', 'Poisoned');
  data.places[1][3] = 'Poisoned';
  data.places.length = 0;
  data.source.name = 'Poisoned';
  assert.equal(resolver.resolve(0, 0).label, 'Cerca de Original, Región, España');
  assert.equal(resolver.resolve(10, 10).locality, 'Segundo');
});

test('invalid coordinates throw sanitized errors without coercion or catalogue reads', () => {
  const loaded = isolatedModule();
  const resolver = loaded.api.createPlaceResolver();
  const bad = [NaN, Infinity, -Infinity, '0', null, undefined, true, {}, [], 1n,
    { valueOf() { assert.fail('Coordinates must not be coerced'); } }];
  for (const value of bad) {
    for (const pair of [[value, 0], [0, value]]) {
      assert.throws(() => resolver.resolve(...pair), error =>
        error.message === 'Invalid geographic coordinates.' && error.code === 'PLACE_INVALID_COORDINATES');
    }
  }
  for (const pair of [[90.00001, 0], [-90.00001, 0], [0, 180.00001], [0, -180.00001]]) {
    assert.throws(() => resolver.resolve(...pair), error => error.code === 'PLACE_INVALID_COORDINATES');
  }
  assert.equal(loaded.calls.fs.length, 0);
});

test('invalid options reject paths, unbounded caches, non-finite radii and accessors', () => {
  const bad = [null, [], 'x', 1, { cacheSize: -1 }, { cacheSize: 257 }, { cacheSize: Infinity },
    { cacheSize: 0.5 }, { cacheSize: '1' }, { maxDistanceKm: -1 }, { maxDistanceKm: Infinity },
    { maxDistanceKm: NaN }, { maxDistanceKm: '100' }, { filename: '/secret/catalogue' },
    { path: '/secret/catalogue' }, Object.create({ catalogue: catalogue() })];
  const accessor = {};
  Object.defineProperty(accessor, 'catalogue', { get() { assert.fail('Do not execute catalogue accessors'); } });
  bad.push(accessor);
  for (const options of bad) {
    assert.throws(() => createPlaceResolver(options), error =>
      error.message === 'Invalid place resolver options.' && error.code === 'PLACE_INVALID_OPTIONS');
  }
});

test('catalogue and source shapes, version, provenance and digests are strictly checked', () => {
  const bad = [null, [], {}, { version: 1 }, { ...catalogue(), version: 2 },
    { ...catalogue(), extra: true }, Object.create(catalogue()), { ...catalogue(), places: {} },
    { ...catalogue(), source: {} }];
  const sourcePatches = [null, { name: 'Other' }, { license: 'Other' }, { extra: true },
    { urls: [] }, { urls: ['file:///secret/catalogue'] }, { urls: ['https://u:p@example.com'] },
    { urls: ['https://example.com/\nPRIVATE'] }, { urls: ['https://example.com/' + 'x'.repeat(2048)] },
    { urls: Array(17).fill('https://example.com') }, { sha256: {} }, { sha256: [] },
    { sha256: { 'cities500.zip': 'not a digest' } }, { sha256: { constructor: 'a'.repeat(64) } },
    { sha256: JSON.parse('{"__proto__":"' + 'a'.repeat(64) + '"}') }];
  for (const patch of sourcePatches) {
    const data = catalogue();
    data.source = patch === null ? null : { ...data.source, ...patch };
    bad.push(data);
  }
  const source = catalogue();
  Object.defineProperty(source.source, 'name', { get() { assert.fail('Do not execute source accessors'); } });
  bad.push(source);
  const sparse = catalogue();
  sparse.places = Array(1);
  bad.push(sparse);
  const withProperty = catalogue();
  withProperty.places.extra = true;
  bad.push(withProperty);
  for (const data of bad) expectCatalogueError(() => createPlaceResolver({ catalogue: data }));
});

test('row bounds, IDs, coordinates, Unicode labels, country codes and prototype labels are validated', () => {
  const base = [1, 0, 0, 'Localidad', 'ES', 'Región'];
  const changes = [
    [0, 0], [0, -1], [0, 1.5], [0, Number.MAX_SAFE_INTEGER + 1], [0, '1'],
    [1, NaN], [1, Infinity], [1, 90.01], [1, -90.01], [2, 180.01], [2, -180.01], [2, '0'],
    [3, ''], [3, '  '], [3, null], [3, 'a'.repeat(201)], [3, '😀'.repeat(201)],
    [3, '__proto__'], [3, 'Constructor'], [5, 'prototype'], [5, 'r'.repeat(201)],
    [3, 'Nul\u0000Name'], [5, 'Control\u001f'], [3, 'New\nLine'], [3, 'Delete\u007f'],
    [3, 'Bidi\u202e'], [3, 'Separator\u2028'], [3, 'Surrogate\ud800'],
    [4, 'es'], [4, 'ESP'], [4, 'E1'], [4, ' ES'], [4, null]
  ];
  for (const [column, replacement] of changes) {
    const row = [...base];
    row[column] = replacement;
    expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue([row]) }));
  }
  for (const row of [[...base, 'extra'], base.slice(0, 5), {}, Array(6)]) {
    expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue([row]) }));
  }
  const accessor = [...base];
  Object.defineProperty(accessor, '3', { get() { assert.fail('Do not execute row accessors'); } });
  expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue([accessor]) }));
  expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue([base, [...base]]) }));
  const legal = createPlaceResolver({ catalogue: catalogue([[Number.MAX_SAFE_INTEGER, 0, 0, '😀'.repeat(200), 'ES', '']]) });
  assert.equal(legal.resolve(0, 0).locality, '😀'.repeat(200));
});

test('oversized row counts and injected catalogue byte budgets are rejected', () => {
  expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue(Array(300001)) }));
  // Dense input stays below the row cap but exceeds the same decoded byte cap.
  const locality = '😀'.repeat(200);
  const region = '😃'.repeat(200);
  const rows = Array.from({ length: 90000 }, (_, i) => [i + 1, 0, 0, locality, 'ES', region]);
  expectCatalogueError(() => createPlaceResolver({ catalogue: catalogue(rows) }));
});

test('default loader rejects invalid gzip, JSON, UTF-8, schema and oversized compressed files', () => {
  const cases = [Buffer.from('not gzip'), zlib.gzipSync('not JSON'), zlib.gzipSync(Buffer.from([0xff])),
    zlib.gzipSync(JSON.stringify({ version: 2 })), zlib.gzipSync(JSON.stringify(catalogue([[1, 100, 0, 'Bad', 'ES', '']]))),
    zlib.gzipSync(JSON.stringify(catalogue([[1, 0, 0, 'A', 'ES', ''], [1, 1, 1, 'B', 'ES', '']])) )];
  const validGzip = zlib.gzipSync(JSON.stringify(catalogue()));
  cases.push(validGzip.subarray(0, validGzip.length - 5));
  for (const bytes of cases) {
    const loaded = isolatedModule(bytes);
    expectCatalogueError(() => loaded.api.resolvePlace(0, 0));
    assert.equal(loaded.calls.close, 1);
  }
  for (const size of [0, -1, 32 * 1024 * 1024 + 1, Infinity]) {
    const loaded = isolatedModule(undefined, { size });
    expectCatalogueError(() => loaded.api.resolvePlace(0, 0));
    assert.equal(loaded.calls.fs.some(call => call[0] === 'open'), false);
  }
});

test('gzip expansion is bounded by actual zlib maxOutputLength, including gzip bombs', () => {
  const bomb = zlib.gzipSync(Buffer.alloc(MAX_BYTES + 1, 32), { level: 1 });
  assert.ok(bomb.length < 32 * 1024 * 1024);
  const loaded = isolatedModule(bomb);
  expectCatalogueError(() => loaded.api.resolvePlace(0, 0));
  assert.equal(loaded.calls.gunzip[0].maxOutputLength, MAX_BYTES);
  assert.equal(loaded.calls.close, 1);
});

test('regular/non-symlink checks, replacement detection and read-change checks are enforced', () => {
  for (const config of [{ symlink: true }, { directorySymlink: true }, { nonRegular: true },
    { badDirectory: true }, { replaced: true }, { changed: true }]) {
    const loaded = isolatedModule(undefined, config);
    expectCatalogueError(() => loaded.api.resolvePlace(0, 0));
    if (config.replaced || config.changed) assert.equal(loaded.calls.close, 1);
    else assert.equal(loaded.calls.fs.some(call => call[0] === 'open'), false);
  }
});

test('filesystem failures are sanitized, close descriptors and can be retried lazily', () => {
  for (const config of [{ missing: true }, { openError: true }, { fstatError: true }, { readError: true }]) {
    const loaded = isolatedModule(undefined, config);
    assert.throws(() => loaded.api.resolvePlace(0, 0), error =>
      error.message === 'Offline place catalogue is unavailable.' && error.code === 'PLACE_CATALOGUE_UNAVAILABLE' &&
      !error.stack.includes('/secret/'));
    if (config.fstatError || config.readError) assert.equal(loaded.calls.close, 1);
  }
  const config = { missing: true };
  const loaded = isolatedModule(undefined, config);
  assert.throws(() => loaded.api.resolvePlace(0, 0), error => error.code === 'PLACE_CATALOGUE_UNAVAILABLE');
  config.missing = false;
  assert.equal(loaded.api.resolvePlace(0, 0).locality, 'Origen');
  const closeFailure = isolatedModule(undefined, { closeError: true });
  assert.equal(closeFailure.api.resolvePlace(0, 0).locality, 'Origen');
});

test('module has no network dependency, no fetch fallback and only reads its fixed file', () => {
  const offline = isolatedModule();
  assert.equal(offline.api.resolvePlace(0, 0).source, 'geonames-offline');
  assert.deepEqual(offline.calls.require, ['node:fs', 'node:zlib']);
  assert.deepEqual([...new Set(offline.calls.fs.filter(call => ['lstat', 'open'].includes(call[0])).map(call => call[1]))],
    ['/offline/beta/data', '/offline/beta/data/geonames-cities500.json.gz']);
  const injected = isolatedModule(undefined, { missing: true });
  const resolver = injected.create({ catalogue: catalogue([[1, 0, 0, 'Offline', 'ES', '']]) });
  assert.equal(resolver.resolve(0, 0).locality, 'Offline');
  assert.equal(resolver.resolve(0, 180), null);
  assert.equal(injected.calls.fs.length, 0, 'injection never touches the disk or a network');
});
