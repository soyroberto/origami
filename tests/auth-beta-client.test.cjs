'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createFlow} = require('../beta/auth-client.js');
const {JSDOM} = require('jsdom');
const root = path.resolve(__dirname, '..');

function fixture(overrides = {}) {
  const events = [], calls = [], oauth = [], timers = new Map();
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
    onState: value => events.push(value), schedule: fn => {timers.set(++sequence, fn); return sequence;},
    cancel: id => timers.delete(id), ...overrides});
  return {flow, client, events, calls, oauth, timers, setSession: value => {session = value;}};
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
  await f.flow.sync(); assert.equal(f.events.at(-1).phase, 'error'); assert.equal(f.timers.size, 0);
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
