const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const INTERVAL = 1000;
const TRANSITION = 80;
const LOAD_TIMEOUT = 4000;
const FINISH_TIMEOUT = TRANSITION + 180;

function photos(count) {
  return Array.from({length: count}, (_, index) => `photos/origami/photo-${index}.jpg`);
}

function fixture(t, count = 20, options = {}) {
  const dom = new JSDOM('<!doctype html><body><main><div class="gallery"></div></main></body>', {
    url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(ROOT, 'jquery-1.8.3.js'), 'utf8'));
  const $ = w.jQuery, gallery = $('.gallery'), element = gallery[0];
  let hidden = !!options.hidden, nextTimer = 0, maximumInFlight = 0, closed = false;
  const timers = new Map(), requests = [], inFlight = new Set(), events = [];
  const resizeListeners = new Set(), observers = [], mediaQueries = [];
  const motion = {matches: !!options.reducedMotion, media: '(prefers-reduced-motion: reduce)'};
  Object.defineProperty(w.document, 'hidden', {configurable: true, get: () => hidden});
  Object.defineProperty(element, 'clientWidth', {configurable: true, value: 1200});
  Object.defineProperty(element, 'clientHeight', {configurable: true, value: 800});
  w.setTimeout = (fn, ms) => { timers.set(++nextTimer, {fn, ms}); return nextTimer; };
  w.clearTimeout = id => timers.delete(id);
  w.matchMedia = query => { mediaQueries.push(query); return motion; };
  w.Image = class {
    constructor() { this.naturalWidth = 1600; this.naturalHeight = 900; this._src = ''; }
    set src(value) {
      this._src = value;
      if (!value) { inFlight.delete(this); return; }
      this.url = value;
      requests.push(this);
      inFlight.add(this);
      maximumInFlight = Math.max(maximumInFlight, inFlight.size);
    }
    get src() { return this._src; }
  };
  const addEventListener = w.addEventListener.bind(w);
  const removeEventListener = w.removeEventListener.bind(w);
  w.addEventListener = (type, listener, ...rest) => {
    if (type === 'resize') resizeListeners.add(listener);
    return addEventListener(type, listener, ...rest);
  };
  w.removeEventListener = (type, listener, ...rest) => {
    if (type === 'resize') resizeListeners.delete(listener);
    return removeEventListener(type, listener, ...rest);
  };
  const NativeMutationObserver = w.MutationObserver;
  w.MutationObserver = class {
    constructor(callback) {
      this.native = new NativeMutationObserver(callback);
      this.connected = false;
      observers.push(this);
    }
    observe(...args) { this.connected = true; this.native.observe(...args); }
    disconnect() { this.connected = false; this.native.disconnect(); }
    takeRecords() { return this.native.takeRecords(); }
  };
  w.Math.random = () => 0.999999;
  w.eval(fs.readFileSync(path.join(ROOT, 'album-queue.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'beta/origami-gallery.js'), 'utf8'));
  for (const name of ['st-image-ready', 'st-initial-ready', 'st-animate-before', 'st-animate',
    'st-animate-after', 'st-galleryrestart', 'st-preload-cancelled']) {
    gallery.on(name, () => events.push(name));
  }
  const source = photos(count);
  const api = w.OrigamiGallery.attach({
    window: w, gallery, images: source,
    intervalMs: INTERVAL, transitionMs: TRANSITION, loadTimeoutMs: LOAD_TIMEOUT
  });
  function runTimer(ms) {
    const item = [...timers.entries()].find(([, timer]) => timer.ms === ms);
    assert.ok(item, `expected a controlled ${ms}ms timer`);
    timers.delete(item[0]);
    item[1].fn();
  }
  function load(request) {
    assert.equal(typeof request.onload, 'function', 'request must still have an onload callback');
    inFlight.delete(request);
    request.onload();
  }
  function close() {
    if (closed) return;
    closed = true;
    api.destroy();
    dom.window.close();
  }
  t.after(close);
  return {
    dom, w, $, gallery, element, source, api, timers, requests, events, inFlight,
    resizeListeners, observers, mediaQueries, motion,
    maxInFlight: () => maximumInFlight,
    panes: () => gallery.children('.origami-pane'),
    folds: () => gallery.children('.origami-fold'),
    nominalTimers: () => [...timers.values()].filter(timer => timer.ms === INTERVAL),
    load,
    fail(request) {
      assert.equal(typeof request.onerror, 'function');
      inFlight.delete(request);
      request.onerror();
    },
    ready() { requests.slice().forEach(request => { if (request.onload) load(request); }); },
    runTimer,
    tick() { runTimer(INTERVAL); },
    finish() { if (api.stats().animating) runTimer(FINISH_TIMEOUT); },
    hide(value) { hidden = value; $(w.document).trigger('visibilitychange'); },
    update(images) { gallery.trigger('st-photos-update', [images]); },
    close
  };
}

function visible(f) { return Array.from(f.api.stats().visibleURLs); }

function assertPhotos(f) {
  const urls = visible(f);
  const rendered = Array.from(f.gallery.find('.origami-pane > .origami-photo').toArray());
  assert.equal(new Set(urls).size, urls.length, 'visible URLs must be unique');
  assert.equal(f.api.stats().photoCount, urls.length);
  assert.equal(f.panes().length, urls.length);
  assert.deepEqual(rendered.map(image => f.$(image).data('st-photo-url')).sort(), urls.slice().sort());
  for (const image of rendered) {
    const tile = f.$(image), url = tile.data('st-photo-url');
    assert.ok(image.style.backgroundImage.includes(url), 'a revealed pane must have its loaded photo');
    assert.equal(tile.data('st-natural-width'), 1600);
    assert.equal(tile.data('st-natural-height'), 900);
    assert.equal(tile.data('st-image-request'), tile.data('st-image-loaded-request'));
    assert.ok(tile.data('st-image-request'), 'loaded request metadata must be present');
  }
  return urls;
}

function playbackHandlers(f, node) {
  const events = f.$._data(node, 'events') || {};
  return Object.values(events).flat().filter(handler => /^origamiFolds\d+$/.test(handler.namespace));
}

async function mutations() {
  await Promise.resolve();
  await Promise.resolve();
}

test('attach registers the real controller and loads just one initial photo, even for 443 URLs', t => {
  const f = fixture(t, 443);
  assert.equal(f.gallery.data('shiftingtiles-playback'), f.api);
  assert.equal(typeof f.api.frame, 'function');
  assert.equal(typeof f.api.destroy, 'function');
  assert.equal(f.api.stats().style, 'origami');
  assert.deepEqual(f.mediaQueries, ['(prefers-reduced-motion: reduce)']);
  assert.equal(f.requests.length, 1);
  assert.equal(f.panes().length, 0);
  assert.equal(f.element.style.visibility, 'hidden');
  assert.equal(f.api.stats().seenCount, 0);
  assert.equal(f.api.stats().reservedCount, 1);
  assert.equal(f.api.stats().loading, true);
  f.ready();
  assert.equal(assertPhotos(f).length, 1);
  assert.equal(f.api.stats().seenCount, 1);
  assert.equal(f.api.stats().reservedCount, 0);
  assert.equal(f.api.stats().loading, false);
  assert.equal(f.element.style.visibility, '');
  assert.equal(f.nominalTimers().length, 1);
  assert.equal(f.events.filter(event => event === 'st-initial-ready').length, 1);
  assert.throws(() => f.w.OrigamiGallery.attach({window: f.w, gallery: f.element, images: f.source}),
    /already mounted/);
});

test('fold topology follows 1 -> 2 -> 3 -> 4 -> 3 -> 2 -> 1 repeatedly with at most two preloads', t => {
  const f = fixture(t, 40);
  f.ready();
  const counts = [assertPhotos(f).length];
  for (let index = 0; index < 12; index++) {
    const before = visible(f), start = f.requests.length;
    assert.equal(f.api.frame(), true);
    const batch = f.requests.slice(start);
    assert.ok(batch.length >= 1 && batch.length <= 2);
    assert.ok(batch.every(request => !before.includes(request.url)), 'never preload an already visible URL');
    assert.equal(f.nominalTimers().length, 0);
    for (let attempt = 0; attempt < 5; attempt++) assert.equal(f.api.frame(), false);
    assert.equal(f.requests.length, start + batch.length, 'a pending batch cannot be overlapped');
    f.ready();
    counts.push(assertPhotos(f).length);
    assert.equal(f.api.stats().animating, true);
    assert.ok(f.folds().length > 0);
    assert.equal(f.api.frame(), false, 'an active fold cannot be overlapped');
    f.finish();
    assert.equal(f.folds().length, 0);
    assert.equal(f.nominalTimers().length, 1);
  }
  assert.deepEqual(counts, [1, 2, 3, 4, 3, 2, 1, 2, 3, 4, 3, 2, 1]);
  assert.equal(f.maxInFlight(), 2);
  assert.equal(f.inFlight.size, 0);
});

test('a two-photo split waits for both preloads before changing DOM, history or animation', t => {
  const f = fixture(t);
  f.ready();
  const before = visible(f), eventCount = f.events.length;
  const seen = f.api.stats().seenCount, start = f.requests.length;
  f.tick();
  const batch = f.requests.slice(start);
  assert.equal(batch.length, 2);
  f.load(batch[1]);
  assert.deepEqual(assertPhotos(f), before);
  assert.equal(f.events.length, eventCount);
  assert.equal(f.api.stats().seenCount, seen);
  assert.equal(f.api.stats().reservedCount, 2);
  assert.equal(f.folds().length, 0);
  assert.equal(f.api.stats().loading, true);
  f.load(batch[0]);
  assert.equal(assertPhotos(f).length, 2);
  assert.equal(f.api.stats().seenCount, seen + 2);
  assert.equal(f.api.stats().reservedCount, 0);
  assert.equal(f.api.stats().loading, false);
  assert.equal(f.api.stats().animating, true);
  assert.equal(f.events.filter(event => event === 'st-animate-before').length, 1);
  assert.equal(f.events.filter(event => event === 'st-animate').length, 1);
  f.finish();
  assert.equal(f.events.filter(event => event === 'st-animate-after').length, 1);
});

for (const size of [5, 11, 443]) {
  test(`${size}-photo odd album completes two whole cycles without visible or within-cycle repeats`, t => {
    const f = fixture(t, size);
    f.ready();
    let cycle = f.api.stats().cycle, seen = new Set(visible(f)), completed = 0;
    for (let index = 0; index < size * 5 && completed < 2; index++) {
      const before = visible(f), start = f.requests.length;
      assert.equal(f.api.frame(), true, 'an odd tail must not stall playback');
      const nextCycle = f.api.stats().cycle;
      if (nextCycle !== cycle) {
        assert.equal(nextCycle, cycle + 1);
        assert.equal(seen.size, size, 'every album URL must be shown before restarting');
        completed++;
        cycle = nextCycle;
        seen = new Set();
      }
      const batch = f.requests.slice(start);
      assert.ok(batch.length >= 1 && batch.length <= 2);
      for (const request of batch) {
        assert.ok(f.source.includes(request.url));
        assert.equal(before.includes(request.url), false, 'incoming photos must not duplicate outgoing/visible photos');
        assert.equal(seen.has(request.url), false, 'no URL may repeat before its whole album cycle finishes');
        seen.add(request.url);
        f.load(request);
      }
      assertPhotos(f);
      f.finish();
      assert.equal(f.nominalTimers().length, 1);
    }
    assert.equal(completed, 2);
    assert.ok(f.maxInFlight() <= 2);
  });
}

for (const size of [2, 3]) {
  test(`${size}-photo album falls back to one incoming photo without getting stuck or duplicating`, t => {
    const f = fixture(t, size);
    f.ready();
    const history = new Set(visible(f));
    let sawSingleFallback = false;
    for (let index = 0; index < 18; index++) {
      const before = visible(f), oldStep = f.api.stats().step, start = f.requests.length;
      assert.equal(f.api.frame(), true);
      const batch = f.requests.slice(start);
      if (batch.length === 1) sawSingleFallback = true;
      assert.ok(batch.every(request => !before.includes(request.url)));
      batch.forEach(request => history.add(request.url));
      f.ready();
      const after = assertPhotos(f);
      assert.ok(after.length >= 1 && after.length < size);
      if (batch.length === 1 && oldStep < 3) {
        assert.equal(after.length, before.length, 'single fallback preserves the current topology');
        assert.equal(f.api.stats().step, oldStep, 'single fallback must not advance an impossible split');
      }
      f.finish();
    }
    assert.equal(sawSingleFallback, true);
    assert.equal(history.size, size);
    assert.ok(f.api.stats().cycle > 1);
  });
}

for (const failure of ['onerror', 'timeout', 'zero dimensions']) {
  test(`${failure} cancels a partial split without exposing blank panes or accepting late callbacks`, t => {
    const f = fixture(t, 12);
    f.ready();
    const before = visible(f), seen = f.api.stats().seenCount, start = f.requests.length;
    f.api.frame();
    const [first, second] = f.requests.slice(start);
    const staleLoad = second.onload, staleError = second.onerror;
    f.load(first);
    if (failure === 'timeout') f.runTimer(LOAD_TIMEOUT);
    else if (failure === 'onerror') f.fail(second);
    else { second.naturalWidth = 0; f.load(second); }
    assert.deepEqual(assertPhotos(f), before);
    assert.equal(f.api.stats().seenCount, seen);
    assert.equal(f.api.stats().failedCount, failure === 'timeout' ? 0 : 1);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.folds().length, 0);
    assert.equal(f.inFlight.size, 0);
    assert.equal(first.src, '');
    assert.equal(second.src, '');
    assert.equal(first.onload, null);
    assert.equal(second.onerror, null);
    const eventCount = f.events.length;
    staleLoad(); staleError();
    assert.deepEqual(assertPhotos(f), before);
    assert.equal(f.events.length, eventCount);
    assert.equal(f.nominalTimers().length, 1);
    f.tick();
    const retry = f.requests.slice(start + 2);
    assert.ok(retry.some(request => request.url === first.url), 'successful but uncommitted sibling is released');
    if (failure !== 'timeout') assert.ok(retry.every(request => request.url !== second.url));
    f.ready();
    assert.equal(assertPhotos(f).length, 2);
    f.finish();
  });
}

test('initial load failure stays hidden until a valid album photo is ready', t => {
  const f = fixture(t, 4);
  const failed = f.requests[0], stale = failed.onload;
  f.fail(failed);
  assert.equal(f.panes().length, 0);
  assert.equal(f.element.style.visibility, 'hidden');
  assert.equal(f.events.includes('st-initial-ready'), false);
  f.tick();
  assert.notEqual(f.requests.at(-1).url, failed.url);
  assert.ok(f.source.includes(f.requests.at(-1).url));
  stale();
  assert.equal(f.panes().length, 0);
  f.ready();
  assert.equal(assertPhotos(f).length, 1);
});

test('manifest refresh preserves history and a pending batch that still belongs to the album', t => {
  const f = fixture(t, 12);
  f.ready();
  f.api.frame();
  const startCount = f.requests.length, pending = f.requests.slice(-2), before = visible(f);
  f.update(f.source.slice().reverse().concat('photos/origami/new.jpg'));
  assert.equal(f.requests.length, startCount);
  assert.equal(f.api.stats().seenCount, 1);
  assert.equal(f.api.stats().reservedCount, 2);
  assert.deepEqual(visible(f), before);
  pending.forEach(request => f.load(request));
  assert.equal(assertPhotos(f).length, 2);
  assert.equal(f.api.stats().seenCount, 3);
});

test('removing a pending URL releases its sibling and ignores both late load/error callbacks', t => {
  const f = fixture(t, 12);
  f.ready();
  const before = visible(f);
  f.api.frame();
  const [first, removed] = f.requests.slice(-2);
  const staleLoad = removed.onload, staleError = removed.onerror;
  f.load(first);
  const next = f.source.filter(url => url !== removed.url);
  f.update(next);
  assert.equal(f.api.stats().albumSize, next.length);
  assert.equal(f.api.stats().loading, false);
  assert.equal(f.api.stats().reservedCount, 0);
  assert.equal(f.api.stats().seenCount, 1);
  staleLoad(); staleError();
  assert.deepEqual(assertPhotos(f), before);
  const start = f.requests.length;
  f.tick();
  assert.ok(f.requests.slice(start).every(request => next.includes(request.url)));
  f.ready();
  assertPhotos(f);
  assert.equal(visible(f).includes(removed.url), false);
});

test('removing a visible URL resets the album and discards callbacks from its previous generation', t => {
  const f = fixture(t, 12);
  f.ready();
  const removed = visible(f)[0];
  f.api.frame();
  const callbacks = f.requests.slice(-2).map(request => [request.onload, request.onerror]);
  const replacement = photos(6).map(url => url.replace('/origami/', '/replacement/'));
  f.update(replacement);
  assert.equal(f.api.stats().albumSize, replacement.length);
  assert.equal(f.panes().length, 0);
  assert.equal(f.folds().length, 0);
  assert.equal(f.element.style.visibility, 'hidden');
  callbacks.forEach(([load, fail]) => { load(); fail(); });
  assert.equal(f.panes().length, 0);
  assert.equal(f.api.stats().seenCount, 0);
  assert.equal(f.api.stats().reservedCount, 1);
  f.ready();
  assert.ok(assertPhotos(f).every(url => replacement.includes(url)));
  assert.equal(visible(f).includes(removed), false);
  assert.equal(f.events.filter(event => event === 'st-initial-ready').length, 2);
});

test('manifest removal also removes a withdrawn photo used only by an active outgoing fold', t => {
  const f = fixture(t, 12);
  f.ready();
  const removed = visible(f)[0];
  f.api.frame(); f.ready();
  assert.equal(f.api.stats().animating, true);
  assert.equal(visible(f).includes(removed), false, 'outgoing photo now exists only in the folding overlay');
  assert.ok(f.gallery.find('.origami-fold__surface').toArray().some(node => node.style.backgroundImage.includes(removed)));
  f.update(f.source.filter(url => url !== removed));
  assert.equal(f.gallery.find('.origami-photo, .origami-fold__surface').toArray()
    .some(node => node.style.backgroundImage.includes(removed)), false,
  'a removed manifest URL must not remain painted in an outgoing fold');
  assertPhotos(f);
});

for (const phase of ['initial', 'pending', 'active']) {
  test(`an empty manifest clears ${phase} state and cannot be reopened by stale callbacks`, t => {
    const f = fixture(t);
    if (phase !== 'initial') { f.ready(); f.api.frame(); }
    if (phase === 'active') f.ready();
    const callbacks = f.requests.filter(request => request.onload).map(request => [request.onload, request.onerror]);
    const staleTimers = [...f.timers.values()].map(timer => timer.fn);
    const count = f.requests.length;
    f.update([]);
    callbacks.forEach(([load, fail]) => { load(); fail(); });
    staleTimers.forEach(callback => callback());
    assert.equal(f.requests.length, count);
    assert.equal(f.api.frame(), false);
    assert.equal(f.api.stats().albumSize, 0);
    assert.equal(f.api.stats().photoCount, 0);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.panes().length, 0);
    assert.equal(f.folds().length, 0);
    assert.equal(f.timers.size, 0);
    f.update(['photos/replacement/only.jpg']);
    f.ready();
    assert.deepEqual(assertPhotos(f), ['photos/replacement/only.jpg']);
    assert.equal(f.nominalTimers().length, 1);
  });
}

for (const phase of ['initial', 'idle', 'pending', 'active']) {
  test(`destroy during ${phase} removes playback listeners, timers and observers without reopening`, async t => {
    const f = fixture(t);
    if (phase !== 'initial') f.ready();
    if (phase === 'pending' || phase === 'active') f.api.frame();
    if (phase === 'active') f.ready();
    const callbacks = f.requests.filter(request => request.onload).map(request => [request.onload, request.onerror]);
    const staleTimers = [...f.timers.values()].map(timer => timer.fn);
    assert.ok(playbackHandlers(f, f.element).length > 0);
    assert.ok(playbackHandlers(f, f.w.document).length > 0);
    assert.equal(f.resizeListeners.size, 1);
    assert.ok(f.observers.some(observer => observer.connected));
    f.api.destroy(); f.api.destroy();
    const count = f.requests.length, eventCount = f.events.length;
    assert.equal(f.gallery.data('shiftingtiles-playback'), undefined);
    assert.equal(playbackHandlers(f, f.element).length, 0);
    assert.equal(playbackHandlers(f, f.w.document).length, 0);
    assert.equal(f.resizeListeners.size, 0);
    assert.ok(f.observers.every(observer => !observer.connected));
    callbacks.forEach(([load, fail]) => { load(); fail(); });
    staleTimers.forEach(callback => callback());
    f.update(f.source);
    f.hide(true); f.hide(false);
    f.w.dispatchEvent(new f.w.Event('resize'));
    f.element.hidden = true; f.element.hidden = false;
    f.element.setAttribute('inert', ''); f.element.removeAttribute('inert');
    await mutations();
    assert.equal(f.api.frame(), false);
    assert.equal(f.requests.length, count);
    assert.equal(f.events.length, eventCount);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.inFlight.size, 0);
    assert.equal(f.panes().length, 0);
    assert.equal(f.folds().length, 0);
    assert.equal(f.gallery.hasClass('origami-gallery'), false);
    assert.equal(f.gallery.hasClass('origami-transitioning'), false);
    assert.equal(f.element.style.getPropertyValue('--origami-duration'), '');
  });
}

for (const kind of ['document hidden', 'gallery hidden', 'gallery inert']) {
  test(`${kind} cancels pending work, rejects late callbacks and resumes with exactly one timer`, async t => {
    const f = fixture(t);
    f.ready();
    const before = visible(f);
    f.api.frame();
    const callbacks = f.requests.slice(-2).map(request => [request.onload, request.onerror]);
    function pause(value) {
      if (kind === 'document hidden') f.hide(value);
      else if (kind === 'gallery hidden') f.element.hidden = value;
      else if (value) f.element.setAttribute('inert', '');
      else f.element.removeAttribute('inert');
    }
    pause(true); await mutations();
    assert.equal(f.api.stats().paused, true);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.inFlight.size, 0);
    callbacks.forEach(([load, fail]) => { load(); fail(); });
    assert.deepEqual(assertPhotos(f), before);
    assert.equal(f.api.frame(), false);
    pause(false); await mutations();
    assert.equal(f.api.stats().paused, false);
    assert.equal(f.nominalTimers().length, 1);
    f.tick(); f.ready();
    assert.equal(assertPhotos(f).length, 2);
    f.finish();
    assert.equal(f.nominalTimers().length, 1);
  });
}

test('a hidden initial gallery does not load or schedule until the document becomes visible', t => {
  const f = fixture(t, 10, {hidden: true});
  assert.equal(f.requests.length, 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.api.frame(), false);
  f.hide(false);
  assert.equal(f.requests.length, 1);
  f.ready();
  assert.equal(assertPhotos(f).length, 1);
  assert.equal(f.nominalTimers().length, 1);
});

test('hiding during an active fold removes overlays and resumes without another transition', t => {
  const f = fixture(t);
  f.ready(); f.api.frame(); f.ready();
  const after = visible(f), count = f.requests.length;
  assert.equal(f.api.stats().animating, true);
  f.hide(true);
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.folds().length, 0);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(assertPhotos(f), after);
  f.hide(false);
  assert.equal(f.requests.length, count);
  assert.equal(f.nominalTimers().length, 1);
});

test('removing ancestor inert resumes playback after a scheduled frame was suppressed', async t => {
  const f = fixture(t);
  f.ready();
  const ancestor = f.element.parentElement, count = f.requests.length;
  ancestor.setAttribute('inert', '');
  await mutations();
  assert.equal(f.api.stats().paused, true);
  assert.equal(f.api.frame(), false);
  // If the ancestor mutation did not cancel the old hold timer, let it expire while paused.
  if (f.nominalTimers().length) f.tick();
  assert.equal(f.requests.length, count);
  assert.equal(f.timers.size, 0);
  ancestor.removeAttribute('inert');
  await mutations();
  assert.equal(f.api.stats().paused, false);
  assert.equal(f.nominalTimers().length, 1, 'removing ancestor inert must wake the paused playback');
  f.tick(); f.ready();
  assert.equal(assertPhotos(f).length, 2);
});

test('reduced motion keeps bounded photo topology and lifecycle events but creates no folding overlays', t => {
  const f = fixture(t, 20, {reducedMotion: true});
  f.ready();
  const counts = [assertPhotos(f).length];
  for (let index = 0; index < 6; index++) {
    f.tick(); f.ready();
    counts.push(assertPhotos(f).length);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.folds().length, 0);
    assert.equal(f.gallery.hasClass('origami-transitioning'), false);
    assert.equal(f.nominalTimers().length, 1);
    assert.equal(f.timers.size, 1, 'no transition fallback timer under reduced motion');
  }
  assert.deepEqual(counts, [1, 2, 3, 4, 3, 2, 1]);
  assert.equal(f.events.filter(event => event === 'st-animate-before').length, 6);
  assert.equal(f.events.filter(event => event === 'st-animate-after').length, 6);
  assert.equal(f.events.includes('st-animate'), false);
  assert.ok(f.maxInFlight() <= 2);
});

test('normal-motion folds are inert and resize finishes the fold without overlapping timers', t => {
  const f = fixture(t);
  f.ready(); f.api.frame(); f.ready();
  assert.equal(f.motion.matches, false);
  assert.equal(f.api.stats().animating, true);
  assert.equal(f.nominalTimers().length, 0);
  f.folds().each(function () {
    assert.equal(this.getAttribute('aria-hidden'), 'true');
    assert.equal(this.hasAttribute('inert'), true);
    assert.equal(this.querySelectorAll('.origami-fold__face').length, 2);
  });
  f.w.dispatchEvent(new f.w.Event('resize'));
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.folds().length, 0);
  assert.equal(f.gallery.hasClass('origami-transitioning'), false);
  assert.equal(f.nominalTimers().length, 1);
  assert.equal(f.timers.size, 1);
  assert.equal(assertPhotos(f).length, 2);
});

test('200 Origami frames release jQuery-owned photo handlers and detached DOM', t => {
  const f = fixture(t, 443, {reducedMotion: true});
  const connect = () => f.gallery.find('.origami-photo').each(function () {f.$(this).on('unit-photo-event', () => {});});
  f.ready(); connect();
  f.gallery.on('st-image-ready.unit-cache', connect);
  for (let i = 0; i < 200; i++) {assert.equal(f.api.frame(), true); f.ready();}
  const detached = Object.values(f.$.cache).filter(entry => entry.handle && entry.handle.elem && entry.handle.elem.matches?.('.origami-photo') && !entry.handle.elem.isConnected);
  assert.equal(detached.length, 0);
  f.api.destroy();
  const retained = Object.values(f.$.cache).filter(entry => entry.handle && entry.handle.elem && entry.handle.elem.matches?.('.origami-photo'));
  assert.equal(retained.length, 0);
});
