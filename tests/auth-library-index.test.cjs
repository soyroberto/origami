'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Readable, PassThrough} = require('node:stream');
const {createLibraryIndexSource, validatedLibraryIndex, BlobSourceError} = require('../beta/blob-source.cjs');
const INDEX = 'photos/onedrive/libraries.json';
function fixture(ids = ['spotify','san-miguel']) {
  let now = 0, record = Buffer.from(JSON.stringify({version: 1, libraries: ids})), reads = 0;
  const source = createLibraryIndexSource({now: () => now, containerClient: {getBlobClient(name) {
    assert.equal(name, INDEX); reads++;
    const bytes = record;
    return {getProperties: async () => {if (!bytes) throw Object.assign(new Error('private credential'), {statusCode:404,code:'BlobNotFound'}); return {contentLength:bytes.length,etag:'"index-etag"'};},
      download: async (offset,count,options) => {assert.equal(offset,0); assert.equal(options.conditions.ifMatch,'"index-etag"'); assert.equal(options.maxRetryRequests,0); return {readableStreamBody: Readable.from([bytes])};}};
  }}});
  return {source, reads:()=>reads, advance:()=>{now += 60000;}, set:value=>{record=value === null ? null : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));}};
}
const denied = error => error instanceof BlobSourceError && error.status >= 404 && !String(error).includes('credential');
test('index schema rejects duplicates, unsafe IDs, extra fields and incompatible limits', () => {
  for(const data of [null,[],{}, {version:1,libraries:['Spotify']},{version:1,libraries:['spotify','spotify']},{version:1,libraries:['a'.repeat(49)]},
    {version:1,libraries:['spotify\n']},{version:1,libraries:Array(21).fill('x')},{version:1,libraries:['../x']},
    {version:1,libraries:[],path:'private OneDrive folder'},{version:2,libraries:[]},{version:1,libraries:[null]}]) assert.throws(()=>validatedLibraryIndex(data),denied);
  assert.deepEqual(validatedLibraryIndex({version:1,libraries:[]}),{version:1,libraries:[]});
  assert.equal(validatedLibraryIndex({version:1,libraries:['a'.repeat(48)]}).libraries[0].length,48);
});
test('index reads only fixed $web filename, coalesces refreshes, caches 60s and protects returned IDs',async()=>{
  const f=fixture(); const [a,b]=await Promise.all([f.source.index(),f.source.index()]);
  assert.equal(f.reads(),1); assert.deepEqual(a,b); a.libraries.push('tampered');
  assert.deepEqual((await f.source.index()).libraries,['spotify','san-miguel']);
  f.set({version:1,libraries:['instagram']}); assert.equal((await f.source.index()).libraries[0],'spotify');
  f.advance(); assert.deepEqual((await f.source.index()).libraries,['instagram']); assert.equal(f.reads(),2);
});
test('missing, corrupt and oversized refresh discard previous list and recover including empty index',async()=>{
  for(const invalid of [null,'not-json',{version:1,libraries:['spotify','spotify']},' '.repeat(4097)]) {
    const f=fixture(); await f.source.index(); f.advance(); f.set(invalid);
    await assert.rejects(f.source.index(),denied); await assert.rejects(f.source.index(),denied);
    f.set({version:1,libraries:[]}); assert.deepEqual(await f.source.index(),{version:1,libraries:[]});
  }
});
test('index rejects aborted callers before I/O and cancels bounded shared stream on deadline',async(t)=>{
  const f=fixture(); const aborted=new AbortController(); aborted.abort();
  await assert.rejects(f.source.index(aborted.signal),denied); assert.equal(f.reads(),0);
  // Immediate abort during HEAD uses the shared deadline signal to ensure no download.
  const source=createLibraryIndexSource({containerClient:{getBlobClient(){return {
    getProperties: async()=>({contentLength:4097,etag:'"etag"'}), download:()=>{throw new Error('unexpected download');}
  };}}});
  await assert.rejects(source.index(),denied);
});
test('index exact byte limit is inclusive and short streaming body is rejected',async()=>{
  const f=fixture(); const valid=JSON.stringify({version:1,libraries:['spotify']});
  f.set(valid+' '.repeat(4096-Buffer.byteLength(valid))); assert.deepEqual((await f.source.index()).libraries,['spotify']);
  const source=createLibraryIndexSource({containerClient:{getBlobClient(){return {
    getProperties:async()=>({contentLength:100,etag:'"etag"'}),download:async()=>({readableStreamBody:Readable.from([Buffer.from(valid)])})
  };}}});
  await assert.rejects(source.index(),denied);
});
