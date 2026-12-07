'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/photo-metadata-v1.json');
const schema = require('../docs/photo-metadata.schema.json');
const { parsePhotoMetadata } = require('../beta/photo-metadata.cjs');

for (const entry of fixture.cases) {
  test('shared metadata v1 contract: ' + entry.name, () => {
    const value = structuredClone(fixture.base);
    for (const [key, replacement] of Object.entries(entry.patch)) {
      const parts = key.split('.');
      let object = value;
      while (parts.length > 1) object = object[parts.shift()];
      object[parts[0]] = replacement;
    }
    const raw = Buffer.from(JSON.stringify(value));
    if (entry.valid) {
      assert.deepEqual(parsePhotoMetadata(raw, fixture.base.photoPath), value);
    } else {
      assert.throws(() => parsePhotoMetadata(raw, fixture.base.photoPath));
    }
  });
}

test('formal schema is exact v1 with runtime calendar/size/association checks', () => {
  assert.equal(schema.properties.version.const, 1);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, Object.keys(fixture.base));
  assert.equal(schema.properties.place.type, 'null');
});
