'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { TextEncoder, TextDecoder } = require('node:util');
const viewer = require('../beta/photo-viewer.js');
const root = path.resolve(__dirname, '..');
const hash = n => String(n).repeat(64);
const photo = (n = 'a', lib = 'spotify', extension = 'jpg') => `/photos/onedrive/${lib}/${hash(n)}.${extension}`;
const tick = async () => { await new Promise(resolve => setImmediate(resolve)); };
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function record(url = photo(), patch = {}) {
  return { version: 1, photoPath: url.slice(1), capture: { value: '2026-07-18T15:42:08', precision: 'second', utcOffsetMinutes: null, source: 'exif' },
    location: null, place: null, extractedAt: '2030-01-01T01:02:03Z', ...patch };
}
function response(data, status = 200, headers = {}) {
  return { ok: status >= 200 && status < 300, status, redirected: false, headers: { get: name => headers[name] || null },
    text: async () => JSON.stringify(data), json: async () => data };
}
function fixture(t, options = {}) {
  const dom = new JSDOM('<!doctype html><body><main aria-hidden="false"><div id="gallery" class="gallery"><div class="row"><div class="single"></div><div class="single"></div><div class="dual"><div></div><div></div></div></div></div></main><button id="other">Other</button></body>', {
    url: 'http://localhost:8683/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(root, 'jquery-1.8.3.js'), 'utf8'));
  const $ = w.jQuery, g = $('#gallery'), calls = [], expired = [];
  function fill(tile, url = photo(), loaded = true) {
    const marker = {};
    tile.style.backgroundImage = `url("${url}")`;
    $(tile).data('st-photo-url', url).data('st-image-request', marker).data('st-image-loaded-request', loaded ? marker : {});
    return tile;
  }
  const tiles = Array.from(g[0].querySelectorAll('.single, .dual > div'));
  tiles.forEach((tile, i) => fill(tile, photo('abcd'[i])));
  const fetch = (url, init) => { const pending = deferred(); calls.push({ url, init, ...pending }); return pending.promise; };
  const c = viewer.attach({ window: w, gallery: options.domGallery ? g[0] : g, fetch: options.fetch || fetch, onUnauthorized: status => expired.push(status) });
  const modal = w.document.querySelector('.origami-photo-viewer');
  const image = modal.querySelector('img'), closeButton = modal.querySelector('button');
  const click = target => target.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  const key = (target, name, extra = {}) => target.dispatchEvent(new w.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }));
  const answer = (index, data, status = 200, headers) => calls[index].resolve(response(data, status, headers));
  t.after(() => { c.destroy(); dom.window.close(); });
  return { dom, w, $, g, tiles, fill, c, calls, expired, modal, image, closeButton, click, key, answer,
    capture: modal.querySelector('.origami-photo-viewer__capture'), place: modal.querySelector('.origami-photo-viewer__place'),
    attribution: modal.querySelector('.origami-photo-viewer__attribution'), status: modal.querySelector('.origami-photo-viewer__status') };
}

test('browser UMD exposes only attach and accepts DOM gallery with existing jQuery', t => {
  const f = fixture(t, { domGallery: true });
  f.w.eval(fs.readFileSync(path.join(root, 'beta/photo-viewer.js'), 'utf8'));
  assert.equal(typeof f.w.OrigamiPhotoViewer.attach, 'function');
  assert.deepEqual(Object.keys(viewer), ['attach']);
  assert.deepEqual(Object.keys(f.c).sort(), ['close', 'destroy', 'isOpen']);
  assert.throws(() => viewer.attach({}), /requires/);
});

test('delegated pointer/touch-compatible click activates each Single and Duo leaf', t => {
  const f = fixture(t);
  for (const [i, tile] of f.tiles.entries()) {
    f.click(tile);
    assert.equal(f.c.isOpen(), true);
    assert.equal(f.image.getAttribute('src'), photo('abcd'[i]));
    assert.equal(f.calls.at(-1).url, `/api/photos/spotify/${hash('abcd'[i])}.jpg/metadata`);
    f.c.close();
  }
  assert.equal(f.calls.length, 4);
  f.click(f.g.find('.dual')[0]);
  assert.equal(f.c.isOpen(), false);
});

test('Enter and Space open tiles; unrelated keys and nonprimary clicks do not', t => {
  const f = fixture(t);
  for (const name of ['Enter', ' ', 'Spacebar']) {
    const result = f.key(f.tiles[2], name);
    assert.equal(result, false, 'handled key prevents default scrolling');
    assert.equal(f.c.isOpen(), true);
    f.c.close();
  }
  f.key(f.tiles[0], 'ArrowRight');
  f.tiles[0].dispatchEvent(new f.w.MouseEvent('click', { bubbles: true, button: 2 }));
  f.key(f.tiles[0], 'Enter', { repeat: true });
  assert.equal(f.c.isOpen(), false);
  assert.equal(f.calls.length, 3);
});

test('takes current jQuery URL at activation and keeps snapshot while mosaic changes', t => {
  const f = fixture(t);
  f.fill(f.tiles[0], photo('e', 'mx2026', 'avif').slice(1));
  f.click(f.tiles[0]);
  assert.equal(f.image.getAttribute('src'), photo('e', 'mx2026', 'avif'));
  assert.equal(f.calls[0].url, `/api/photos/mx2026/${hash('e')}.avif/metadata`);
  f.fill(f.tiles[0], photo('f'));
  f.g.trigger('st-image-ready');
  assert.equal(f.image.getAttribute('src'), photo('e', 'mx2026', 'avif'));
  f.c.close(); f.click(f.tiles[0]);
  assert.equal(f.image.getAttribute('src'), photo('f'));
});

test('ignores missing URL, absent/mismatched load markers, blank backgrounds and outgoing ancestors', t => {
  const f = fixture(t), tile = f.tiles[0];
  const mutations = [
    () => f.$(tile).removeData('st-photo-url'),
    () => f.$(tile).removeData('st-image-request').removeData('st-image-loaded-request'),
    () => f.$(tile).data('st-image-request', {}),
    () => { tile.style.backgroundImage = 'none'; },
    () => tile.classList.add('disappear'),
    () => tile.parentElement.classList.add('disappear'),
    () => { f.g[0].hidden = true; }
  ];
  for (const mutate of mutations) {
    f.fill(tile); tile.classList.remove('disappear'); tile.parentElement.classList.remove('disappear'); f.g[0].hidden = false;
    mutate(); f.click(tile); f.key(tile, 'Enter');
    assert.equal(f.c.isOpen(), false);
  }
  assert.equal(f.calls.length, 0);
  f.g[0].hidden = false;
  f.g.find('.dual').addClass('disappear'); f.click(f.tiles[2]);
  assert.equal(f.c.isOpen(), false);
});

test('rejects foreign/public/encoded/traversal/malformed paths without issuing requests', t => {
  const f = fixture(t);
  const invalid = [
    `https://example.test${photo()}`, `http://localhost:8683${photo()}`, `//example.test${photo()}`, `/public${photo()}`,
    'f1.jpeg', '/photos/f1.jpeg', '/photos/onedrive/spotify/gallery.json', '/photos/onedrive/spotify/evil.svg',
    photo() + '?x=1', photo() + '#gps', photo() + '\n', ' ' + photo(), photo() + '/x', photo().replace('spotify', '../spotify'),
    photo().replace('spotify', 'Spotify'), photo().replace('spotify', 'spoti%66y'), photo().replace('/spotify/', '//spotify/'),
    photo().replace('/spotify/', '/spotify/metadata/'), photo().replace(hash('a'), 'A'.repeat(64)),
    photo().replace(hash('a'), 'a'.repeat(63)), photo().replace('.jpg', '.JPG'), photo().replace('/spotify/', '/' + 'x'.repeat(49) + '/'),
    photo().replace('/spotify/', '/_bad/'), photo().replace('/spotify/', '/%2e%2e/'), null, 42
  ];
  for (const url of invalid) {
    f.fill(f.tiles[0]); f.$(f.tiles[0]).data('st-photo-url', url);
    f.click(f.tiles[0]); assert.equal(f.c.isOpen(), false, String(url));
  }
  assert.equal(f.calls.length, 0);
});

test('allows exact private hash paths/extensions and root-relative sample names without cloud APIs', t => {
  const f = fixture(t);
  for (const extension of ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']) {
    const url = photo('a', 'mx_2026-2', extension);
    f.fill(f.tiles[0], url.slice(1)); f.click(f.tiles[0]);
    assert.equal(f.image.getAttribute('src'), url); f.c.close();
  }
  const count = f.calls.length;
  for (const name of ['f1.jpeg', 'f2.jpeg', 'f3.jpeg', 'f5.jpeg', 'f6.jpeg', 'f7.jpeg', 'f8.jpeg', 'f10.jpeg']) {
    const url = `/photos/onedrive/spotify/${name}`;
    f.fill(f.tiles[0], url); f.click(f.tiles[0]); assert.equal(f.image.getAttribute('src'), url); f.c.close();
  }
  assert.equal(f.calls.length, count);
});

test('MutationObserver maintains roles/tabindex for dynamic Single/Duo and outgoing transitions', async t => {
  const f = fixture(t);
  for (const tile of f.tiles) {
    assert.equal(tile.getAttribute('role'), 'button'); assert.equal(tile.tabIndex, 0);
    assert.equal(tile.getAttribute('aria-haspopup'), 'dialog');
  }
  f.g.append('<div class="dual"><div></div><div></div></div>');
  const incoming = f.g.find('.dual').last().children().toArray();
  f.fill(incoming[0], photo('e'));
  await tick();
  assert.equal(incoming[0].tabIndex, 0);
  assert.equal(incoming[1].tabIndex, -1);
  assert.equal(incoming[1].getAttribute('aria-disabled'), 'true');
  incoming[0].parentElement.classList.add('disappear'); await tick();
  assert.equal(incoming[0].tabIndex, -1);
  incoming[0].parentElement.classList.remove('disappear'); await tick();
  f.click(incoming[0]); assert.equal(f.c.isOpen(), true);
  f.c.close();
  f.$(incoming[0]).data('st-image-request', {}); f.g.trigger('st-image-ready');
  assert.equal(incoming[0].tabIndex, -1);
});

test('dialog semantics, focus containment, inert background and tab wrapping', t => {
  const f = fixture(t), main = f.w.document.querySelector('main');
  f.tiles[0].focus(); f.click(f.tiles[0]);
  assert.equal(f.modal.getAttribute('role'), 'dialog');
  assert.equal(f.modal.getAttribute('aria-modal'), 'true');
  assert.ok(f.w.document.getElementById(f.modal.getAttribute('aria-labelledby')));
  assert.equal(f.w.document.activeElement, f.closeButton);
  assert.equal(main.hasAttribute('inert'), true);
  assert.equal(main.getAttribute('aria-hidden'), 'true');
  assert.equal(f.key(f.closeButton, 'Tab'), false);
  assert.equal(f.key(f.closeButton, 'Tab', { shiftKey: true }), false);
  f.w.document.getElementById('other').focus();
  assert.equal(f.w.document.activeElement, f.closeButton);
  f.c.close();
  assert.equal(main.hasAttribute('inert'), false);
  assert.equal(main.getAttribute('aria-hidden'), 'false');
  assert.equal(f.w.document.activeElement, f.tiles[0]);
});

test('close button, Escape, backdrop and controller clear src, captions, requests and restore focus', async t => {
  const f = fixture(t);
  const mechanisms = [() => f.click(f.closeButton), () => f.key(f.closeButton, 'Escape'),
    () => f.click(f.modal), () => f.click(f.modal.querySelector('.origami-photo-viewer__stage')), () => f.c.close()];
  for (const close of mechanisms) {
    f.click(f.tiles[0]); const call = f.calls.at(-1);
    close();
    assert.equal(f.c.isOpen(), false); assert.equal(f.modal.hidden, true);
    assert.equal(f.image.hasAttribute('src'), false);
    assert.equal(call.init.signal.aborted, true);
    assert.equal(f.w.document.activeElement, f.tiles[0]);
    assert.equal(f.modal.querySelector('.origami-photo-viewer__caption').textContent, '');
  }
  f.c.close(); await tick();
});

test('image and caption clicks do not close; removed originating tile restores gallery focus', t => {
  const f = fixture(t);
  f.click(f.tiles[0]); f.click(f.image); f.click(f.capture);
  assert.equal(f.c.isOpen(), true);
  f.tiles[0].remove(); f.c.close();
  assert.equal(f.w.document.activeElement, f.g[0]);
});

test('viewer does not interfere with mosaic timers/events or geometry', async t => {
  const f = fixture(t);
  const styles = f.tiles.map(tile => tile.getAttribute('style'));
  const marker = f.$(f.tiles[0]).data('st-image-request');
  let animationEvents = 0;
  f.g.on('st-animate-before st-animate-after', () => animationEvents++);
  const timer = f.w.setTimeout(() => { animationEvents++; }, 0);
  f.click(f.tiles[0]); await tick(); f.c.close();
  assert.equal(animationEvents, 1);
  assert.deepEqual(f.tiles.map(tile => tile.getAttribute('style')), styles);
  assert.equal(f.$(f.tiles[0]).data('st-image-request'), marker);
  f.w.clearTimeout(timer);
});

test('CSS fully contains image in viewport with small bottom-right caption and no crop', () => {
  const css = fs.readFileSync(path.join(root, 'beta/photo-viewer.css'), 'utf8');
  const imageRule = /\.origami-photo-viewer__image\s*\{([^}]+)\}/.exec(css)[1];
  assert.match(imageRule, /object-fit:\s*contain/);
  assert.match(imageRule, /width:\s*100%/); assert.match(imageRule, /height:\s*100%/);
  assert.match(css, /position:\s*fixed/); assert.match(css, /height:\s*100dvh/);
  assert.match(css, /grid-template-rows:\s*minmax\(0, 1fr\) auto/);
  assert.match(css, /justify-self:\s*end/); assert.match(css, /text-align:\s*right/);
  assert.doesNotMatch(css, /object-fit:\s*cover|background-size:\s*cover/);
  assert.doesNotMatch(css, /\.single|\.dual|\.gallery\s*\{/);
});

test('metadata GET is private no-store, activated-photo-only; no storage or GPS persistence', async t => {
  const f = fixture(t);
  assert.equal(f.calls.length, 0);
  f.click(f.tiles[0]);
  const call = f.calls[0];
  assert.equal(call.init.method, 'GET'); assert.equal(call.init.credentials, 'same-origin');
  assert.equal(call.init.cache, 'no-store'); assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.headers.Accept, 'application/json');
  f.answer(0, { status: 'ready', data: record() }); await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.w.localStorage.length, 0); assert.equal(f.w.sessionStorage.length, 0);
  assert.equal(f.w.document.cookie, '');
  f.c.close(); assert.equal(f.capture.textContent, '');
});

test('Spanish dates retain recorded local clock and unknown timezone, never extractedAt', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  f.answer(0, { status: 'ready', data: record() }); await tick();
  assert.equal(f.capture.textContent, 'Capturada el 18 de julio de 2026 · 15:42:08 (hora local; zona horaria desconocida)');
  assert.doesNotMatch(f.modal.textContent, /2030/);
});

test('capture precision and offsets are rendered without browser timezone conversion', async t => {
  const f = fixture(t);
  const cases = [
    ['2026-07-18', 'date', null, 'Capturada el 18 de julio de 2026'],
    ['2026-07-18T00:03', 'minute', -360, 'Capturada el 18 de julio de 2026 · 00:03 (UTC−06:00)'],
    ['2026-07-18T23:59:08.123456789', 'second', 330, 'Capturada el 18 de julio de 2026 · 23:59:08,123456789 (UTC+05:30)'],
    ['2026-07-18T00:03:00', 'second', 0, 'Capturada el 18 de julio de 2026 · 00:03:00 (UTC+00:00)'],
    ['2026-07-18T00:03', 'minute', null, 'Capturada el 18 de julio de 2026 · 00:03 (hora local; zona horaria desconocida)'],
    ['0001-01-01', 'date', null, 'Capturada el 1 de enero de 0001']
  ];
  for (const [value, precision, utcOffsetMinutes, expected] of cases) {
    f.click(f.tiles[0]); f.answer(f.calls.length - 1, { status: 'ready', data: record(photo(), { capture: { value, precision, utcOffsetMinutes, source: 'onedrive-photo' } }) });
    await tick(); assert.equal(f.capture.textContent, expected); f.c.close();
  }
});

test('invalid dates/precisions/offsets are omitted rather than guessed', async t => {
  const f = fixture(t);
  const invalid = [
    ['2026-02-29T12:03:00', 'second', null], ['2026-13-01', 'date', null], ['2026-00-01', 'date', null],
    ['2026-07-18T24:03:00', 'second', null], ['2026-07-18T12:60:00', 'second', null], ['2026-07-18T12:00:60', 'second', null],
    ['2026-07-18T12:03:00Z', 'second', null], ['2026-07-18T12:03:00-06:00', 'second', null],
    ['2026-07-18', 'date', 0], ['2026-07-18T12:03', 'minute', 1440], ['2026-07-18', 'year', null],
    ['2026-07-18T12:03', 'minute', undefined], ['<img src=x onerror=alert(1)>', 'date', null]
  ];
  for (const [value, precision, utcOffsetMinutes] of invalid) {
    f.click(f.tiles[0]); f.answer(f.calls.length - 1, { status: 'ready', data: record(photo(), { capture: { value, precision, utcOffsetMinutes } }) });
    await tick(); assert.equal(f.capture.hidden, true); assert.equal(f.capture.textContent, ''); f.c.close();
  }
});

test('processed null fields are omitted; pending is brief and does not poll/preload', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  f.answer(0, { status: 'ready', data: record(photo(), { capture: null, location: null }) }); await tick();
  assert.equal(f.capture.hidden, true); assert.equal(f.place.hidden, true); assert.equal(f.status.hidden, true);
  assert.equal(f.calls.length, 1);
  f.c.close(); f.click(f.tiles[0]);
  f.answer(1, { status: 'pending', data: null }); await tick();
  assert.equal(f.status.textContent, 'Datos de la fotografía pendientes.');
  assert.equal(f.capture.hidden, true); assert.equal(f.image.getAttribute('src'), photo());
  assert.equal(f.calls.length, 2);
});

test('wrong-photo and malformed metadata envelopes never leak captions or place requests', async t => {
  const f = fixture(t);
  for (const envelope of [null, {}, { status: 'ready', data: null }, { status: 'ready', data: record(photo('b'), { location: { latitude: 1, longitude: 2 } }) }]) {
    f.click(f.tiles[0]); const count = f.calls.length; f.answer(count - 1, envelope); await tick();
    assert.equal(f.capture.textContent, ''); assert.equal(f.place.textContent, ''); assert.equal(f.calls.length, count); f.c.close();
  }
});

test('valid location triggers only private place GET and shows approximate label plus fixed attribution', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  const data = record(photo(), { location: { latitude: 0, longitude: 0, source: 'exif' } });
  f.answer(0, { status: 'ready', data }); await tick();
  assert.equal(f.place.textContent, 'Coordenadas: 0.00000°, 0.00000°');
  assert.equal(f.calls[1].url, `/api/photos/spotify/${hash('a')}.jpg/place`);
  assert.equal(f.calls[1].init.credentials, 'same-origin'); assert.equal(f.calls[1].init.cache, 'no-store');
  f.answer(1, { status: 'ready', data: { label: 'Oaxaca, México', locality: 'Oaxaca', region: 'Oaxaca', country: 'México', countryCode: 'MX', approximate: true,
    distanceKm: 1.2, source: 'geonames-offline', attribution: 'GeoNames · CC BY 4.0', attributionUrl: 'javascript:alert(1)' } }); await tick();
  assert.equal(f.place.textContent, 'Cerca de Oaxaca, México');
  const link = f.attribution.querySelector('a');
  assert.equal(link.href, 'https://www.geonames.org/');
  assert.equal(link.textContent, 'GeoNames · CC BY 4.0'); assert.match(link.rel, /noreferrer/);
  assert.equal(data.place, null); assert.equal(f.calls.length, 2);
  link.focus();
  f.key(link, 'Tab'); assert.equal(f.w.document.activeElement, f.closeButton);
  f.key(f.closeButton, 'Tab', { shiftKey: true }); assert.equal(f.w.document.activeElement, link);
});

test('place pending/no-location/unavailable/HTTP errors keep coordinates, not invented names', async t => {
  const f = fixture(t);
  for (const result of ['pending', 'no-location', 'unavailable', 'error', 'reject', 'bad-label']) {
    f.click(f.tiles[0]); let count = f.calls.length;
    f.answer(count - 1, { status: 'ready', data: record(photo(), { location: { latitude: -33.865, longitude: 151.2094, source: 'exif' } }) }); await tick();
    const pending = f.calls.at(-1);
    if (result === 'reject') pending.reject(new Error('offline'));
    else if (result === 'error') pending.resolve(response({}, 503));
    else if (result === 'bad-label') pending.resolve(response({ status: 'ready', data: { label: '', approximate: true, source: 'geonames-offline' } }));
    else pending.resolve(response({ status: result, data: null }));
    await tick();
    assert.equal(f.place.textContent, 'Coordenadas: -33.86500°, 151.20940°');
    assert.equal(f.attribution.hidden, true); assert.equal(f.c.isOpen(), true); f.c.close();
  }
});

test('safe textContent renders place labels as text without interpreting HTML', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  f.answer(0, { status: 'ready', data: record(photo(), { location: { latitude: 1, longitude: 2 } }) }); await tick();
  const label = '<img src=x onerror=alert(1)> <script>bad()</script>';
  f.answer(1, { status: 'ready', data: { label, approximate: true, source: 'geonames-offline' } }); await tick();
  assert.equal(f.place.textContent, 'Cerca de ' + label);
  assert.equal(f.place.querySelectorAll('img, script').length, 0);
  assert.equal(f.modal.querySelectorAll('img').length, 1);
});

test('metadata failures do not block full image and no public fallback is requested', async t => {
  const f = fixture(t);
  for (const mode of ['500', 'network', 'malformed-json', 'oversized', 'redirect']) {
    f.click(f.tiles[0]); const call = f.calls.at(-1);
    if (mode === 'network') call.reject(new Error('offline'));
    else if (mode === 'malformed-json') call.resolve({ ...response({}), text: async () => '{bad' });
    else if (mode === 'oversized') call.resolve(response({}, 200, { 'content-length': '16385' }));
    else if (mode === 'redirect') call.resolve({ ...response({}), redirected: true });
    else call.resolve(response({}, 500));
    await tick(); assert.equal(f.c.isOpen(), true); assert.equal(f.image.getAttribute('src'), photo());
    assert.equal(f.capture.hidden, true); assert.equal(f.status.hidden, true); f.c.close();
  }
  assert.equal(f.calls.length, 5);
});

test('metadata and place 401/403 clear the viewer and notify authorization callback once', async t => {
  for (const statusCode of [401, 403]) for (const endpoint of ['metadata', 'place']) {
    const f = fixture(t); f.click(f.tiles[0]);
    if (endpoint === 'place') {
      f.answer(0, { status: 'ready', data: record(photo(), { location: { latitude: 1, longitude: 2 } }) }); await tick();
    }
    f.answer(f.calls.length - 1, { error: 'forbidden' }, statusCode); await tick();
    assert.equal(f.c.isOpen(), false); assert.equal(f.image.hasAttribute('src'), false);
    assert.equal(f.capture.textContent, ''); assert.equal(f.place.textContent, '');
    assert.deepEqual(f.expired, [statusCode]);
    assert.equal(f.calls.at(-1).init.signal.aborted, true, 'in-flight request aborted; completed requests need no cancellation');
    f.click(f.tiles[1]); assert.equal(f.c.isOpen(), false, 'expired attach stays locked');
  }
});

test('rapid selections abort prior metadata, ignore stale completion and preserve new photo', async t => {
  const f = fixture(t); f.click(f.tiles[0]); f.click(f.tiles[1]);
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.calls[1].init.signal.aborted, false);
  f.answer(0, { status: 'ready', data: record(photo(), { location: { latitude: 1, longitude: 2 } }) }); await tick();
  assert.equal(f.capture.textContent, ''); assert.equal(f.calls.length, 2);
  f.answer(1, { status: 'ready', data: record(photo('b'), { capture: { value: '2025-01-01', precision: 'date', utcOffsetMinutes: null } }) }); await tick();
  assert.match(f.capture.textContent, /1 de enero de 2025/); assert.equal(f.image.getAttribute('src'), photo('b'));
});

test('stale unauthorized metadata cannot close a newer selection', async t => {
  const f = fixture(t); f.click(f.tiles[0]); f.click(f.tiles[1]);
  f.answer(0, {}, 401); await tick();
  assert.equal(f.c.isOpen(), true); assert.equal(f.image.getAttribute('src'), photo('b')); assert.deepEqual(f.expired, []);
});

test('rapid selection cancels in-flight place and ignores stale labels after close', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  f.answer(0, { status: 'ready', data: record(photo(), { location: { latitude: 1, longitude: 2 } }) }); await tick();
  const placeRequest = f.calls[1]; f.click(f.tiles[1]);
  assert.equal(placeRequest.init.signal.aborted, true);
  placeRequest.resolve(response({ status: 'ready', data: { label: 'Old location', approximate: true, source: 'geonames-offline' } })); await tick();
  assert.equal(f.place.textContent, ''); assert.equal(f.image.getAttribute('src'), photo('b'));
  const last = f.calls[2]; f.c.close(); last.resolve(response({ status: 'ready', data: record(photo('b')) })); await tick();
  assert.equal(f.capture.textContent, ''); assert.equal(f.image.hasAttribute('src'), false);
});

test('request timeout includes hung fetch and clears timer after close; no album polling', async t => {
  const f = fixture(t), timers = new Map(); let id = 0;
  f.w.setTimeout = (fn, ms) => { timers.set(++id, { fn, ms }); return id; };
  f.w.clearTimeout = n => timers.delete(n);
  f.click(f.tiles[0]);
  assert.equal(timers.size, 1); const timeout = Array.from(timers.values())[0];
  assert.ok(timeout.ms >= 1000 && timeout.ms <= 15000);
  timeout.fn(); await tick();
  assert.equal(f.calls[0].init.signal.aborted, true); assert.equal(timers.size, 0);
  assert.equal(f.c.isOpen(), true); assert.equal(f.calls.length, 1);
  f.c.close(); f.click(f.tiles[1]); assert.equal(timers.size, 1);
  f.c.close(); assert.equal(timers.size, 0);
});

test('bounded body stream is cancelled on overflow and metadata failure leaves image open', async t => {
  const f = fixture(t); f.w.TextEncoder = TextEncoder; f.w.TextDecoder = TextDecoder;
  let cancelled = 0, reads = 0;
  f.click(f.tiles[0]);
  f.calls[0].resolve({ ...response({}), body: { getReader: () => ({ read: async () => { reads++; return { done: false, value: new Uint8Array(16385) }; }, cancel: () => { cancelled++; } }) } });
  await tick();
  assert.equal(reads, 1); assert.equal(cancelled, 1); assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.c.isOpen(), true); assert.equal(f.image.getAttribute('src'), photo());
});

test('close cancels response streaming and stale body cannot reappear', async t => {
  const f = fixture(t); f.w.TextDecoder = TextDecoder;
  const chunk = deferred(); let cancelled = 0;
  f.click(f.tiles[0]);
  f.calls[0].resolve({ ...response({}), body: { getReader: () => ({ read: () => chunk.promise, cancel: () => { cancelled++; } }) } });
  await tick(); f.c.close();
  assert.equal(cancelled, 1); assert.equal(f.calls[0].init.signal.aborted, true);
  chunk.resolve({ done: false, value: new TextEncoder().encode(JSON.stringify({ status: 'ready', data: record() })) }); await tick();
  assert.equal(f.capture.textContent, ''); assert.equal(f.c.isOpen(), false);
});

test('successful streamed metadata and text-body size bounds work without new dependencies', async t => {
  const f = fixture(t); f.w.TextDecoder = TextDecoder;
  const bytes = new TextEncoder().encode(JSON.stringify({ status: 'ready', data: record() })); let index = 0;
  f.click(f.tiles[0]);
  f.calls[0].resolve({ ...response({}), body: { getReader: () => ({ read: async () => index++ ? { done: true } : { done: false, value: bytes }, cancel() {} }) } });
  await tick(); assert.match(f.capture.textContent, /julio/);
  f.c.close(); f.click(f.tiles[0]);
  f.calls[1].resolve({ ...response({}), text: async () => 'x'.repeat(16385) }); await tick();
  assert.equal(f.capture.textContent, ''); assert.equal(f.calls[1].init.signal.aborted, true);
});

test('timeout also covers stalled response body consumption', async t => {
  const f = fixture(t), timers = new Map(); let id = 0;
  f.w.setTimeout = (fn, ms) => { timers.set(++id, { fn, ms }); return id; }; f.w.clearTimeout = n => timers.delete(n);
  f.click(f.tiles[0]); const body = deferred();
  f.calls[0].resolve({ ...response({}), text: () => body.promise }); await tick();
  Array.from(timers.values())[0].fn(); await tick();
  assert.equal(f.calls[0].init.signal.aborted, true); assert.equal(timers.size, 0);
  body.resolve(JSON.stringify({ status: 'ready', data: record() })); await tick();
  assert.equal(f.capture.textContent, ''); assert.equal(f.c.isOpen(), true);
});

test('destroy/pagehide cancel requests, remove modal and delegated listeners, restore original accessibility', async t => {
  for (const mode of ['destroy', 'pagehide']) {
    const f = fixture(t);
    f.click(f.tiles[0]);
    if (mode === 'destroy') f.c.destroy(); else f.w.dispatchEvent(new f.w.Event('pagehide'));
    assert.equal(f.c.isOpen(), false); assert.equal(f.calls[0].init.signal.aborted, true);
    assert.equal(f.w.document.querySelector('.origami-photo-viewer'), null);
    assert.equal(f.image.hasAttribute('src'), false);
    assert.equal(f.tiles[0].getAttribute('role'), null); assert.equal(f.tiles[0].getAttribute('tabindex'), null);
    assert.equal(f.g[0].getAttribute('tabindex'), null);
    f.click(f.tiles[1]); f.key(f.tiles[1], 'Enter'); assert.equal(f.calls.length, 1);
    f.answer(0, { status: 'ready', data: record() }); await tick(); assert.equal(f.capture.textContent, '');
    f.c.destroy(); f.c.close();
  }
});

test('image error is readable and never tries alternative/public URLs', t => {
  const f = fixture(t); f.click(f.tiles[0]);
  f.image.dispatchEvent(new f.w.Event('error'));
  assert.equal(f.status.textContent, 'No se pudo mostrar la fotografía.');
  assert.equal(f.image.getAttribute('src'), photo()); assert.equal(f.calls.length, 1);
});

test('server-generated Cerca de label is preserved without repeating the approximation prefix', async t => {
  const f = fixture(t); f.click(f.tiles[0]);
  const data = record(photo(), { location: { latitude: 1, longitude: 2 } });
  f.answer(0, { status: 'ready', data }); await tick();
  f.answer(1, { status: 'ready', data: { label: 'Cerca de Oaxaca, Oaxaca, México', approximate: true, source: 'geonames-offline' } }); await tick();
  assert.equal(f.place.textContent, 'Cerca de Oaxaca, Oaxaca, México');
  assert.equal(data.place, null);
});


test('Origami photos reuse the exact private viewer, but folding faces cannot open', t => {
  const f = fixture(t);
  const pane = f.w.document.createElement('div'); pane.className = 'origami-photo';
  f.g[0].appendChild(pane); f.fill(pane, photo('e', 'instagram'));
  f.g.trigger('st-image-ready');
  assert.equal(pane.getAttribute('role'), 'button');
  assert.equal(pane.getAttribute('tabindex'), '0');
  f.click(pane); assert.equal(f.c.isOpen(), true);
  assert.equal(f.image.getAttribute('src'), photo('e', 'instagram'));
  assert.equal(f.calls[0].url, `/api/photos/instagram/${hash('e')}.jpg/metadata`);
  f.c.close();
  f.g.addClass('origami-transitioning'); f.g.trigger('st-image-ready');
  assert.equal(pane.getAttribute('aria-disabled'), 'true');
  f.click(pane); assert.equal(f.c.isOpen(), false);
  f.g.removeClass('origami-transitioning'); f.g.trigger('st-animate-after');
  f.key(pane, 'Enter'); assert.equal(f.c.isOpen(), true);
  f.c.close();
  const face = f.w.document.createElement('div'); face.className = 'origami-fold__face';
  f.g[0].appendChild(face); f.fill(face, photo('f'));
  f.click(face); assert.equal(f.c.isOpen(), false);
});

test('effect photo opens its exact authorized path and outgoing/transitions cannot activate', t => {
  const f = fixture(t); const card = f.w.document.createElement('div'); card.className = 'effect-card';
  const tile = f.w.document.createElement('div'); tile.className = 'effect-photo'; card.append(tile); f.g[0].append(card);
  f.fill(tile, photo('a','instagram')); f.g.trigger('st-image-ready');
  f.click(tile); assert.equal(f.c.isOpen(), true);
  assert.equal(f.image.getAttribute('src'), photo('a','instagram')); f.c.close();
  f.g.addClass('effect-transitioning'); f.click(tile); assert.equal(f.c.isOpen(), false); f.g.removeClass('effect-transitioning');
  card.classList.add('effect-outgoing'); f.click(tile); assert.equal(f.c.isOpen(), false);
  card.classList.remove('effect-outgoing'); f.key(tile, 'Enter'); assert.equal(f.c.isOpen(), true);
});
