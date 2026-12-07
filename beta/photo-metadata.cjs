'use strict';

const { TextDecoder } = require('node:util');
const METADATA_MAX_BYTES = 4096;
const PHOTO_PATH = /^photos\/onedrive\/[a-z0-9][a-z0-9_-]{0,47}\/[a-f0-9]{64}\.(?:jpg|jpeg|png|webp|gif|avif)$(?![\s\S])/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function invalid() { throw new Error('Invalid photo metadata'); }

// A bounded JSON parser, not a reviver: duplicate (including escaped) keys must
// be rejected BEFORE JSON.parse can silently replace them. Null-prototype
// intermediate objects and forbidden keys also prevent prototype surprises.
function strictJson(text) {
  let at = 0;
  function space() { while (/[\x20\t\r\n]/.test(text[at] || '') && at < text.length) at++; }
  function string() {
    const start = at++;
    while (at < text.length) {
      const code = text.charCodeAt(at++);
      if (code === 34) {
        const value = JSON.parse(text.slice(start, at));
        if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) invalid();
        return value;
      }
      if (code < 32) invalid();
      if (code === 92) {
        if (at >= text.length) invalid();
        const escaped = text[at++];
        if (escaped === 'u') {
          if (!/^[a-fA-F0-9]{4}$/.test(text.slice(at, at + 4))) invalid();
          at += 4;
        } else if (!'"\\/bfnrt'.includes(escaped)) invalid();
      }
    }
    invalid();
  }
  function value(depth) {
    if (depth > 8) invalid();
    space();
    const char = text[at];
    if (char === '"') return string();
    if (char === '{' || char === '[') {
      at++; space();
      const object = char === '{';
      const result = object ? Object.create(null) : [];
      const keys = new Set();
      const close = object ? '}' : ']';
      if (text[at] === close) { at++; return result; }
      for (;;) {
        space();
        let key;
        if (object) {
          if (text[at] !== '"') invalid();
          key = string();
          if (FORBIDDEN_KEYS.has(key) || keys.has(key)) invalid();
          keys.add(key); space();
          if (text[at++] !== ':') invalid();
        }
        const entry = value(depth + 1);
        if (object) result[key] = entry; else result.push(entry);
        space();
        const delimiter = text[at++];
        if (delimiter === close) return result;
        if (delimiter !== ',') invalid();
      }
    }
    for (const [literal, result] of [['null', null], ['true', true], ['false', false]]) {
      if (text.startsWith(literal, at)) { at += literal.length; return result; }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    if (!number) invalid();
    at += number[0].length;
    const result = Number(number[0]);
    if (!Number.isFinite(result)) invalid();
    return result;
  }
  const result = value(0);
  space();
  if (at !== text.length) invalid();
  return result;
}

function exact(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(object))) invalid();
  const own = Reflect.ownKeys(object);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) invalid();
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid();
  }
}

function validDateTime(text, precision) {
  if (typeof text !== 'string') return false;
  const forms = {
    date: /^(\d{4})-(\d{2})-(\d{2})$(?![\s\S])/,
    minute: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$(?![\s\S])/,
    second: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?$(?![\s\S])/
  };
  if (typeof precision !== 'string' || !Object.hasOwn(forms, precision)) return false;
  const match = forms[precision].exec(text);
  if (!match) return false;
  const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1).map(Number);
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}

function validatePhotoMetadata(record, expectedPhotoPath) {
  if (typeof expectedPhotoPath !== 'string' || !PHOTO_PATH.test(expectedPhotoPath)) invalid();
  exact(record, ['version', 'photoPath', 'capture', 'location', 'place', 'extractedAt']);
  if (record.version !== 1 || record.photoPath !== expectedPhotoPath || record.place !== null) invalid();
  let capture = null, location = null;
  if (record.capture !== null) {
    const data = record.capture;
    exact(data, ['value', 'precision', 'utcOffsetMinutes', 'source']);
    if (!validDateTime(data.value, data.precision) || !['exif', 'onedrive-photo'].includes(data.source)) invalid();
    // A declared offset is an integer strictly within 24 hours, as in Python's
    // datetime.timezone. Date-only values must never imply a timezone.
    if (data.utcOffsetMinutes !== null && (!Number.isInteger(data.utcOffsetMinutes) || Math.abs(data.utcOffsetMinutes) > 1439)) invalid();
    if (data.precision === 'date' && data.utcOffsetMinutes !== null) invalid();
    capture = Object.freeze({ value: data.value, precision: data.precision, utcOffsetMinutes: data.utcOffsetMinutes, source: data.source });
  }
  if (record.location !== null) {
    const data = record.location;
    exact(data, ['latitude', 'longitude', 'source']);
    if (!Number.isFinite(data.latitude) || Math.abs(data.latitude) > 90 || !Number.isFinite(data.longitude) ||
        Math.abs(data.longitude) > 180 || !['exif', 'onedrive-location'].includes(data.source)) invalid();
    location = Object.freeze({ latitude: data.latitude, longitude: data.longitude, source: data.source });
  }
  // Match the Python v1 validator: retain up to nine source fraction digits;
  // technical time must explicitly declare UTC (Z or +00:00, never -00:00).
  if (typeof record.extractedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$(?![\s\S])/.test(record.extractedAt) ||
      !validDateTime(record.extractedAt.slice(0, 19), 'second')) invalid();
  return Object.freeze({ version: 1, photoPath: expectedPhotoPath, capture, location, place: null, extractedAt: record.extractedAt });
}

function parsePhotoMetadata(bytes, expectedPhotoPath) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > METADATA_MAX_BYTES) invalid();
  // ignoreBOM:true retains a BOM, so the JSON grammar rejects it rather than
  // silently accepting a different wire representation. Invalid UTF-8 fails.
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return validatePhotoMetadata(strictJson(text), expectedPhotoPath);
}

module.exports = { METADATA_MAX_BYTES, parsePhotoMetadata, validatePhotoMetadata };
