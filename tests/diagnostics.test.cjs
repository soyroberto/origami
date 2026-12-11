'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const d = require('../beta/diagnostics.cjs');
const { createServer } = require('../beta/server.cjs');
const { createBlobSource } = require('../beta/blob-source.cjs');
const SECRET = 'PRIVATE_TOKEN_WITH_GPS_19.43_-99.13';
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const lines = [], diagnostics = d.createDiagnostics({write: line => lines.push(JSON.parse(line))});
  const req = new EventEmitter(); Object.assign(req, {url: '/api/photos/private-library/private-photo/metadata?access_token=' + SECRET, method: 'GET', headers: {cookie: SECRET, authorization: SECRET}});
  const res = new EventEmitter(); Object.assign(res, {headers: {}, statusCode: 200, headersSent: false, destroyed: false, writableFinished: false,
    setHeader(name, value) {this.headers[name] = value;}});
  return {lines, diagnostics, req, res};
}
for (const status of [500,503]) test('one sanitized line for completed HTTP ' + status + ' with server correlation', async () => {
  const f = fixture();
  await f.diagnostics.run(f.req,f.res,async () => {
    d.phase('metadata'); d.capacity(12); f.diagnostics.failed(new Error(SECRET),status===500?'request_failed':'metadata_unavailable');
    Object.assign(f.res,{statusCode:status,headersSent:true,writableFinished:true}); f.res.emit('finish'); f.res.emit('close'); f.res.emit('finish');
  });
  await tick(); assert.equal(f.lines.length,1);
  const line=f.lines[0]; assert.equal(line.event,'http_5xx'); assert.equal(line.status,status); assert.equal(line.phase,'metadata');
  assert.equal(line.activePhotoRequests,12); assert.equal(line.requestId,f.res.headers['X-Origami-Request-Id']);
  assert.match(line.requestId,/^[a-f0-9-]{36}$/); assert.match(line.releaseId,/^[a-f0-9]{20}$/);
  assert.doesNotMatch(JSON.stringify(line),/PRIVATE_TOKEN|private-library|private-photo|cookie|authorization|19\.43|-99\.13|stack/);
});
test('completed successful and 4xx responses do not create diagnostics noise', async () => {
  for(const status of [200,401,403,404]) {const f=fixture();await f.diagnostics.run(f.req,f.res,async()=>{Object.assign(f.res,{statusCode:status,headersSent:true,writableFinished:true});f.res.emit('finish');f.res.emit('close');});await tick();assert.equal(f.lines.length,0);}
});
test('a streaming abort after 200 is not recorded as a sent HTTP 503',async()=>{
  const f=fixture();await f.diagnostics.run(f.req,f.res,async()=>{d.phase('streaming');Object.assign(f.res,{headersSent:true,destroyed:true});f.diagnostics.failed(Object.assign(new Error(SECRET),{code:'ECONNRESET'}),'photo_unavailable');f.res.emit('close');});await tick();
  assert.equal(f.lines.length,1);assert.equal(f.lines[0].event,'stream_aborted');assert.equal(f.lines[0].status,200);assert.equal(f.lines[0].upstreamReason,'network');
});
test('abort before headers records no invented HTTP status',async()=>{
  const f=fixture();await f.diagnostics.run(f.req,f.res,async()=>{d.abort('client');f.res.destroyed=true;f.res.emit('close');});await tick();assert.equal(f.lines[0].event,'request_aborted');assert.equal(f.lines[0].status,null);
});
test('deadline and response code are retained without duplicate logging',async()=>{
  const f=fixture();await f.diagnostics.run(f.req,f.res,async()=>{d.phase('metadata');d.abort('deadline');d.responseCode('metadata_unavailable');Object.assign(f.res,{statusCode:503,headersSent:true,writableFinished:true});f.res.emit('finish');});assert.equal(f.lines[0].abortOrigin,'deadline');assert.equal(f.lines[0].errorCode,'metadata_unavailable');
});
test('concurrent requests cannot share correlation or phases',async()=>{
  const a=fixture(),b=fixture();let unblock;const gate=new Promise(r=>unblock=r);
  const first=a.diagnostics.run(a.req,a.res,async()=>{d.phase('blob');await gate;d.responseCode('photo_unavailable');Object.assign(a.res,{statusCode:503,headersSent:true,writableFinished:true});a.res.emit('finish');});
  await b.diagnostics.run(b.req,b.res,async()=>{d.phase('manifest');d.responseCode('metadata_capacity');Object.assign(b.res,{statusCode:503,headersSent:true,writableFinished:true});b.res.emit('finish');});unblock();await first;
  assert.equal(a.lines[0].phase,'blob');assert.equal(b.lines[0].phase,'manifest');assert.notEqual(a.lines[0].requestId,b.lines[0].requestId);
});
test('only a cold catalogue load and startup marker are emitted',()=>{
  const f=fixture();f.diagnostics.started();f.diagnostics.catalogue(false,1,true);f.diagnostics.catalogue(true,12,true);assert.deepEqual(f.lines.map(l=>l.event),['server_started','catalogue_load']);assert.equal(f.lines[1].loadMs,12);assert.equal(f.lines[0].instanceId,f.lines[1].instanceId);
});
test('logging sink errors cannot alter request handling',async()=>{
  const f=fixture(),broken=d.createDiagnostics({write:()=>{throw new Error(SECRET);}});await assert.doesNotReject(broken.run(f.req,f.res,async()=>{Object.assign(f.res,{statusCode:503,headersSent:true,writableFinished:true});f.res.emit('finish');}));
});
test('upstream categories never retain arbitrary codes or messages',()=>{
  for(const [error,expected] of [[{statusCode:403,code:SECRET},'authorization'],[{statusCode:404,code:'BlobNotFound'},'not_found'],[{name:'TimeoutError'},'timeout'],[{code:'ECONNRESET'},'network'],[{name:'AbortError'},'cancelled'],[{code:SECRET,message:SECRET,stack:SECRET},'unexpected']])assert.equal(d.upstreamReason(error),expected);
});
test('Blob adapter preserves only a safe upstream category',async()=>{
  for(const [code,statusCode,expected] of [['AuthorizationPermissionMismatch',403,'authorization'],['ETIMEDOUT',undefined,'timeout'],['ECONNRESET',undefined,'network']]){
    const source=createBlobSource({containerClient:{getBlobClient:()=>({getProperties:async()=>{throw Object.assign(new Error(SECRET),{code,statusCode});}})}});
    await assert.rejects(source.manifest(),error=>{assert.equal(error.upstreamReason,expected);assert.equal(error.cause,undefined);assert.doesNotMatch(JSON.stringify(error)+error.stack,/PRIVATE_TOKEN/);return true;});
  }
});
const ID='00000000-0000-4000-8000-000000000001', HOST='origami-diagnostic-unit.azurewebsites.net';
async function api(t,options={}) {
  const lines=[],state={broken:false},photo='photos/onedrive/spotify/'+'a'.repeat(64)+'.jpg';
  const token=[Buffer.from('{}').toString('base64url'),Buffer.from(JSON.stringify({sub:ID,exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),crypto.randomBytes(32).toString('base64url')].join('.');
  const runtime={mode:'app-service',port:0,hostname:HOST,origin:'https://'+HOST,accountName:'fixture',config:{supabaseUrl:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture_12345678901234567890'},authorizedIds:()=>[ID]};
  const server=createServer({runtime,port:0,diagnosticLog:l=>lines.push(JSON.parse(l)),libraryIndexSource:{index:async()=>{if(state.broken)throw Object.assign(new Error(SECRET),{statusCode:403});return {version:1,libraries:['spotify']};}},verifyToken:async()=>({data:{user:{id:ID}}}),photoSource:options.source||{manifest:async()=>({version:1,images:[photo]}),openMetadata:async()=>{throw Object.assign(new Error(SECRET),{name:'TimeoutError'});},openPhoto:async()=>({stream:Readable.from([Buffer.from('image')]),contentType:'image/jpeg',contentLength:5})}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  function request(url,input={}) {return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:url,method:input.method||'GET',headers:{Host:HOST,Connection:'close',...input.headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));});req.on('error',reject);req.end(input.body);});}
  const browser=(await request('/api/client-config')).headers['set-cookie'][0].split(';')[0];
  const login=await request('/api/session',{method:'POST',body:'{}',headers:{Origin:runtime.origin,'Content-Type':'application/json',Authorization:'Bearer '+token,Cookie:browser}});assert.equal(login.status,200);
  return {lines,state,photo,request,headers:{Cookie:login.headers['set-cookie'][0].split(';')[0]}};
}
test('real server correlates a sanitized metadata timeout without changing the response',async t=>{
  const f=await api(t);const response=await f.request('/api/photos/spotify/'+'a'.repeat(64)+'.jpg/metadata',{headers:f.headers});await tick();
  assert.equal(response.status,503);assert.deepEqual(JSON.parse(response.body),{error:'metadata_unavailable'});const errors=f.lines.filter(l=>l.event==='http_5xx');assert.equal(errors.length,1);assert.equal(errors[0].requestId,response.headers['x-origami-request-id']);assert.equal(errors[0].phase,'metadata');assert.equal(errors[0].upstreamReason,'timeout');assert.doesNotMatch(JSON.stringify(f.lines),/PRIVATE_TOKEN|00000000-0000-4000/);
});
test('real server captures library-index authorization failures and denies private modules',async t=>{
  const f=await api(t);for(const route of ['/beta/diagnostics.cjs','/diagnostics.cjs'])assert.equal((await f.request(route)).status,404);
  f.state.broken=true;const response=await f.request('/api/client-config');assert.equal(response.status,503);await tick();const line=f.lines.find(l=>l.event==='http_5xx');assert.equal(line.errorCode,'libraries_unavailable');assert.equal(line.phase,'library_index');assert.equal(line.upstreamReason,'authorization');
});

test('metadata capacity is logged at twelve and all slots are released',async t=>{
  let ready,release,completed=false;const started=new Promise(r=>ready=r),gate=new Promise(r=>release=r);let active=0;
  const photo='photos/onedrive/spotify/'+'a'.repeat(64)+'.jpg';
  const f=await api(t,{source:{manifest:async()=>({version:1,images:[photo]}),openMetadata:async()=>{if(!completed){if(++active===12)ready();await gate;}return null;}}});
  const route='/api/photos/spotify/'+'a'.repeat(64)+'.jpg/metadata';
  const pending=Array.from({length:12},()=>f.request(route,{headers:f.headers}));await started;
  const denied=await f.request(route,{headers:f.headers});assert.equal(denied.status,503);const line=f.lines.find(l=>l.event==='http_5xx');assert.equal(line.errorCode,'metadata_capacity');assert.equal(line.activePhotoRequests,12);
  completed=true;release();assert.ok((await Promise.all(pending)).every(r=>r.status===200));assert.equal((await f.request(route,{headers:f.headers})).status,200);
});
test('real five-second deadline releases capacity even if upstream ignores abort',async t=>{
  const photo='photos/onedrive/spotify/'+'a'.repeat(64)+'.jpg';
  const f=await api(t,{source:{manifest:async()=>({version:1,images:[photo]}),openMetadata:async()=>new Promise(()=>{}),openPhoto:async()=>({stream:Readable.from([Buffer.from('image')]),contentType:'image/jpeg',contentLength:5})}});
  const response=await f.request('/api/photos/spotify/'+'a'.repeat(64)+'.jpg/metadata',{headers:f.headers});assert.equal(response.status,503);const line=f.lines.find(l=>l.event==='http_5xx');assert.equal(line.abortOrigin,'deadline');assert.equal(line.upstreamReason,'timeout');assert.ok(line.elapsedMs>=4900);assert.equal((await f.request('/'+photo,{headers:f.headers})).status,200);
});
test('real stream failure after first bytes has status 200 and no http_5xx event',async t=>{
  const f=await api(t,{source:{manifest:async()=>({version:1,images:[]}),openPhoto:async()=>({stream:Readable.from((async function*(){yield Buffer.from('im');await tick();throw Object.assign(new Error(SECRET),{code:'ECONNRESET'});})()),contentType:'image/jpeg',contentLength:5})}});
  await assert.rejects(f.request('/'+f.photo,{headers:f.headers}));await tick();const line=f.lines.find(l=>l.event==='stream_aborted');assert.ok(line);assert.equal(line.status,200);assert.equal(f.lines.filter(l=>l.event==='http_5xx').length,0);assert.doesNotMatch(JSON.stringify(f.lines),/PRIVATE_TOKEN/);
});

test('sent 503 headers remain a 5xx even if the response body aborts',async()=>{
  const f=fixture();await f.diagnostics.run(f.req,f.res,async()=>{d.responseCode('metadata_unavailable');Object.assign(f.res,{statusCode:503,headersSent:true,destroyed:true});f.res.emit('close');});await tick();assert.equal(f.lines.length,1);assert.equal(f.lines[0].event,'http_5xx');assert.equal(f.lines[0].status,503);
});
test('disabled diagnostics emit no startup or failure records',async()=>{
  const f=fixture(),disabled=d.createDiagnostics({enabled:false,write:l=>f.lines.push(l)});disabled.started();await disabled.run(f.req,f.res,async()=>{Object.assign(f.res,{statusCode:503,headersSent:true,writableFinished:true});f.res.emit('finish');});assert.equal(f.lines.length,0);
});
