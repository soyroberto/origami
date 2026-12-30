'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createFlow} = require('../beta/auth-client.js');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '..');

function fixture(overrides = {}) {
  const events = [], calls = [], oauth = [], timers = new Map(), delays = new Map();
  let session = {access_token: 'test-token-not-production'}, sequence = 0;
  const client = {auth: {
    getSession: async () => ({data: {session}, error: null}),
    signInWithOAuth: async value => { oauth.push(value); return {error: null}; },
    signOut: async () => { session = null; return {error: null}; }
  }};
  const flow = createFlow({client, callbackUrl: 'http://localhost:8683/auth/callback',
    request: async (url, init) => { calls.push({url, init}); return url === '/api/logout' ? {ok: true} : {
      authenticated: true, authorized: false, user: {id: 'owner-uuid', email: 'owner@example.test'}
    }; },
    onState: value => events.push(value), schedule: (fn, ms) => {timers.set(++sequence, fn); delays.set(sequence, ms); return sequence;},
    cancel: id => {timers.delete(id); delays.delete(id);}, ...overrides});
  return {flow, client, events, calls, oauth, timers, delays, setSession: value => {session = value;}};
}

test('verified but unapproved server session stays pending', async () => {
  const f = fixture(); await f.flow.sync();
  assert.equal(f.events.at(-1).phase, 'pending');
  assert.equal(f.calls[0].url, '/api/session');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer test-token-not-production');
  assert.equal(f.calls[0].init.body, '{}');
  assert.equal(f.timers.size, 1); f.flow.stop(); assert.equal(f.timers.size, 0);
});
test('only explicit server authorization opens gallery', async () => {
  const f = fixture({request: async () => ({authenticated: true, authorized: true, user: {id: 'owner-uuid'}})});
  await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'authorized'); f.flow.stop();
});
test('truthy authorization strings cannot open gallery', async () => {
  const f = fixture({request: async () => ({authenticated: true, authorized: 'true', user: {id: 'owner-uuid'}})});
  await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'pending'); f.flow.stop();
});
test('missing session clears server cookie and never starts gallery', async () => {
  const f = fixture(); f.setSession(null); await f.flow.sync();
  assert.equal(f.events.at(-1).phase, 'signed-out');
  assert.deepEqual(f.calls.map(call => call.url), ['/api/logout']); assert.equal(f.timers.size, 0);
});
test('server errors lock access even with a local SDK token', async () => {
  const f = fixture({request: async () => {throw new Error('401');}});
  await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.timers.size, 1);
  assert.equal([...f.delays.values()][0], 2000); f.flow.stop();
});
test('malformed authenticated server response fails closed', async () => {
  const f = fixture({request: async () => ({authorized: true, user: {id: 'owner-uuid'}})});
  await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'error');
});
test('Google and Microsoft use fixed PKCE return route; Microsoft asks for email only', async () => {
  const f = fixture(); await f.flow.signIn('google'); await f.flow.signIn('azure');
  assert.equal(f.oauth[0].provider, 'google'); assert.equal(f.oauth[1].provider, 'azure');
  assert.equal(f.oauth[1].options.scopes, 'email');
  for (const item of f.oauth) assert.equal(item.options.redirectTo, 'http://localhost:8683/auth/callback');
  assert.equal(f.oauth[1].options.queryParams.prompt, 'select_account');
  await assert.rejects(f.flow.signIn('unknown')); f.flow.stop();
});
test('provider configuration errors remain logged out', async () => {
  const f = fixture(); f.client.auth.signInWithOAuth = async () => ({error: new Error('provider disabled')});
  await f.flow.signIn('azure'); assert.equal(f.events.at(-1).phase, 'error');
});
test('sign out hides gallery immediately and clears both sessions', async () => {
  const f = fixture(); await f.flow.sync(); await f.flow.signOut();
  assert.equal(f.events.at(-2).phase, 'signing-out'); assert.equal(f.events.at(-1).phase, 'signed-out');
  assert.equal(f.calls.at(-1).url, '/api/logout'); assert.equal(f.timers.size, 0);
});
test('failed server sign out is not claimed as successful', async () => {
  const f = fixture({request: async () => {throw new Error('offline');}});
  await f.flow.signOut(); assert.equal(f.events.at(-1).phase, 'error');
});
test('late verification cannot reopen gallery after sign out', async () => {
  let resolve;
  const f = fixture({request: async url => url === '/api/logout' ? {ok: true} : new Promise(done => {resolve = done;})});
  const pending = f.flow.sync(); await new Promise(done => setImmediate(done));
  await f.flow.signOut(); resolve({authenticated: true, authorized: true, user: {id: 'owner-uuid'}});
  await pending; assert.equal(f.events.at(-1).phase, 'signed-out'); assert.equal(f.timers.size, 0);
});
test('stopping flow prevents stale results and refresh timers', async () => {
  let resolve; const f = fixture({request: () => new Promise(done => {resolve = done;})});
  const pending = f.flow.sync(); await new Promise(done => setImmediate(done));
  f.flow.stop(); resolve({authenticated: true, authorized: true, user: {id: 'owner-uuid'}});
  await pending; assert.equal(f.events.length, 0); assert.equal(f.timers.size, 0);
});
test('beta entry is isolated and has no public-photo fallback or inline gallery boot', () => {
  const html = fs.readFileSync(path.join(root, 'beta/index.html'), 'utf8');
  const dom = new JSDOM(html);
  assert.equal(dom.window.document.getElementById('private-gallery').hidden, true);
  assert.equal(dom.window.document.querySelectorAll('script:not([src])').length, 0);
  assert.equal(/f\d+\.jpe?g|saauxfotos/.test(html), false);
  dom.window.close();
});


test('DOM boot gates gallery mounting and destroys every component on revocation or logout', async (t) => {
  const {boot} = require('../beta/auth-client.js');
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'beta/index.html'), 'utf8'), {
    url: 'http://localhost:8683/auth/callback?code=test-only', runScripts: 'outside-only'
  });
  const win = dom.window;
  win.eval(fs.readFileSync(path.join(root, 'jquery-1.8.3.js'), 'utf8'));
  win.OrigamiAuthBeta = {};
  let session = null, authorized = false, fail = false;
  const counters = {attach: 0, mount: 0, sourceStop: 0, playbackDestroy: 0, layoutDestroy: 0, viewerAttach: 0, viewerDestroy: 0};
  win.OrigamiPhotoViewer = {attach(options) {
    assert.equal(options.window, win); assert.equal(options.gallery.id, 'private-gallery');
    counters.viewerAttach++;
    return {destroy() {counters.viewerDestroy++;}};
  }};
  win.supabase = {createClient: (_url, _key, options) => {
    assert.equal(options.auth.flowType, 'pkce');
    return {auth: {
      getSession: async () => ({data: {session}, error: null}),
      onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
      signInWithOAuth: async () => ({error: null}),
      signOut: async () => {session = null; return {error: null};}
    }};
  }};
  win.fetch = async (url, init) => {
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    if (url === '/api/client-config') return {ok: true, json: async () => ({configured: true, supabaseUrl: 'https://example.supabase.co', publishableKey: 'test-public-key'})};
    if (url === '/api/logout') return {ok: true, json: async () => ({authenticated: false})};
    assert.equal(url, '/api/session');
    return {ok: !fail, status: fail ? 401 : 200, json: async () => ({authenticated: true, authorized, user: {id: 'test-only-uuid', email: 'owner@example.test'}})};
  };
  // Lifecycle spies cover boot's delegation; the real visual modules are unchanged.
  win.ShiftingTilesPlayer = {attach: gallery => {
    counters.attach++;
    gallery.data('shiftingtiles-layout', {destroy() {counters.layoutDestroy++;}});
  }};
  win.ShiftingTilesPhotos = {mount: (gallery, images, options) => {
    counters.mount++; assert.deepEqual(images, []); assert.equal(options.libraryId, 'spotify');
    gallery.append('<div class="test-tile"></div>');
    gallery.data('shiftingtiles-source', {stop() {counters.sourceStop++;}});
    gallery.data('shiftingtiles-playback', {destroy() {counters.playbackDestroy++;}});
  }};
  t.after(() => {win.OrigamiAuthBeta.flow?.stop(); win.close();});
  const gallery = win.document.getElementById('private-gallery');
  await boot(win);
  const flow = win.OrigamiAuthBeta.flow;
  assert.equal(gallery.hidden, true); assert.equal(counters.mount, 0);
  assert.equal(win.document.getElementById('sign-in-google').disabled, false);
  assert.equal(win.location.pathname, '/'); assert.equal(win.location.search, '');
  session = {access_token: 'unit-test-session'};
  await flow.sync(); assert.equal(gallery.hidden, true); assert.equal(counters.mount, 0);
  fail = true;
  await flow.sync(); assert.equal(gallery.hidden, true); assert.equal(counters.mount, 0);
  fail = false; authorized = true;
  await flow.sync(); await flow.sync();
  assert.equal(gallery.hidden, false); assert.equal(counters.mount, 1); assert.equal(counters.attach, 1);
  assert.equal(counters.viewerAttach, 1);
  authorized = false;
  await flow.sync(); assert.equal(gallery.hidden, true); assert.equal(gallery.children.length, 0);
  assert.equal(counters.sourceStop, 1); assert.equal(counters.playbackDestroy, 1); assert.equal(counters.layoutDestroy, 1);
  assert.equal(counters.viewerDestroy, 1);
  authorized = true;
  await flow.sync(); await flow.signOut();
  assert.equal(gallery.hidden, true); assert.equal(gallery.children.length, 0);
  assert.equal(counters.mount, 2); assert.equal(counters.sourceStop, 2);
  assert.equal(counters.playbackDestroy, 2); assert.equal(counters.layoutDestroy, 2);
  assert.equal(counters.viewerAttach, 2); assert.equal(counters.viewerDestroy, 2);
});


test('cloud DOM uses exact HTTPS OAuth callback and identifies the complete catalogue', async (t) => {
  const {boot} = require('../beta/auth-client.js');
  const origin = 'https://origami-unit.australiasoutheast-01.azurewebsites.net';
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'beta/index.html'), 'utf8'), {url: origin + '/', runScripts: 'outside-only'});
  const win = dom.window; win.OrigamiAuthBeta = {}; const oauth = [];
  win.supabase = {createClient: () => ({auth: {
    getSession: async () => ({data: {session: null}, error: null}),
    onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
    signInWithOAuth: async value => {oauth.push(value); return {error: null};},
    signOut: async () => ({error: null})
  }})};
  win.fetch = async url => ({ok: true, json: async () => url === '/api/client-config' ? {
    configured: true, mode: 'app-service', library: 'spotify', libraries: ['spotify'], supabaseUrl: 'https://test-project.supabase.co', publishableKey: 'unit-public-key'
  } : {authenticated: false}});
  t.after(() => {win.OrigamiAuthBeta.flow?.stop(); win.close();});
  await boot(win);
  assert.match(win.document.getElementById('access-note').textContent, /Catálogo privado/);
  assert.equal(win.document.getElementById('private-gallery').hidden, true);
  await win.OrigamiAuthBeta.flow.signIn('google');
  assert.equal(oauth[0].options.redirectTo, origin + '/auth/callback');
});

test('unconfigured cloud client remains locked without exposing local config instructions', async (t) => {
  const {boot} = require('../beta/auth-client.js');
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'beta/index.html'), 'utf8'), {url: 'https://origami-unit.azurewebsites.net'});
  const win = dom.window;
  win.fetch = async () => ({ok: false, status: 503});
  t.after(() => win.close());
  await boot(win);
  assert.equal(win.document.getElementById('private-gallery').hidden, true);
  const text = win.document.getElementById('auth-status').textContent;
  assert.match(text, /No se cargarán fotos/); assert.ok(!text.includes('config.local.json'));
});

test('library selection respects explicit URLs, rejects ambiguity and never silently falls back', () => {
  const {selectedLibrary, libraryUrl} = require('../beta/auth-client.js');
  const ids = ['spotify', 'instagram', 'bing', 'mx2026'];
  assert.equal(selectedLibrary('', ids, 'spotify'), 'spotify');
  for (const id of ids) assert.equal(selectedLibrary('?library=' + id, ids, 'spotify'), id);
  for (const search of ['?library=', '?library=unknown', '?library=Spotify', '?library=../spotify', '?library=spotify%0A', '?library=spotify&library=instagram']) {
    assert.throws(() => selectedLibrary(search, ids, 'spotify'));
  }
  assert.equal(libraryUrl('spotify', 'spotify'), '/');
  assert.equal(libraryUrl('instagram', 'spotify'), '/?library=instagram');
});

function libraryDom(t, route, options = {}) {
  const origin = 'https://origami-unit.australiasoutheast-01.azurewebsites.net';
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'beta/index.html'), 'utf8'), {url: origin + route, runScripts: 'outside-only'});
  const win = dom.window, mounts = [], oauth = [];
  win.OrigamiAuthBeta = {};
  win.eval(fs.readFileSync(path.join(root, 'jquery-1.8.3.js'), 'utf8'));
  if (options.remembered !== undefined) win.sessionStorage.setItem('origami-beta-oauth-library', options.remembered);
  if (options.style !== undefined) win.localStorage.setItem('origami-gallery-style', options.style);
  if (options.motion !== undefined) win.localStorage.setItem('origami-gallery-motion', options.motion);
  let session = options.signedOut ? null : {access_token: 'library-unit-test-not-production'};
  win.supabase = {createClient: () => ({auth: {
    getSession: async () => ({data: {session}, error: null}),
    onAuthStateChange: () => ({data: {subscription: {unsubscribe() {}}}}),
    signInWithOAuth: async value => {oauth.push(value); return {error: null};},
    signOut: async () => {session = null; return {error: null};}
  }})};
  win.fetch = async (url, init) => {
    assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store');
    return {ok: true, json: async () => url === '/api/client-config' ? {
      configured: true, mode: 'app-service', catalog: 'full', library: options.libraryIds ? options.libraryIds[0] || null : 'spotify',
      libraries: options.libraryIds || ['spotify', 'instagram', 'bing', 'mx2026'], supabaseUrl: 'https://test-project.supabase.co', publishableKey: 'unit-public-key'
    } : url === '/api/logout' ? {authenticated: false} : {
      ...(options.currentIndex ? options.currentIndex() : {}),
      authenticated: true, authorized: options.authorized !== false, user: {id: 'unit-owner', email: 'owner@example.test'}
    }};
  };
  win.ShiftingTilesPlayer = {attach() {}};
  win.ShiftingTilesPhotos = {mount(gallery, fallback, config) {
    assert.equal(win.location.pathname, '/');
    assert.deepEqual(fallback, []);
    assert.equal(config.aspectSelection, true); assert.equal(config.refreshMs, 60000);
    mounts.push(config.libraryId);
    gallery.data('shiftingtiles-source', {stop() {}});
    gallery.data('shiftingtiles-playback', {destroy() {}});
  }};
  t.after(() => {win.OrigamiAuthBeta.flow?.stop(); win.close();});
  return {win, mounts, oauth, origin};
}

test('cloud selection and reload mount only the requested library with four discrete options', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const id of ['spotify', 'instagram', 'bing', 'mx2026']) {
    const f = libraryDom(t, '/?library=' + id);
    await boot(f.win);
    assert.deepEqual(f.mounts, [id]);
    const select = f.win.document.getElementById('gallery-library');
    assert.equal(select.value, id); assert.equal(select.disabled, false);
    assert.deepEqual(Array.from(select.options, option => option.value), ['spotify', 'instagram', 'bing', 'mx2026']);
    await f.win.OrigamiAuthBeta.flow.sync();
    assert.deepEqual(f.mounts, [id]);
    await f.win.OrigamiAuthBeta.flow.signOut();
    assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
  }
});

test('Google stores only the chosen library ID and keeps the exact OAuth redirect', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = libraryDom(t, '/?library=instagram', {signedOut: true});
  await boot(f.win); await f.win.OrigamiAuthBeta.flow.signIn('google');
  assert.equal(f.win.sessionStorage.getItem('origami-beta-oauth-library'), 'instagram');
  assert.equal(f.win.sessionStorage.length, 1);
  assert.equal(f.oauth[0].options.redirectTo, f.origin + '/auth/callback');
  assert.deepEqual(f.mounts, []);
});

test('OAuth return restores the chosen library before the first relative manifest mount and cleans its code', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = libraryDom(t, '/auth/callback?code=unit-only', {remembered: 'mx2026'});
  await boot(f.win);
  assert.deepEqual(f.mounts, ['mx2026']);
  assert.equal(f.win.location.pathname, '/'); assert.equal(f.win.location.search, '?library=mx2026');
  assert.equal(f.win.sessionStorage.getItem('origami-beta-oauth-library'), null);
});

test('unavailable or ambiguous library URLs cannot mount photos even with an authorized SDK session', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const route of ['/?library=unknown', '/?library=spotify&library=bing', '/auth/callback?code=unit-only']) {
    const f = libraryDom(t, route, route.startsWith('/auth/') ? {remembered: 'unconfigured'} : {});
    await boot(f.win);
    assert.deepEqual(f.mounts, []); assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
    assert.match(f.win.document.getElementById('auth-status').textContent, /No se cargarán fotos/);
  }
});


test('session refresh updates selector without remounting and removal hides the selected gallery',async t=>{
  const {boot}=require('../beta/auth-client.js');
  let ids=['spotify','instagram','bing','mx2026'];
  const f=libraryDom(t,'/?library=instagram',{currentIndex:()=>({libraries:ids.slice(),library:ids[0]||null})});
  await boot(f.win); assert.deepEqual(f.mounts,['instagram']);
  ids.push('san-miguel'); await f.win.OrigamiAuthBeta.flow.sync();
  const select=f.win.document.getElementById('gallery-library');
  assert.deepEqual(Array.from(select.options,option=>option.value),ids); assert.equal(select.value,'instagram');
  assert.deepEqual(f.mounts,['instagram']);
  ids=['spotify','san-miguel']; await f.win.OrigamiAuthBeta.flow.sync();
  assert.equal(f.win.document.getElementById('private-gallery').hidden,true);
  assert.equal(select.selectedIndex,-1); assert.equal(select.disabled,false);
  assert.match(f.win.document.getElementById('auth-status').textContent,/ya no está habilitada/);
});

test('empty index allows identity checking but cannot mount local or default cloud photos',async t=>{
  const {boot}=require('../beta/auth-client.js'); const f=libraryDom(t,'/',{libraryIds:[],currentIndex:()=>({libraries:[],library:null})});
  await boot(f.win); assert.deepEqual(f.mounts,[]);
  assert.equal(f.win.document.getElementById('private-gallery').hidden,true);
  assert.equal(f.win.document.getElementById('gallery-library').disabled,true);
  assert.match(f.win.document.getElementById('auth-status').textContent,/No hay bibliotecas habilitadas/);
});


test('gallery style is an enum; absent, malformed or unavailable storage keeps Mosaic', () => {
  const {galleryStyle, rememberedStyle} = require('../beta/auth-client.js');
  for (const value of [null, '', 'Origami', 'javascript:alert(1)', '__proto__', 'mosaic']) assert.equal(galleryStyle(value), 'mosaic');
  assert.equal(galleryStyle('origami'), 'origami');
  assert.equal(rememberedStyle({get localStorage() { throw Error('blocked'); }}), 'mosaic');
  assert.equal(rememberedStyle({localStorage: {getItem: () => 'origami'}}), 'origami');
  for (const value of ['mobile', 'wall', 'vintage', 'tiles']) {
    assert.equal(galleryStyle(value), value);
    assert.equal(rememberedStyle({localStorage: {getItem: () => value}}), value);
  }
});

test('authorized style switching mounts only one engine, persists choice and cleans the old one', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = libraryDom(t, '/?library=instagram');
  const counts = {mosaic: 0, origami: 0, stop: 0, destroy: 0, layout: 0, viewer: 0, close: 0};
  let lastConfig;
  f.win.ShiftingTilesPlayer.attach = gallery => {
    counts.mosaic++;
    gallery.addClass('shiftingtiles gallery-modular gallery-balanced leave left');
    gallery.data('shiftingtiles-layout', {destroy() {counts.layout++;}});
  };
  f.win.OrigamiGallery = {attach({gallery}) {
    counts.origami++; gallery.addClass('origami-gallery');
    const engine = {destroy() {counts.destroy++;}};
    gallery.data('shiftingtiles-playback', engine); return engine;
  }};
  f.win.ShiftingTilesPhotos.mount = (gallery, _fallback, config) => {
    lastConfig = config;
    gallery.data('shiftingtiles-source', {stop() {counts.stop++;}});
    if (config.createPlayback) config.createPlayback(gallery, ['unit.jpg']);
    else gallery.data('shiftingtiles-playback', {destroy() {counts.destroy++;}});
  };
  f.win.OrigamiPhotoViewer = {attach() {counts.viewer++; return {destroy() {counts.close++;}};}};
  await boot(f.win);
  const select = f.win.document.getElementById('gallery-style'), gallery = f.win.document.getElementById('private-gallery');
  assert.equal(select.disabled, false); assert.equal(select.value, 'mosaic');
  assert.deepEqual([counts.mosaic, counts.origami], [1, 0]);
  for (const value of ['origami', 'mosaic', 'origami']) {
    select.value = value; select.dispatchEvent(new f.win.Event('change', {bubbles: true}));
    assert.equal(gallery.dataset.galleryStyle, value);
    assert.equal(f.win.localStorage.getItem('origami-gallery-style'), value);
    assert.equal(lastConfig.libraryId, 'instagram');
    assert.equal(typeof lastConfig.createPlayback, value === 'origami' ? 'function' : 'undefined');
    if (value === 'origami') assert.equal(gallery.classList.contains('gallery-modular'), false);
    else assert.equal(gallery.classList.contains('origami-gallery'), false);
  }
  assert.deepEqual([counts.mosaic, counts.origami], [2, 2]);
  assert.deepEqual([counts.stop, counts.destroy, counts.layout, counts.close], [3, 3, 2, 3]);
  await f.win.OrigamiAuthBeta.flow.sync();
  assert.equal(counts.viewer, 4, 'session refresh does not remount');
  await f.win.OrigamiAuthBeta.flow.signOut();
  assert.equal(gallery.hidden, true); assert.equal(select.disabled, true);
  assert.equal(counts.stop, 4); assert.equal(counts.destroy, 4); assert.equal(counts.close, 4);
});

test('remembered Origami survives OAuth return without modifying callback or enabling access', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = libraryDom(t, '/auth/callback?code=unit-only', {style: 'origami', remembered: 'mx2026', signedOut: true});
  f.win.OrigamiGallery = {attach() {throw Error('must not mount before authorization');}};
  await boot(f.win);
  assert.equal(f.win.document.getElementById('gallery-style').value, 'origami');
  assert.equal(f.win.document.getElementById('gallery-style').disabled, true);
  assert.deepEqual(f.mounts, []);
  await f.win.OrigamiAuthBeta.flow.signIn('google');
  assert.equal(f.oauth[0].options.redirectTo, f.origin + '/auth/callback');
  assert.equal(f.win.localStorage.getItem('origami-gallery-style'), 'origami');
});

for (const effect of ['kenburns', 'panels', 'floating', 'classic', 'cube', 'scrapbook', 'mobile', 'wall', 'vintage', 'tiles']) {
  test(`optional style ${effect} persists, mounts only after authorization and cleans up`, async t => {
    const {boot, galleryStyle} = require('../beta/auth-client.js');
    assert.equal(galleryStyle(effect), effect);
    const f = libraryDom(t, '/?library=instagram', {style: effect});
    let attached = 0, destroyed = 0, stopped = 0, viewers = 0, closed = 0;
    f.win.OrigamiEffects = {attach({window, gallery, images, effect: selected}) {
      assert.equal(window, f.win); assert.equal(selected, effect); assert.deepEqual(images, ['unit.jpg']); attached++;
      gallery.addClass('photo-effects photo-effects--' + effect);
      const api = {destroy() {destroyed++; gallery.removeClass('photo-effects photo-effects--' + effect);}};
      gallery.data('shiftingtiles-playback', api); return api;
    }};
    f.win.ShiftingTilesPhotos.mount = (gallery, _fallback, config) => {
      assert.equal(config.libraryId, 'instagram');
      gallery.data('shiftingtiles-source', {stop() {stopped++;}});
      if (config.createPlayback) config.createPlayback(gallery, ['unit.jpg']);
      else gallery.data('shiftingtiles-playback', {destroy() {}});
    };
    f.win.OrigamiPhotoViewer = {attach() {viewers++; return {destroy() {closed++;}};}};
    await boot(f.win);
    const select = f.win.document.getElementById('gallery-style');
    assert.equal(select.options.length, 12); assert.equal(select.value, effect); assert.equal(attached, 1);
    await f.win.OrigamiAuthBeta.flow.sync(); assert.equal(attached, 1);
    select.value = 'mosaic'; select.dispatchEvent(new f.win.Event('change', {bubbles: true}));
    assert.equal(destroyed, 1); assert.equal(stopped, 1); assert.equal(closed, 1);
    assert.equal(f.win.document.getElementById('private-gallery').classList.contains('photo-effects'), false);
    select.value = effect; select.dispatchEvent(new f.win.Event('change', {bubbles: true}));
    assert.equal(attached, 2); assert.equal(f.win.localStorage.getItem('origami-gallery-style'), effect);
    assert.equal(viewers, 3);
    await f.win.OrigamiAuthBeta.flow.signOut(); assert.equal(destroyed, 2); assert.equal(select.disabled, true);
  });
}

test('new effect preference never enables a signed-out gallery or modifies OAuth callback', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = libraryDom(t, '/auth/callback?code=unit-only', {style:'cube', remembered:'mx2026', signedOut:true});
  f.win.OrigamiEffects = {attach() {throw Error('must remain locked');}};
  await boot(f.win); assert.deepEqual(f.mounts, []);
  assert.equal(f.win.document.getElementById('gallery-style').disabled, true);
  await f.win.OrigamiAuthBeta.flow.signIn('google');
  assert.equal(f.oauth[0].options.redirectTo, f.origin + '/auth/callback');
});

const motionStyles = ['tiles', 'vintage', 'panels', 'classic', 'mobile', 'wall', 'origami'];
const nonMotionStyles = ['mosaic', 'kenburns', 'floating', 'cube', 'scrapbook'];

// Reuse libraryDom's real beta HTML and auth setup, with lifecycle spies only.
function motionDom(t, route = '/?library=instagram', options = {}) {
  const f = libraryDom(t, route, options);
  const lifecycle = {mount: 0, attach: 0, stop: 0, destroy: 0, layout: 0, layoutDestroy: 0, viewer: 0, viewerDestroy: 0};
  const attachConfigs = [], players = [], requests = [], authCalls = [];
  const fetch = f.win.fetch;
  f.win.fetch = async (url, init) => {requests.push({url, init}); return fetch(url, init);};
  const createClient = f.win.supabase.createClient;
  f.win.supabase.createClient = (...args) => {
    const client = createClient(...args);
    for (const name of ['getSession', 'onAuthStateChange', 'signInWithOAuth', 'signOut']) {
      const original = client.auth[name];
      client.auth[name] = (...values) => {authCalls.push(name); return original(...values);};
    }
    return client;
  };
  function playback(gallery) {
    lifecycle.attach++;
    const player = {modes: [], destroy() {lifecycle.destroy++;}};
    if (!options.withoutMotionSetter) player.setMotionMode = mode => {player.modes.push(mode);};
    players.push(player);
    gallery.data('shiftingtiles-playback', player);
    return player;
  }
  f.win.OrigamiEffects = {attach(config) {
    assert.equal(config.window, f.win);
    assert.deepEqual(config.images, ['unit.jpg']);
    attachConfigs.push(config);
    return playback(config.gallery);
  }};
  f.win.OrigamiGallery = {attach(config) {
    assert.equal(config.window, f.win); assert.deepEqual(config.images, ['unit.jpg']);
    attachConfigs.push({...config, effect: 'origami'}); return playback(config.gallery);
  }};
  f.win.ShiftingTilesPlayer.attach = gallery => {
    lifecycle.layout++;
    gallery.data('shiftingtiles-layout', {destroy() {lifecycle.layoutDestroy++;}});
  };
  f.win.ShiftingTilesPhotos.mount = (gallery, fallback, config) => {
    assert.equal(f.win.location.pathname, '/');
    assert.deepEqual(fallback, []);
    assert.equal(config.aspectSelection, true); assert.equal(config.refreshMs, 60000);
    lifecycle.mount++; f.mounts.push(config.libraryId);
    gallery.append('<div class="motion-test-photo"></div>');
    gallery.data('shiftingtiles-source', {stop() {lifecycle.stop++;}});
    if (config.createPlayback) config.createPlayback(gallery, ['unit.jpg']);
    else playback(gallery);
  };
  f.win.OrigamiPhotoViewer = {attach({window, gallery}) {
    assert.equal(window, f.win); assert.equal(gallery.id, 'private-gallery');
    lifecycle.viewer++;
    return {destroy() {lifecycle.viewerDestroy++;}};
  }};
  return {...f, lifecycle, attachConfigs, players, requests, authCalls};
}

function motionSnapshot(f) {
  return {lifecycle: {...f.lifecycle}, requests: f.requests.length, authCalls: f.authCalls.length,
    oauth: f.oauth.length, mounts: f.mounts.slice(), players: f.players.length};
}

function changeSelect(f, id, value) {
  const select = f.win.document.getElementById(id);
  select.value = value;
  select.dispatchEvent(new f.win.Event('change', {bubbles: true}));
}

function assertMotionControl(f, applicable, mode, mounted = true) {
  const select = f.win.document.getElementById('gallery-motion');
  const label = f.win.document.getElementById('gallery-motion-label');
  assert.equal(select.hidden, !applicable);
  assert.equal(label.hidden, !applicable);
  assert.equal(select.disabled, !applicable || !mounted);
  assert.equal(select.value, mode);
}

test('motion preference is a strict enum and blocked or malformed storage defaults to auto', () => {
  const {galleryMotion, rememberedMotion} = require('../beta/auth-client.js');
  for (const mode of ['auto', 'full', 'none']) {
    assert.equal(galleryMotion(mode), mode);
    assert.equal(rememberedMotion({localStorage: {getItem(key) {
      assert.equal(key, 'origami-gallery-motion'); return mode;
    }}}), mode);
  }
  for (const value of [undefined, null, '', 'AUTO', 'Full', 'off', 'false', 'none ', ' full', 'full\n',
    'javascript:alert(1)', '__proto__', true, false, 0, ['full'], {}]) {
    assert.equal(galleryMotion(value), 'auto');
    assert.equal(rememberedMotion({localStorage: {getItem: () => value}}), 'auto');
  }
  assert.equal(rememberedMotion({get localStorage() {throw Error('blocked');}}), 'auto');
  assert.equal(rememberedMotion({localStorage: {getItem() {throw Error('blocked');}}}), 'auto');
});

test('real beta HTML has a labelled, initially hidden and disabled three-mode control', t => {
  const f = libraryDom(t, '/', {signedOut: true});
  const select = f.win.document.getElementById('gallery-motion');
  const label = f.win.document.getElementById('gallery-motion-label');
  assert.equal(label.htmlFor, select.id);
  assert.match(label.textContent, /Movimiento/);
  assert.match(select.getAttribute('aria-label'), /Movimiento/);
  assert.deepEqual(Array.from(select.options, option => option.value), ['auto', 'full', 'none']);
  assert.equal(select.hidden, true); assert.equal(select.disabled, true); assert.equal(label.hidden, true);
  assert.equal(f.win.document.getElementById('gallery-controls').hidden, true);
});

for (const style of motionStyles) {
  test(`${style} exposes motion and passes every remembered mode to the first attach`, async t => {
    const {boot} = require('../beta/auth-client.js');
    for (const mode of ['auto', 'full', 'none']) {
      const f = motionDom(t, '/?library=instagram', {style, motion: mode});
      await boot(f.win);
      assertMotionControl(f, true, mode);
      assert.equal(f.win.document.getElementById('gallery-controls').hidden, false);
      assert.equal(f.win.document.getElementById('private-gallery').hidden, false);
      assert.equal(f.win.document.getElementById('gallery-style').value, style);
      assert.deepEqual(f.mounts, ['instagram']);
      assert.equal(f.attachConfigs.length, 1);
      assert.equal(f.attachConfigs[0].effect, style); assert.equal(f.attachConfigs[0].motionMode, mode);
      assert.deepEqual(f.players[0].modes, [], 'initial preference belongs to attach, not a later setter');
      const before = motionSnapshot(f);
      await f.win.OrigamiAuthBeta.flow.sync();
      assert.equal(f.lifecycle.mount, before.lifecycle.mount);
      assert.equal(f.lifecycle.attach, before.lifecycle.attach);
      assert.equal(f.lifecycle.viewer, before.lifecycle.viewer);
      assertMotionControl(f, true, mode);
    }
  });

  test(`${style} changes motion live without stopping source, remounting, viewer or auth work`, async t => {
    const {boot} = require('../beta/auth-client.js');
    const f = motionDom(t, '/?library=instagram', {style, motion: 'auto', remembered: 'instagram'});
    await boot(f.win);
    const gallery = f.win.document.getElementById('private-gallery');
    const target = f.win.jQuery(gallery), source = target.data('shiftingtiles-source');
    const player = target.data('shiftingtiles-playback'), photo = gallery.firstChild;
    const before = motionSnapshot(f), href = f.win.location.href;
    const libraryOptions = Array.from(f.win.document.getElementById('gallery-library').options, option => option.value);
    const modes = ['none', 'full', 'auto', 'full'];
    for (const mode of modes) {
      changeSelect(f, 'gallery-motion', mode);
      await new Promise(resolve => setImmediate(resolve));
      assertMotionControl(f, true, mode);
      assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), mode);
      assert.equal(f.win.localStorage.getItem('origami-gallery-style'), style);
      assert.equal(f.win.sessionStorage.getItem('origami-beta-oauth-library'), 'instagram');
      assert.equal(f.win.document.getElementById('gallery-library').value, 'instagram');
      assert.deepEqual(Array.from(f.win.document.getElementById('gallery-library').options, option => option.value), libraryOptions);
      assert.equal(f.win.document.getElementById('gallery-style').value, style);
      assert.equal(gallery.dataset.galleryStyle, style);
      assert.equal(f.win.location.href, href);
      assert.equal(target.data('shiftingtiles-source'), source);
      assert.equal(target.data('shiftingtiles-playback'), player);
      assert.equal(gallery.firstChild, photo);
      assert.deepEqual(motionSnapshot(f), before);
      assert.equal(gallery.hidden, false);
    }
    assert.deepEqual(player.modes, modes);
    assert.deepEqual(Array.from({length: f.win.localStorage.length}, (_, i) => f.win.localStorage.key(i)).sort(),
      ['origami-gallery-motion', 'origami-gallery-style']);
  });
}

for (const style of nonMotionStyles) {
  test(`${style} hides and disables motion without erasing the remembered mode`, async t => {
    const {boot} = require('../beta/auth-client.js');
    const f = motionDom(t, '/?library=instagram', {style, motion: 'none'});
    await boot(f.win);
    assertMotionControl(f, false, 'none');
    assert.equal(f.win.document.getElementById('private-gallery').hidden, false);
    assert.equal(f.win.document.getElementById('gallery-controls').hidden, false);
    assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), 'none');
    assert.deepEqual(f.mounts, ['instagram']);
    changeSelect(f, 'gallery-style', 'tiles');
    assertMotionControl(f, true, 'none');
    assert.equal(f.attachConfigs.at(-1).effect, 'tiles');
    assert.equal(f.attachConfigs.at(-1).motionMode, 'none');
  });
}

test('switching among all twelve styles retains the live mode and the selected library', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const mode of ['full', 'none']) {
    const f = motionDom(t, '/?library=mx2026', {style: 'tiles', motion: 'auto'});
    await boot(f.win);
    changeSelect(f, 'gallery-motion', mode);
    const requests = f.requests.length, authCalls = f.authCalls.length;
    const styles = [...motionStyles.slice(1), ...nonMotionStyles, 'tiles'];
    for (const [index, style] of styles.entries()) {
      changeSelect(f, 'gallery-style', style);
      assertMotionControl(f, motionStyles.includes(style), mode);
      assert.equal(f.win.document.getElementById('private-gallery').dataset.galleryStyle, style);
      assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), mode);
      assert.equal(f.win.localStorage.getItem('origami-gallery-style'), style);
      assert.equal(f.win.document.getElementById('gallery-library').value, 'mx2026');
      assert.equal(f.lifecycle.mount, index + 2);
      assert.equal(f.lifecycle.stop, index + 1, 'style changes alone replace the source');
      assert.equal(f.lifecycle.destroy, index + 1);
      assert.equal(f.lifecycle.viewerDestroy, index + 1);
      assert.equal(f.lifecycle.viewer, index + 2);
      assert.equal(f.requests.length, requests); assert.equal(f.authCalls.length, authCalls);
      if (style !== 'origami' && style !== 'mosaic') {
        assert.equal(f.attachConfigs.at(-1).effect, style);
        assert.equal(f.attachConfigs.at(-1).motionMode, mode);
      }
    }
    assert.equal(f.mounts.every(id => id === 'mx2026'), true);
    assert.equal(f.win.location.search, '?library=mx2026');
  }
});

test('motion changes persist across reload without replacing style or library preferences', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t, '/?library=bing', {style: 'mobile', motion: 'auto', remembered: 'bing'});
  await boot(f.win);
  changeSelect(f, 'gallery-motion', 'none');
  const reload = motionDom(t, f.win.location.pathname + f.win.location.search, {
    style: f.win.localStorage.getItem('origami-gallery-style'),
    motion: f.win.localStorage.getItem('origami-gallery-motion'),
    remembered: f.win.sessionStorage.getItem('origami-beta-oauth-library')
  });
  await boot(reload.win);
  assertMotionControl(reload, true, 'none');
  assert.equal(reload.attachConfigs[0].effect, 'mobile');
  assert.equal(reload.attachConfigs[0].motionMode, 'none');
  assert.deepEqual(reload.mounts, ['bing']);
  assert.equal(reload.win.sessionStorage.getItem('origami-beta-oauth-library'), 'bing');
});

test('missing and invalid stored motion boot as auto without changing style or library', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const motion of [undefined, '', 'FULL', 'off', 'none ', '__proto__']) {
    const f = motionDom(t, '/?library=bing', {style: 'classic', motion});
    await boot(f.win);
    assertMotionControl(f, true, 'auto');
    assert.equal(f.attachConfigs[0].motionMode, 'auto');
    assert.equal(f.attachConfigs[0].effect, 'classic');
    assert.deepEqual(f.mounts, ['bing']);
    changeSelect(f, 'gallery-motion', 'full');
    assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), 'full');
    assert.deepEqual(f.players[0].modes, ['full']);
  }
});

test('blocked motion reads default to auto while live selection remains functional', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t, '/?library=instagram', {style: 'vintage', motion: 'full'});
  const storage = f.win.localStorage;
  Object.defineProperty(f.win, 'localStorage', {configurable: true, value: {
    getItem(key) {if (key === 'origami-gallery-motion') throw Error('read blocked'); return storage.getItem(key);},
    setItem(key, value) {storage.setItem(key, value);}
  }});
  await boot(f.win);
  assertMotionControl(f, true, 'auto'); assert.equal(f.attachConfigs[0].motionMode, 'auto');
  const before = motionSnapshot(f);
  changeSelect(f, 'gallery-motion', 'none');
  assertMotionControl(f, true, 'none'); assert.deepEqual(f.players[0].modes, ['none']);
  assert.equal(storage.getItem('origami-gallery-motion'), 'none');
  assert.deepEqual(motionSnapshot(f), before);
});

test('blocked writes preserve live motion and keep it through style changes in the same session', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t, '/?library=instagram', {style: 'panels', motion: 'full'});
  const storage = f.win.localStorage;
  Object.defineProperty(f.win, 'localStorage', {configurable: true, value: {
    getItem: key => storage.getItem(key), setItem() {throw Error('quota or privacy restriction');}
  }});
  await boot(f.win);
  assertMotionControl(f, true, 'full');
  const before = motionSnapshot(f);
  changeSelect(f, 'gallery-motion', 'none');
  assertMotionControl(f, true, 'none'); assert.deepEqual(f.players[0].modes, ['none']);
  assert.deepEqual(motionSnapshot(f), before);
  assert.equal(storage.getItem('origami-gallery-motion'), 'full', 'failed persistence is not required for live use');
  changeSelect(f, 'gallery-style', 'floating'); assertMotionControl(f, false, 'none');
  changeSelect(f, 'gallery-style', 'mobile'); assertMotionControl(f, true, 'none');
  assert.equal(f.attachConfigs.at(-1).motionMode, 'none');
  assert.equal(f.win.document.getElementById('private-gallery').hidden, false);
  assert.equal(f.win.document.getElementById('gallery-library').value, 'instagram');
});

test('a throwing localStorage getter does not prevent mounting or in-session motion changes', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t);
  Object.defineProperty(f.win, 'localStorage', {configurable: true, get() {throw Error('storage denied');}});
  await boot(f.win);
  assertMotionControl(f, false, 'auto');
  changeSelect(f, 'gallery-style', 'tiles');
  assertMotionControl(f, true, 'auto'); assert.equal(f.attachConfigs.at(-1).motionMode, 'auto');
  const before = motionSnapshot(f);
  changeSelect(f, 'gallery-motion', 'full');
  assertMotionControl(f, true, 'full'); assert.deepEqual(f.players.at(-1).modes, ['full']);
  assert.deepEqual(motionSnapshot(f), before);
  changeSelect(f, 'gallery-style', 'mobile');
  assertMotionControl(f, true, 'full'); assert.equal(f.attachConfigs.at(-1).motionMode, 'full');
  assert.equal(f.win.document.getElementById('private-gallery').hidden, false);
  assert.equal(f.win.document.getElementById('gallery-library').value, 'instagram');
});

test('motion selection tolerates a playback without setMotionMode and never falls back to remounting', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t, '/', {style: 'tiles', motion: 'auto', withoutMotionSetter: true});
  await boot(f.win);
  const before = motionSnapshot(f);
  changeSelect(f, 'gallery-motion', 'none');
  assertMotionControl(f, true, 'none');
  assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), 'none');
  assert.deepEqual(motionSnapshot(f), before);
});

test('signed-out motion preferences never mount and leave Google and Microsoft OAuth unchanged', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const style of motionStyles) {
    const f = motionDom(t, '/auth/callback?code=unit-only', {
      style, motion: 'full', remembered: 'mx2026', signedOut: true
    });
    await boot(f.win);
    assertMotionControl(f, true, 'full', false);
    assert.equal(f.win.document.getElementById('gallery-controls').hidden, true);
    assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
    assert.equal(f.win.document.getElementById('gallery-style').disabled, true);
    const before = motionSnapshot(f);
    // Even a synthetic event on the disabled selector must not grant access.
    changeSelect(f, 'gallery-motion', 'none');
    assert.deepEqual(motionSnapshot(f), before);
    assert.deepEqual(f.mounts, []); assert.deepEqual(f.attachConfigs, []);
    assert.equal(f.win.location.pathname, '/'); assert.equal(f.win.location.search, '?library=mx2026');
    for (const provider of ['google', 'azure']) {
      await f.win.OrigamiAuthBeta.flow.signIn(provider);
      assert.deepEqual(f.oauth.at(-1), {provider, options: {
        redirectTo: f.origin + '/auth/callback', queryParams: {prompt: 'select_account'},
        ...(provider === 'azure' ? {scopes: 'email'} : {})
      }});
      assert.equal(f.win.sessionStorage.getItem('origami-beta-oauth-library'), 'mx2026');
      assert.equal(f.win.localStorage.getItem('origami-gallery-style'), style);
      assert.equal(f.win.localStorage.getItem('origami-gallery-motion'), 'none');
      assertMotionControl(f, true, 'none', false);
      assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
      assert.deepEqual(f.mounts, []);
    }
    assert.equal(f.lifecycle.attach, 0); assert.equal(f.lifecycle.viewer, 0);
  }
});

test('pending authorization disables motion and synthetic changes never mount a gallery', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const style of motionStyles) {
    const f = motionDom(t, '/', {style, motion: 'none', authorized: false});
    await boot(f.win);
    assertMotionControl(f, true, 'none', false);
    assert.equal(f.win.document.getElementById('gallery-controls').hidden, true);
    const before = motionSnapshot(f);
    changeSelect(f, 'gallery-motion', 'full');
    assert.deepEqual(motionSnapshot(f), before);
    assert.equal(f.win.document.getElementById('gallery-motion').disabled, true);
    assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
    assert.deepEqual(f.mounts, []);
  }
});

test('signing out disables motion and later selector events cannot resurrect destroyed components', async t => {
  const {boot} = require('../beta/auth-client.js');
  const f = motionDom(t, '/?library=instagram', {style: 'mobile', motion: 'full'});
  await boot(f.win);
  await f.win.OrigamiAuthBeta.flow.signOut();
  assertMotionControl(f, true, 'full', false);
  assert.equal(f.win.document.getElementById('gallery-controls').hidden, true);
  assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
  assert.equal(f.lifecycle.stop, 1); assert.equal(f.lifecycle.destroy, 1); assert.equal(f.lifecycle.viewerDestroy, 1);
  const before = motionSnapshot(f);
  changeSelect(f, 'gallery-motion', 'none');
  await f.win.OrigamiAuthBeta.flow.sync();
  assert.equal(f.lifecycle.mount, before.lifecycle.mount);
  assert.equal(f.lifecycle.attach, before.lifecycle.attach);
  assert.equal(f.lifecycle.stop, before.lifecycle.stop);
  assert.equal(f.lifecycle.viewer, before.lifecycle.viewer);
  assert.deepEqual(f.players[0].modes, []);
  assertMotionControl(f, true, 'none', false);
  assert.equal(f.win.document.getElementById('private-gallery').children.length, 0);
});

test('motion and style remain native selects with an explicit legible WebKit surface', t => {
  const css = fs.readFileSync(path.join(root, 'beta/auth.css'), 'utf8');
  const dom = new JSDOM('<!doctype html><style></style>');
  t.after(() => dom.window.close());
  const style = dom.window.document.querySelector('style'); style.textContent = css;
  const rules = Array.from(style.sheet.cssRules);
  const surface = rules.find(rule => rule.selectorText === '.gallery-controls select' && rule.style.getPropertyValue('appearance'));
  assert.ok(surface);
  assert.equal(surface.style.getPropertyValue('appearance'), 'none');
  assert.equal(surface.style.getPropertyValue('-webkit-appearance'), 'none');
  assert.equal(surface.style.getPropertyValue('color-scheme'), 'dark');
  assert.match(surface.style.getPropertyValue('background-image'), /linear-gradient/);
  assert.match(css, /min-height:\s*44px/);
  const f = libraryDom(t, '/', {signedOut: true});
  assert.equal(f.win.document.getElementById('gallery-motion').tagName, 'SELECT');
  assert.equal(f.win.document.getElementById('gallery-style').tagName, 'SELECT');
});

// Deterministic recovery/lifecycle tests: no wall-clock waits and no real SDK/network.
const flushAuth = () => new Promise(resolve => setImmediate(resolve));
const grantedSession = () => ({authenticated: true, authorized: true, user: {id: 'unit-owner'},
  libraries: ['spotify', 'instagram', 'mx2026'], library: 'spotify'});
const apiFailure = (status, code) => Object.assign(new Error('HTTP request failed'), {status, code});
function deferredAuth() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
function authClock() {
  let sequence = 0;
  const timers = new Map();
  return {timers, schedule(fn, ms) {timers.set(++sequence, {fn, ms}); return sequence;},
    cancel(id) {timers.delete(id);}, async fire() {
      assert.equal(timers.size, 1, 'exactly one pending timer');
      const [id, timer] = timers.entries().next().value;
      timers.delete(id); timer.fn(); await flushAuth(); return timer.ms;
    }};
}
async function fireFlowTimer(f) {
  assert.equal(f.timers.size, 1);
  const [id, fn] = f.timers.entries().next().value, delay = f.delays.get(id);
  f.timers.delete(id); f.delays.delete(id); fn(); await flushAuth(); return delay;
}

test('missing browser cookie and simulated server restart recover once with exactly the same SDK token', async () => {
  let browser = false, reads = 0;
  const calls = [];
  const f = fixture({request: async (url, init) => {
    calls.push({url, init});
    if (url === '/api/client-config') {browser = true; return {configured: true};}
    if (!browser) throw apiFailure(403, 'browser_session_required');
    return grantedSession();
  }});
  const getSession = f.client.auth.getSession;
  f.client.auth.getSession = () => {reads++; return getSession();};
  for (let restart = 0; restart < 2; restart++) {
    browser = false;
    await f.flow.sync();
    assert.equal(f.events.at(-1).phase, 'authorized');
    assert.equal(f.timers.size, 1);
  }
  assert.deepEqual(calls.map(call => call.url), Array(2).fill(['/api/session', '/api/client-config', '/api/session']).flat());
  assert.equal(reads, 2, 'recovery does not ask the SDK for a different token');
  const tokens = calls.filter(call => call.url === '/api/session').map(call => call.init.headers.Authorization);
  assert.deepEqual([...new Set(tokens)], ['Bearer test-token-not-production']);
  assert.equal(f.oauth.length, 0); f.flow.stop();
});

test('a second browser rejection is not an immediate recovery loop and preserves status/code', async () => {
  const calls = [];
  const f = fixture({request: async url => {
    calls.push(url);
    if (url === '/api/client-config') return {configured: true};
    throw apiFailure(403, 'browser_session_required');
  }});
  await f.flow.sync();
  assert.deepEqual(calls, ['/api/session', '/api/client-config', '/api/session']);
  assert.deepEqual(f.events.at(-1), {phase: 'error', status: 403, code: 'browser_session_required',
    message: 'No se pudo verificar tu sesión o permiso. Se reintentará sin abrir la galería.'});
  assert.equal(f.oauth.length, 0);
  assert.equal(await fireFlowTimer(f), 2000);
  assert.equal(calls.length, 6);
  assert.equal([...f.delays.values()][0], 5000); f.flow.stop();
});

test('session_cancelled is terminal and retry/resume/deferred SDK events cannot undo it', async () => {
  const calls = [];
  const f = fixture({request: async url => {calls.push(url); throw apiFailure(409, 'session_cancelled');}});
  await f.flow.sync();
  assert.equal(f.events.at(-1).phase, 'signed-out'); assert.deepEqual(calls, ['/api/session']);
  for (const event of ['TOKEN_REFRESHED', 'SIGNED_OUT', 'SIGNED_IN']) f.flow.authChanged(event);
  await f.flow.sync(); f.flow.suspend(); await f.flow.resume();
  assert.deepEqual(calls, ['/api/session']); assert.equal(f.timers.size, 0); assert.equal(f.oauth.length, 0);
  await f.flow.signIn('google'); assert.equal(f.oauth.length, 1); f.flow.stop();
});

test('network/5xx/recoverable rejection retries use capped backoff, reset on success and never open OAuth', async () => {
  const errors = [new TypeError('offline'), apiFailure(503, 'temporarily_unavailable'), apiFailure(401, 'invalid_token'),
    apiFailure(429, 'rate_limited'), apiFailure(408, 'request_timeout'), apiFailure(502, 'upstream_error')];
  let attempts = 0;
  const f = fixture({request: async () => {const error = errors[attempts++]; if (error) throw error; return grantedSession();}});
  await f.flow.sync();
  for (const delay of [2000, 5000, 10000, 30000, 30000, 30000]) {
    assert.equal(f.events.at(-1).phase, 'error');
    assert.equal(await fireFlowTimer(f), delay);
  }
  assert.equal(f.events.at(-1).phase, 'authorized'); assert.equal(f.timers.size, 1);
  assert.equal([...f.delays.values()][0], 30000);
  errors[attempts] = apiFailure(503, 'temporarily_unavailable');
  await f.flow.sync(); assert.equal([...f.delays.values()][0], 2000);
  assert.equal(f.oauth.length, 0); f.flow.stop();
});

test('permanent HTTP rejection and malformed server responses fail closed without retry loops', async () => {
  for (const result of [apiFailure(403, 'forbidden'), apiFailure(400, 'invalid_request'), {}]) {
    const f = fixture({request: async () => {if (result instanceof Error) throw result; return result;}});
    await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.timers.size, 0);
    assert.equal(f.oauth.length, 0); f.flow.stop();
  }
});

test('SDK without a session explicitly ends signed-out even if cookie cleanup fails', async () => {
  const f = fixture({request: async () => {throw new TypeError('offline');}});
  f.setSession(null); await f.flow.sync();
  assert.equal(f.events.at(-1).phase, 'signed-out'); assert.equal(f.timers.size, 0);
  f.flow.authChanged('SIGNED_OUT'); await fireFlowTimer(f);
  assert.equal(f.events.at(-1).phase, 'signed-out'); assert.equal(f.timers.size, 0); f.flow.stop();
});

test('simultaneous checks coalesce into one SDK read and one server cookie rotation', async () => {
  const gate = deferredAuth(); let reads = 0, requests = 0;
  const f = fixture({request: () => {requests++; return gate.promise;}});
  const getSession = f.client.auth.getSession;
  f.client.auth.getSession = () => {reads++; return getSession();};
  const checks = Array.from({length: 20}, () => f.flow.sync());
  assert.ok(checks.every(value => value === checks[0]));
  await flushAuth(); assert.equal(reads, 1); assert.equal(requests, 1);
  f.flow.authChanged('TOKEN_REFRESHED'); await fireFlowTimer(f);
  assert.equal(requests, 1);
  gate.resolve(grantedSession()); await Promise.all(checks);
  assert.equal(f.events.at(-1).phase, 'authorized'); assert.equal(f.timers.size, 1); f.flow.stop();
});

for (const stage of ['sdk', 'session', 'config', 'recovered-session']) {
  test(`logout during ${stage} aborts recovery and stale completions/events cannot restore access`, async () => {
    const gate = deferredAuth(), calls = []; let sessions = 0, capturedSignal;
    const f = fixture({request: (url, init) => {
      calls.push(url);
      if (url === '/api/logout') return Promise.resolve({ok: true});
      if (url === '/api/session') sessions++;
      const held = stage === 'session' && url === '/api/session' || stage === 'config' && url === '/api/client-config' ||
        stage === 'recovered-session' && url === '/api/session' && sessions === 2;
      if (held) {capturedSignal = init.signal; return gate.promise;}
      if (url === '/api/client-config') return Promise.resolve({configured: true});
      return Promise.reject(apiFailure(403, 'browser_session_required'));
    }});
    if (stage === 'sdk') f.client.auth.getSession = () => gate.promise;
    const check = f.flow.sync(); await flushAuth();
    f.flow.authChanged('TOKEN_REFRESHED');
    const deferredEvent = [...f.timers.values()][0];
    await f.flow.signOut(); const afterLogout = calls.length;
    assert.equal(f.events.at(-1).phase, 'signed-out');
    if (capturedSignal) assert.equal(capturedSignal.aborted, true);
    gate.resolve(stage === 'sdk' ? {data: {session: {access_token: 'stale-token'}}} :
      stage === 'config' ? {configured: true} : grantedSession());
    await check; if (deferredEvent) deferredEvent();
    for (const event of ['TOKEN_REFRESHED', 'SIGNED_OUT', 'SIGNED_IN']) f.flow.authChanged(event);
    f.setSession({access_token: 'late-sdk-token'});
    await f.flow.sync(); f.flow.suspend(); await f.flow.resume(); await flushAuth();
    assert.equal(calls.length, afterLogout); assert.equal(f.timers.size, 0); assert.equal(f.oauth.length, 0);
    assert.equal(f.events.some(state => state.phase === 'authorized'), false); f.flow.stop();
  });

  for (const action of ['suspend', 'stop']) {
    test(`${action} during ${stage} invalidates the held result and cancels timers`, async () => {
      const gate = deferredAuth(); let sessions = 0;
      const f = fixture({request: (url) => {
        if (url === '/api/session') sessions++;
        if (stage === 'session' && url === '/api/session' || stage === 'config' && url === '/api/client-config' ||
            stage === 'recovered-session' && url === '/api/session' && sessions === 2) return gate.promise;
        if (url === '/api/client-config') return Promise.resolve({configured: true});
        return Promise.reject(apiFailure(403, 'browser_session_required'));
      }});
      if (stage === 'sdk') f.client.auth.getSession = () => gate.promise;
      const check = f.flow.sync(); await flushAuth(); f.flow[action]();
      const eventCount = f.events.length;
      gate.resolve(stage === 'sdk' ? {data: {session: {access_token: 'stale-token'}}} :
        stage === 'config' ? {configured: true} : grantedSession());
      await check;
      assert.equal(f.events.length, eventCount); assert.equal(f.timers.size, 0);
      assert.equal(f.events.some(state => state.phase === 'authorized'), false); f.flow.stop();
    });
  }

  test(`deadline bounds the ${stage} stage and schedules a non-OAuth recovery`, async () => {
    const clock = authClock(), gate = deferredAuth(); let sessions = 0, signal;
    const f = fixture({deadlineSchedule: clock.schedule, deadlineCancel: clock.cancel, timeoutMs: 123,
      request: (url, init) => {
        if (url === '/api/session') sessions++;
        if (stage === 'session' && url === '/api/session' || stage === 'config' && url === '/api/client-config' ||
            stage === 'recovered-session' && url === '/api/session' && sessions === 2) {signal = init.signal; return gate.promise;}
        if (url === '/api/client-config') return Promise.resolve({configured: true});
        return Promise.reject(apiFailure(403, 'browser_session_required'));
      }});
    if (stage === 'sdk') f.client.auth.getSession = () => gate.promise;
    const check = f.flow.sync(); await flushAuth();
    assert.equal(await clock.fire(), 123); await check;
    assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.events.at(-1).code, 'request_timeout');
    if (signal) assert.equal(signal.aborted, true);
    assert.equal(clock.timers.size, 0); assert.equal(f.timers.size, 1); assert.equal(f.oauth.length, 0);
    f.flow.stop();
  });
}

test('logout cancels a retry already queued by the timer and remains blocked after a failed logout', async () => {
  const f = fixture({request: async () => {throw apiFailure(503, 'temporarily_unavailable');}});
  await f.flow.sync(); const queuedRetry = [...f.timers.values()][0];
  await f.flow.signOut(); const states = f.events.length;
  queuedRetry(); f.flow.authChanged('TOKEN_REFRESHED'); f.flow.authChanged('SIGNED_OUT');
  await f.flow.sync(); await f.flow.resume();
  assert.equal(f.events.length, states); assert.equal(f.events.at(-1).phase, 'error');
  assert.equal(f.timers.size, 0); assert.equal(f.oauth.length, 0); f.flow.stop();
});

test('suspending during logout does not abort its cleanup or allow resume to reactivate access', async () => {
  const gate = deferredAuth(); let logoutSignal;
  const f = fixture({request: (_url, init) => {logoutSignal = init.signal; return gate.promise;}});
  const out = f.flow.signOut(); await flushAuth();
  f.flow.suspend(); await f.flow.resume();
  assert.equal(logoutSignal.aborted, false);
  gate.resolve({ok: true}); await out;
  assert.equal(f.events.at(-1).phase, 'signed-out'); assert.equal(f.timers.size, 0); f.flow.stop();
});

test('logout and OAuth SDK operations have finite deadlines; late OAuth errors cannot undo logout', async () => {
  const clock = authClock(), gate = deferredAuth();
  const f = fixture({deadlineSchedule: clock.schedule, deadlineCancel: clock.cancel, timeoutMs: 321});
  f.client.auth.signInWithOAuth = () => gate.promise;
  const login = f.flow.signIn('google'); await flushAuth();
  await f.flow.signOut(); gate.resolve({error: new Error('late provider failure')}); await login;
  assert.equal(f.events.at(-1).phase, 'signed-out'); assert.equal(clock.timers.size, 0);
  f.client.auth.signOut = () => new Promise(() => {});
  const out = f.flow.signOut(); await flushAuth(); assert.equal(await clock.fire(), 321); await out;
  assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.events.at(-1).code, 'request_timeout'); f.flow.stop();
});

test('HTTP adapter retains only sanitized status/code, never response messages or tokens', async () => {
  const {createRequest} = require('../beta/auth-client.js');
  const secret = 'Bearer secret.jwt.token';
  const request = createRequest({fetch: async () => ({ok: false, status: 403, json: async () => ({
    error: 'browser_session_required', message: secret, access_token: secret
  })})});
  await assert.rejects(request('/api/session'), error => {
    assert.equal(error.status, 403); assert.equal(error.code, 'browser_session_required');
    assert.equal((String(error) + JSON.stringify(error)).includes(secret), false); return true;
  });
  const invalidBody = createRequest({fetch: async () => ({ok: false, status: 503, json: async () => {throw new SyntaxError(secret);}})});
  await assert.rejects(invalidBody('/api/session'), error => error.status === 503 && !String(error).includes(secret));
});

for (const stage of ['fetch', 'json']) {
  test(`HTTP adapter bounds hanging ${stage} and propagates cancellation`, async () => {
    const {createRequest} = require('../beta/auth-client.js'), clock = authClock(); let signal;
    const request = createRequest({fetch: async (_url, init) => {
      signal = init.signal;
      if (stage === 'fetch') return new Promise(() => {});
      return {ok: true, json: () => new Promise(() => {})};
    }}, {schedule: clock.schedule, cancel: clock.cancel, timeoutMs: 456});
    const pending = request('/api/session');
    const assertion = assert.rejects(pending, error => error.code === 'request_timeout');
    await flushAuth(); assert.equal(await clock.fire(), 456); await assertion;
    assert.equal(signal.aborted, true); assert.equal(clock.timers.size, 0);
    const controller = new AbortController();
    const cancelled = request('/api/client-config', {signal: controller.signal});
    const rejected = assert.rejects(cancelled, error => error.name === 'AbortError');
    await flushAuth(); controller.abort(); await rejected;
    assert.equal(signal.aborted, true); assert.equal(clock.timers.size, 0);
  });
}

async function lifecycleAuthDom(t, options = {}) {
  const f = motionDom(t, '/?library=mx2026', {style: 'tiles', motion: 'none', ...options});
  await flushAuth(); // Let jsdom's initial pageshow finish before installing spies.
  const clock = authClock(), activeListeners = new Map(), stats = {subscriptions: 0, unsubscriptions: 0, reads: 0};
  f.win.setTimeout = clock.schedule; f.win.clearTimeout = clock.cancel;
  let visible = 'visible', callback;
  Object.defineProperty(f.win.document, 'visibilityState', {configurable: true, get: () => visible});
  for (const [target, prefix, names] of [[f.win, 'window', ['pagehide', 'pageshow', 'online']],
    [f.win.document, 'document', ['visibilitychange']]]) {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    target.addEventListener = (name, listener, opts) => {
      if (names.includes(name)) {
        const key = prefix + ':' + name;
        if (!activeListeners.has(key)) activeListeners.set(key, new Set());
        activeListeners.get(key).add(listener);
      }
      return add(name, listener, opts);
    };
    target.removeEventListener = (name, listener, opts) => {
      activeListeners.get(prefix + ':' + name)?.delete(listener); return remove(name, listener, opts);
    };
  }
  const create = f.win.supabase.createClient;
  f.win.supabase.createClient = (...args) => {
    const client = create(...args), getSession = client.auth.getSession;
    client.auth.getSession = (...values) => {stats.reads++; return getSession(...values);};
    client.auth.onAuthStateChange = value => {
      callback = value; stats.subscriptions++;
      return {data: {subscription: {unsubscribe() {stats.unsubscriptions++;}}}};
    };
    return client;
  };
  return {...f, clock, stats, activeListeners,
    authEvent(event) {return callback(event);},
    visibility(value) {visible = value; f.win.document.dispatchEvent(new f.win.Event('visibilitychange'));},
    page(name, persisted = true) {f.win.dispatchEvent(new f.win.PageTransitionEvent(name, {persisted}));},
    online() {f.win.dispatchEvent(new f.win.Event('online'));}};
}

test('BFCache and visibility restore revalidate once, preserve library/style/motion and never duplicate listeners or timers', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t);
  const booting = boot(f.win); assert.equal(boot(f.win), booting); await booting;
  const gallery = f.win.document.getElementById('private-gallery');
  assert.deepEqual(f.mounts, ['mx2026']); assert.equal(f.stats.subscriptions, 1);
  for (let cycle = 0; cycle < 3; cycle++) {
    const reads = f.stats.reads, mounts = f.lifecycle.mount;
    f.page('pagehide'); f.visibility('hidden');
    assert.equal(gallery.hidden, true); assert.equal(f.clock.timers.size, 0);
    f.online(); f.authEvent('TOKEN_REFRESHED'); await flushAuth();
    assert.equal(f.stats.reads, reads, 'hidden pages cannot start permission checks');
    f.page('pageshow'); assert.equal(f.stats.reads, reads);
    f.visibility('visible'); f.online(); f.page('pageshow');
    assert.equal(gallery.hidden, true, 'restoring a page is not permission');
    await f.win.OrigamiAuthBeta.flow.sync();
    assert.equal(f.stats.reads, reads + 1); assert.equal(f.lifecycle.mount, mounts + 1);
    assert.equal(gallery.hidden, false); assert.equal(f.clock.timers.size, 1);
    assert.equal(f.stats.subscriptions, 1); assert.equal(f.stats.unsubscriptions, 0);
    assert.equal(f.win.document.getElementById('gallery-library').value, 'mx2026');
    assert.equal(f.win.document.getElementById('gallery-style').value, 'tiles'); assertMotionControl(f, true, 'none');
    assert.equal(f.attachConfigs.at(-1).motionMode, 'none'); assert.equal(f.win.location.search, '?library=mx2026');
    assert.ok([...f.activeListeners.values()].every(listeners => listeners.size === 1));
  }
  const beforeReads = f.stats.reads;
  assert.equal(f.authEvent('TOKEN_REFRESHED'), undefined, 'SDK callback is synchronous and never returns a promise');
  assert.equal(f.stats.reads, beforeReads, 'SDK is not reentered from auth callback');
  const queued = [...f.clock.timers.values()][0].fn;
  await f.win.OrigamiAuthBeta.flow.signOut();
  queued(); f.authEvent('SIGNED_OUT'); f.authEvent('TOKEN_REFRESHED');
  f.page('pagehide'); f.page('pageshow'); f.visibility('visible'); f.online();
  await f.win.OrigamiAuthBeta.flow.sync();
  assert.equal(f.stats.reads, beforeReads); assert.equal(gallery.hidden, true); assert.equal(f.clock.timers.size, 0);
  assert.equal(f.oauth.length, 0);
  f.page('pagehide', false);
  assert.equal(f.stats.unsubscriptions, 1);
  assert.ok([...f.activeListeners.values()].every(listeners => listeners.size === 0));
  f.page('pageshow'); f.online(); await boot(f.win);
  assert.equal(f.stats.subscriptions, 1); assert.equal(f.stats.reads, beforeReads); assert.equal(f.clock.timers.size, 0);
});

test('recovery after network error keeps the chosen library and preferences and locks gallery until success', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t);
  const fetch = f.win.fetch; let fail = true, cookie = false, configReads = 0, token;
  f.win.fetch = async (url, init) => {
    if (url === '/api/client-config') {configReads++; cookie = true; return fetch(url, init);}
    if (url === '/api/session') {
      if (fail) return {ok: false, status: 503, json: async () => ({error: 'temporarily_unavailable'})};
      if (!cookie) return {ok: false, status: 403, json: async () => ({code: 'browser_session_required'})};
      token = init.headers.Authorization;
    }
    return fetch(url, init);
  };
  await boot(f.win);
  const gallery = f.win.document.getElementById('private-gallery');
  assert.equal(gallery.hidden, true); assert.equal(f.lifecycle.mount, 0);
  fail = false; cookie = false;
  assert.equal(await f.clock.fire(), 2000);
  assert.equal(gallery.hidden, false); assert.deepEqual(f.mounts, ['mx2026']); assert.equal(configReads, 2);
  assert.equal(token, 'Bearer library-unit-test-not-production'); assert.equal(f.oauth.length, 0);
  assert.equal(f.win.document.getElementById('gallery-style').value, 'tiles'); assertMotionControl(f, true, 'none');
});

test('transient startup config errors back off, pause on pagehide and recover without a reload or duplicate setup', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t);
  const fetch = f.win.fetch; let attempts = 0;
  f.win.fetch = async (url, init) => {
    if (url === '/api/client-config' && ++attempts <= 6) {
      if (attempts === 1) throw new TypeError('offline');
      return {ok: false, status: 503, json: async () => ({code: 'temporarily_unavailable'})};
    }
    return fetch(url, init);
  };
  await boot(f.win);
  assert.equal(f.stats.subscriptions, 0); assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
  assert.equal([...f.clock.timers.values()][0].ms, 2000);
  f.page('pagehide'); assert.equal(f.clock.timers.size, 0);
  f.page('pageshow'); f.online(); await flushAuth();
  assert.equal(attempts, 2);
  for (const delay of [5000, 10000, 30000, 30000, 30000]) assert.equal(await f.clock.fire(), delay);
  assert.equal(attempts, 7); assert.equal(f.stats.subscriptions, 1);
  assert.equal(f.win.document.getElementById('private-gallery').hidden, false); assert.deepEqual(f.mounts, ['mx2026']);
  assert.equal(f.clock.timers.size, 1); assert.equal(f.oauth.length, 0);
  assert.ok([...f.activeListeners.values()].every(listeners => listeners.size === 1));
});

test('invalid/malformed/permanent config never retries or instantiates the SDK', async t => {
  const {boot} = require('../beta/auth-client.js');
  for (const response of [
    {ok: true, json: async () => ({configured: false})},
    {ok: true, json: async () => {throw new SyntaxError('invalid JSON');}},
    {ok: false, status: 403, json: async () => ({code: 'forbidden'})}
  ]) {
    const f = await lifecycleAuthDom(t); let requests = 0;
    f.win.fetch = async () => {requests++; return response;};
    await boot(f.win); f.page('pageshow'); f.online(); f.visibility('visible'); await flushAuth();
    assert.equal(requests, 1); assert.equal(f.stats.subscriptions, 0); assert.equal(f.clock.timers.size, 0);
    assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
    assert.ok([...f.activeListeners.values()].every(listeners => listeners.size === 0));
  }
});

test('page disposal during initial config cancels initialization and cannot install later listeners or SDK', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t), gate = deferredAuth(); let signal;
  f.win.fetch = (_url, init) => {signal = init.signal; return gate.promise;};
  const starting = boot(f.win); await flushAuth(); f.page('pagehide', false);
  assert.equal(signal.aborted, true);
  gate.resolve({ok: true, json: async () => ({configured: true})}); await starting;
  f.page('pageshow'); f.online(); await flushAuth();
  assert.equal(f.stats.subscriptions, 0); assert.equal(f.clock.timers.size, 0);
  assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
});

test('failed logout remains retryable after BFCache restore, without SDK events reopening the gallery', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t);
  await boot(f.win); const fetch = f.win.fetch; let fail = true;
  f.win.fetch = (url, init) => url === '/api/logout' && fail ? Promise.reject(new TypeError('offline')) : fetch(url, init);
  await f.win.OrigamiAuthBeta.flow.signOut();
  const message = f.win.document.getElementById('auth-status').textContent, reads = f.stats.reads;
  assert.match(message, /no se pudo confirmar el cierre completo/);
  f.page('pagehide'); f.visibility('hidden'); f.page('pageshow'); f.visibility('visible'); f.online();
  f.authEvent('TOKEN_REFRESHED'); f.authEvent('SIGNED_OUT'); await flushAuth();
  assert.equal(f.win.document.getElementById('auth-status').textContent, message);
  assert.equal(f.win.document.getElementById('sign-out').hidden, false);
  assert.equal(f.win.document.getElementById('private-gallery').hidden, true);
  assert.equal(f.stats.reads, reads); assert.equal(f.clock.timers.size, 0);
  fail = false; await f.win.OrigamiAuthBeta.flow.signOut();
  assert.match(f.win.document.getElementById('auth-status').textContent, /Elige Google/);
});

test('a hanging initial config has a finite deadline and recovers on the scheduled retry', async t => {
  const {boot} = require('../beta/auth-client.js'), f = await lifecycleAuthDom(t);
  const fetch = f.win.fetch; let initial = true, signal;
  f.win.fetch = (url, init) => {
    if (initial) {initial = false; signal = init.signal; return new Promise(() => {});}
    return fetch(url, init);
  };
  const starting = boot(f.win); await flushAuth();
  assert.equal(await f.clock.fire(), 12000); await starting;
  assert.equal(signal.aborted, true); assert.equal(f.stats.subscriptions, 0);
  assert.equal(await f.clock.fire(), 2000);
  assert.equal(f.stats.subscriptions, 1); assert.equal(f.win.document.getElementById('private-gallery').hidden, false);
  assert.equal(f.clock.timers.size, 1); assert.equal(f.oauth.length, 0);
});

test('a hanging logout HTTP request reaches its deadline without reporting successful logout', async () => {
  const clock = authClock(); let signal;
  const f = fixture({deadlineSchedule: clock.schedule, deadlineCancel: clock.cancel, timeoutMs: 789,
    request: (_url, init) => {signal = init.signal; return new Promise(() => {});}});
  const out = f.flow.signOut(); await flushAuth();
  assert.equal(await clock.fire(), 789); await out;
  assert.equal(signal.aborted, true); assert.equal(f.events.at(-1).phase, 'error');
  assert.equal(f.events.at(-1).code, 'request_timeout');
  await f.flow.sync(); await f.flow.resume();
  assert.equal(f.timers.size, 0); assert.equal(f.oauth.length, 0); f.flow.stop();
});

test('an OAuth deadline stays locked and does not launch a second OAuth request', async () => {
  const clock = authClock(); let requests = 0;
  const f = fixture({deadlineSchedule: clock.schedule, deadlineCancel: clock.cancel, timeoutMs: 987});
  f.client.auth.signInWithOAuth = () => {requests++; return new Promise(() => {});};
  const login = f.flow.signIn('google'); await flushAuth();
  assert.equal(await clock.fire(), 987); await login;
  assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.events.at(-1).code, 'request_timeout');
  assert.equal(requests, 1); assert.equal(f.timers.size, 0); f.flow.stop();
});
