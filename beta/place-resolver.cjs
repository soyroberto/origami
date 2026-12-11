'use strict';

// This module never uses a network service. The only on-disk input is this
// private, fixed filename; catalogue injection is for trusted application code.
const fs = require('node:fs');
const zlib = require('node:zlib');
const DATA_DIRECTORY = `${__dirname}/data`;
const DATA_FILENAME = `${DATA_DIRECTORY}/geonames-cities500.json.gz`;
const MAX_ROWS = 300000;
const MAX_COMPRESSED_BYTES = 32 * 1024 * 1024;
const MAX_CATALOGUE_BYTES = 128 * 1024 * 1024;
const EARTH_RADIUS_KM = 6371.0088; // IUGG mean spherical Earth radius.
const DEG_TO_RAD = Math.PI / 180;
const UNSAFE_LABEL = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const PROTOTYPE_LABEL = /^(?:__proto__|prototype|constructor)$/i;
let defaultIndex;
let defaultResolver;
let countryNames;
const countryCache = new Map();

function failure(kind) {
  const definitions = {
    coordinates: ['Invalid geographic coordinates.', 'PLACE_INVALID_COORDINATES', TypeError],
    options: ['Invalid place resolver options.', 'PLACE_INVALID_OPTIONS', TypeError],
    catalogue: ['Invalid offline place catalogue.', 'PLACE_INVALID_CATALOGUE', Error],
    unavailable: ['Offline place catalogue is unavailable.', 'PLACE_CATALOGUE_UNAVAILABLE', Error]
  };
  const [message, code, ErrorClass] = definitions[kind];
  const error = new ErrorClass(message);
  error.code = code;
  return error;
}

function ownValue(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw failure('catalogue');
  return descriptor.value;
}

function record(object, expectedKeys) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw failure('catalogue');
  const prototype = Object.getPrototypeOf(object);
  if (prototype !== Object.prototype && prototype !== null) throw failure('catalogue');
  const keys = Reflect.ownKeys(object);
  if (keys.length !== expectedKeys.length || !expectedKeys.every(key => Object.hasOwn(object, key))) {
    throw failure('catalogue');
  }
}

function plainArray(value, maxLength, exactLength) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maxLength || (exactLength !== undefined && value.length !== exactLength) ||
      Reflect.ownKeys(value).length !== value.length + 1) throw failure('catalogue');
}

function coordinatesAreValid(latitude, longitude) {
  return typeof latitude === 'number' && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    typeof longitude === 'number' && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

function labelText(value, allowEmpty) {
  // JS length caps work before counting Unicode code points. Preserve canonical
  // Unicode names, including joiners used by Persian and Indic orthographies.
  if (typeof value !== 'string' || value.length > 400 || UNSAFE_LABEL.test(value) ||
      [...value].length > 200) throw failure('catalogue');
  const text = value.trim();
  if ((!allowEmpty && !text) || PROTOTYPE_LABEL.test(text)) throw failure('catalogue');
  return text;
}

function validateSource(source) {
  record(source, ['name', 'license', 'urls', 'sha256']);
  if (ownValue(source, 'name') !== 'GeoNames' || ownValue(source, 'license') !== 'CC BY 4.0') {
    throw failure('catalogue');
  }
  const urls = ownValue(source, 'urls');
  plainArray(urls, 16);
  if (!urls.length) throw failure('catalogue');
  const safeUrls = [];
  for (let i = 0; i < urls.length; i += 1) {
    const value = ownValue(urls, String(i));
    if (typeof value !== 'string' || value.length > 2048 || /[\s\p{Cc}\p{Cs}]/u.test(value)) {
      throw failure('catalogue');
    }
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
      throw failure('catalogue');
    }
    safeUrls.push(value);
  }
  const hashes = ownValue(source, 'sha256');
  if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(hashes))) throw failure('catalogue');
  const keys = Reflect.ownKeys(hashes);
  if (!keys.length || keys.length > 32) throw failure('catalogue');
  const safeHashes = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(key) || PROTOTYPE_LABEL.test(key)) {
      throw failure('catalogue');
    }
    const value = ownValue(hashes, key);
    if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) throw failure('catalogue');
    safeHashes[key] = value;
  }
  return { name: 'GeoNames', license: 'CC BY 4.0', urls: safeUrls, sha256: safeHashes };
}

function spherePoint(latitude, longitude) {
  // Canonicalize exact poles and the antimeridian, not the cache coordinates.
  if (latitude === 90) return [0, 0, 1];
  if (latitude === -90) return [0, 0, -1];
  const lat = latitude * DEG_TO_RAD;
  const lon = longitude * DEG_TO_RAD;
  const cosLat = Math.cos(lat);
  if (Math.abs(longitude) === 180) return [-cosLat, 0, Math.sin(lat)];
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

function buildIndex(catalogue) {
  try {
    record(catalogue, ['version', 'source', 'places']);
    if (ownValue(catalogue, 'version') !== 1) throw failure('catalogue');
    const source = validateSource(ownValue(catalogue, 'source'));
    const rows = ownValue(catalogue, 'places');
    plainArray(rows, MAX_ROWS);
    const count = rows.length;
    const axes = [new Float64Array(count), new Float64Array(count), new Float64Array(count)];
    const ids = new Float64Array(count);
    const order = new Uint32Array(count);
    const localities = new Array(count);
    const regions = new Array(count);
    const countryCodes = new Array(count);
    const seen = new Set();
    let byteCount = Buffer.byteLength(JSON.stringify({ version: 1, source, places: [] }), 'utf8');
    for (let i = 0; i < count; i += 1) {
      const row = ownValue(rows, String(i));
      plainArray(row, 6, 6);
      const id = ownValue(row, '0');
      const latitude = ownValue(row, '1');
      const longitude = ownValue(row, '2');
      const localityValue = ownValue(row, '3');
      const locality = labelText(localityValue, false);
      const countryCode = ownValue(row, '4');
      const regionValue = ownValue(row, '5');
      const region = labelText(regionValue, true);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) ||
          !coordinatesAreValid(latitude, longitude) || typeof countryCode !== 'string' ||
          !/^[A-Z]{2}$/.test(countryCode)) throw failure('catalogue');
      // Also bound injected catalogues without serializing the entire input.
      byteCount += Buffer.byteLength(JSON.stringify([id, latitude, longitude, localityValue, countryCode, regionValue]), 'utf8') + 1;
      if (byteCount > MAX_CATALOGUE_BYTES) throw failure('catalogue');
      seen.add(id);
      ids[i] = id;
      order[i] = i;
      localities[i] = locality;
      regions[i] = region;
      countryCodes[i] = countryCode;
      const point = spherePoint(latitude, longitude);
      for (let axis = 0; axis < 3; axis += 1) axes[axis][i] = point[axis];
    }

    function swap(a, b) {
      const temporary = order[a];
      order[a] = order[b];
      order[b] = temporary;
    }
    function compare(a, b, axis) {
      return axes[axis][a] - axes[axis][b] || ids[a] - ids[b];
    }
    function selectMedian(left, right, target, axis) {
      // Introselect: quick partitioning normally; a bounded sort fallback avoids
      // quadratic work on adversarial input. All intervals are disjoint per level.
      let budget = 2 * Math.ceil(Math.log2(right - left + 1)) + 2;
      while (left < right) {
        if (budget-- <= 0) {
          order.subarray(left, right + 1).sort((a, b) => compare(a, b, axis));
          return;
        }
        const middle = (left + right) >>> 1;
        if (compare(order[left], order[middle], axis) > 0) swap(left, middle);
        if (compare(order[left], order[right], axis) > 0) swap(left, right);
        if (compare(order[middle], order[right], axis) > 0) swap(middle, right);
        const pivot = order[middle];
        swap(middle, right);
        let store = left;
        for (let i = left; i < right; i += 1) {
          if (compare(order[i], pivot, axis) < 0) swap(store++, i);
        }
        swap(store, right);
        if (store === target) return;
        if (store > target) right = store - 1;
        else left = store + 1;
      }
    }
    function build(left, right, depth) {
      if (left >= right) return;
      const middle = (left + right) >>> 1;
      selectMedian(left, right, middle, depth % 3);
      build(left, middle - 1, depth + 1);
      build(middle + 1, right, depth + 1);
    }
    build(0, count - 1, 0);
    // No mutable caller-owned row or catalogue objects are retained.
    return { count, axes, ids, order, localities, regions, countryCodes };
  } catch {
    throw failure('catalogue');
  }
}

function readDefaultCatalogue() {
  let descriptor;
  let compressed;
  try {
    const directory = fs.lstatSync(DATA_DIRECTORY);
    const before = fs.lstatSync(DATA_FILENAME);
    if (!directory.isDirectory() || directory.isSymbolicLink() || !before.isFile() || before.isSymbolicLink() ||
        !Number.isSafeInteger(before.size) || before.size < 1 || before.size > MAX_COMPRESSED_BYTES) {
      throw failure('catalogue');
    }
    descriptor = fs.openSync(DATA_FILENAME, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.size !== before.size || opened.mtimeMs !== before.mtimeMs || opened.ctimeMs !== before.ctimeMs) {
      throw failure('catalogue');
    }
    // Bounded allocation/read even if the file grows concurrently. One extra
    // byte detects growth; a second fstat rejects changes during the read.
    const buffer = Buffer.allocUnsafe(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(descriptor, buffer, length, buffer.length - length, length);
      if (!read) break;
      length += read;
    }
    const after = fs.fstatSync(descriptor);
    if (length !== before.size || after.size !== before.size || after.dev !== before.dev ||
        after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw failure('catalogue');
    }
    compressed = buffer.subarray(0, length);
  } catch (error) {
    throw failure(error && error.code === 'PLACE_INVALID_CATALOGUE' ? 'catalogue' : 'unavailable');
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* Never leak an OS error or path. */ }
    }
  }
  try {
    const bytes = zlib.gunzipSync(compressed, { maxOutputLength: MAX_CATALOGUE_BYTES });
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return JSON.parse(text);
  } catch {
    throw failure('catalogue');
  }
}

function getDefaultIndex() {
  if (!defaultIndex) defaultIndex = buildIndex(readDefaultCatalogue());
  return defaultIndex;
}

function spanishCountry(code) {
  if (countryCache.has(code)) return countryCache.get(code);
  let country = code;
  try {
    if (!countryNames) countryNames = new Intl.DisplayNames(['es'], { type: 'region', fallback: 'none' });
    country = countryNames.of(code) || code;
  } catch { /* Small-ICU or unavailable DisplayNames: use the code. */ }
  countryCache.set(code, country);
  return country;
}

function nearest(index, point) {
  let best = -1;
  let bestSquared = Infinity;
  let bestDistance = Infinity;
  function visit(left, right, depth) {
    if (left > right) return;
    const middle = (left + right) >>> 1;
    const candidate = index.order[middle];
    const dx = point[0] - index.axes[0][candidate];
    const dy = point[1] - index.axes[1][candidate];
    const dz = point[2] - index.axes[2][candidate];
    const squared = dx * dx + dy * dy + dz * dz;
    // Chord distance supplies the pruning bound, but stable angular distance
    // selects the winner: chord squares can round to the same value near an
    // antipode even when the actual distances differ.
    const distance = distanceKm(index, candidate, point);
    if (distance < bestDistance || (distance === bestDistance && (best < 0 || index.ids[candidate] < index.ids[best]))) {
      bestSquared = squared;
      bestDistance = distance;
      best = candidate;
    }
    const delta = point[depth % 3] - index.axes[depth % 3][candidate];
    const first = delta <= 0 ? [left, middle - 1] : [middle + 1, right];
    const second = delta <= 0 ? [middle + 1, right] : [left, middle - 1];
    visit(first[0], first[1], depth + 1);
    // A tiny conservative floating-point margin only broadens traversal; it
    // never changes nearest selection. Recursion is bounded by log2(MAX_ROWS).
    if (delta * delta <= bestSquared + 16 * Number.EPSILON) visit(second[0], second[1], depth + 1);
  }
  visit(0, index.count - 1, 0);
  return best;
}

function distanceKm(index, place, point) {
  const x = index.axes[0][place];
  const y = index.axes[1][place];
  const z = index.axes[2][place];
  const cross = Math.hypot(point[1] * z - point[2] * y, point[2] * x - point[0] * z, point[0] * y - point[1] * x);
  const dot = point[0] * x + point[1] * y + point[2] * z;
  // atan2 remains stable at zero and antipodal distances, unlike acos(dot).
  return EARTH_RADIUS_KM * Math.atan2(cross, dot);
}

function resultFor(index, place, distance) {
  const locality = index.localities[place];
  const region = index.regions[place];
  const countryCode = index.countryCodes[place];
  const country = spanishCountry(countryCode);
  const segments = [];
  const seen = new Set();
  for (const text of [locality, region, country]) {
    if (!text) continue;
    const key = text.normalize('NFC').toLocaleLowerCase('es');
    if (!seen.has(key)) {
      seen.add(key);
      segments.push(text);
    }
  }
  return Object.freeze({
    label: `Cerca de ${segments.join(', ')}`,
    locality,
    region,
    country,
    countryCode,
    approximate: true,
    distanceKm: Math.round(distance * 1000) / 1000,
    source: 'geonames-offline',
    attribution: 'GeoNames · CC BY 4.0',
    attributionUrl: 'https://www.geonames.org/'
  });
}

/**
 * createPlaceResolver({ catalogue, cacheSize = 256, maxDistanceKm = 100 } = {})
 * Catalogue rows: [geonameId, latitude, longitude, locality, countryCode, region].
 * An injected catalogue is validated and indexed immediately. Without one,
 * loading is lazy and the default index is shared in this module instance.
 * Results describe the NEAREST populated place, never boundary containment.
 * They are frozen and contain no street/address information.
 */
function createPlaceResolver(options = {}) {
  let catalogue;
  let cacheSize;
  let maxDistanceKm;
  try {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
        Reflect.ownKeys(options).some(key => !['catalogue', 'cacheSize', 'maxDistanceKm'].includes(key))) {
      throw failure('options');
    }
    for (const key of Reflect.ownKeys(options)) {
      if (!Object.hasOwn(Object.getOwnPropertyDescriptor(options, key), 'value')) throw failure('options');
    }
    catalogue = options.catalogue;
    cacheSize = options.cacheSize === undefined ? 256 : options.cacheSize;
    maxDistanceKm = options.maxDistanceKm === undefined ? 100 : options.maxDistanceKm;
    if (!Number.isInteger(cacheSize) || cacheSize < 0 || cacheSize > 256 ||
        typeof maxDistanceKm !== 'number' || !Number.isFinite(maxDistanceKm) || maxDistanceKm < 0) {
      throw failure('options');
    }
  } catch { throw failure('options'); }
  let index = catalogue === undefined ? undefined : buildIndex(catalogue);
  const cache = new Map();
  function resolve(latitude, longitude) {
    if (!coordinatesAreValid(latitude, longitude)) throw failure('coordinates');
    // Number#toString is injective for finite doubles except signed zero, which
    // represents the same coordinate. No rounded cells or implicit coercions.
    const key = `${latitude},${longitude}`;
    if (cache.has(key)) {
      const result = cache.get(key);
      cache.delete(key);
      cache.set(key, result);
      return result;
    }
    if (!index) index = getDefaultIndex();
    const point = spherePoint(latitude, longitude);
    const place = nearest(index, point);
    let result = null;
    if (place >= 0) {
      const distance = distanceKm(index, place, point);
      // Compare the unrounded spherical distance, then round presentation only.
      if (distance <= maxDistanceKm) result = resultFor(index, place, distance);
    }
    if (cacheSize > 0) {
      cache.set(key, result); // null misses are cached too.
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    }
    return result;
  }
  return Object.freeze({ resolve });
}

function resolvePlace(latitude, longitude) {
  if (!defaultResolver) defaultResolver = createPlaceResolver();
  return defaultResolver.resolve(latitude, longitude);
}

module.exports = { createPlaceResolver, resolvePlace, catalogueLoaded: () => Boolean(defaultIndex) };
