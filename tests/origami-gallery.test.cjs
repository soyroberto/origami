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
  const resizeListeners = new Set(), motionListeners = new Set(), observers = [], mediaQueries = [];
  const motion = {matches: !!options.reducedMotion, media: '(prefers-reduced-motion: reduce)'};
  let stageWidth = options.width || 1200, stageHeight = options.height || 800;
  const transition = options.transitionMs || TRANSITION;
  if (options.legacyMotion) {
    motion.addListener = listener => motionListeners.add(listener);
    motion.removeListener = listener => motionListeners.delete(listener);
  } else {
    motion.addEventListener = (type, listener) => { assert.equal(type, 'change'); motionListeners.add(listener); };
    motion.removeEventListener = (type, listener) => { assert.equal(type, 'change'); motionListeners.delete(listener); };
  }
  Object.defineProperty(w.document, 'hidden', {configurable: true, get: () => hidden});
  Object.defineProperty(element, 'clientWidth', {configurable: true, get: () => stageWidth});
  Object.defineProperty(element, 'clientHeight', {configurable: true, get: () => stageHeight});
  w.setTimeout = (fn, ms) => { timers.set(++nextTimer, {fn, ms}); return nextTimer; };
  w.clearTimeout = id => timers.delete(id);
  w.matchMedia = options.noMatchMedia ? undefined : query => { mediaQueries.push(query); return motion; };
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
    intervalMs: INTERVAL, transitionMs: transition, loadTimeoutMs: LOAD_TIMEOUT,
    motionMode: options.motionMode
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
    resizeListeners, motionListeners, observers, mediaQueries, motion,
    maxInFlight: () => maximumInFlight,
    panes: () => gallery.children('.origami-pane'),
    folds: () => gallery.children('.origami-fold'),
    fades: () => gallery.children('.origami-fade'),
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
    finish() {
      if (api.stats().animating) runTimer((api.stats().effectiveMotion === 'fade' ? Math.min(transition, 400) : transition) + 180);
    },
    resize(width = stageWidth, height = stageHeight) {
      stageWidth = width; stageHeight = height;
      w.dispatchEvent(new w.Event('resize'));
    },
    changeMotion(reduced) {
      motion.matches = reduced;
      for (const listener of motionListeners) listener({matches: reduced, media: motion.media});
    },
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
  assert.equal(typeof f.api.setMotionMode, 'function');
  assert.equal(f.api.stats().style, 'origami');
  assert.equal(f.api.stats().motionMode, 'auto');
  assert.equal(f.api.stats().effectiveMotion, 'full');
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
    assert.equal(f.motionListeners.size, 1);
    assert.ok(f.observers.some(observer => observer.connected));
    f.api.destroy(); f.api.destroy();
    const count = f.requests.length, eventCount = f.events.length;
    assert.equal(f.gallery.data('shiftingtiles-playback'), undefined);
    assert.equal(playbackHandlers(f, f.element).length, 0);
    assert.equal(playbackHandlers(f, f.w.document).length, 0);
    assert.equal(f.resizeListeners.size, 0);
    assert.equal(f.motionListeners.size, 0);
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
    assert.equal(f.element.style.getPropertyValue('--origami-fade-duration'), '');
    assert.equal(f.gallery.is('.effect-motion-full, .effect-motion-none, .effect-reduced-fade'), false);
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

test('auto reduced motion uses bounded flat fades and preserves photo topology and lifecycle events', t => {
  const f = fixture(t, 20, {reducedMotion: true});
  assert.equal(f.api.stats().motionMode, 'auto');
  assert.equal(f.api.stats().effectiveMotion, 'fade');
  assert.equal(f.gallery.hasClass('effect-reduced-fade'), true);
  assert.equal(f.gallery.is('.effect-motion-full, .effect-motion-none'), false);
  f.ready();
  const counts = [assertPhotos(f).length];
  for (let index = 0; index < 6; index++) {
    const before = visible(f), outgoing = f.panes().toArray().map(pane => ({
      area: pane.style.cssText, background: pane.firstChild.style.backgroundImage
    }));
    f.tick(); f.ready();
    counts.push(assertPhotos(f).length);
    assert.equal(f.api.stats().animating, true);
    assert.equal(f.folds().length, 0);
    assert.equal(f.gallery.hasClass('origami-transitioning'), true);
    assert.ok(f.fades().length >= 1 && f.fades().length <= 2);
    assert.equal(f.api.frame(), false, 'a fade cannot overlap another frame');
    f.fades().each(function () {
      assert.equal(this.getAttribute('aria-hidden'), 'true');
      assert.equal(this.hasAttribute('inert'), true);
      assert.equal(this.classList.contains('origami-fade--closing'), true);
      assert.equal(this.querySelectorAll('.origami-photo, .origami-fold__face').length, 0,
        'decorative overlays are never eligible live photos or 3D faces');
      assert.equal(this.children.length, 1);
      assert.equal(this.firstChild.className, 'origami-fade__photo');
      assert.equal(f.$(this.firstChild).data('st-photo-url'), undefined);
      assert.ok(outgoing.some(old => old.area === this.style.cssText &&
        old.background === this.firstChild.style.backgroundImage), 'fade retains the exact outgoing area and cover image');
      assert.ok(before.some(url => this.firstChild.style.backgroundImage.includes(url)));
    });
    assert.equal(f.nominalTimers().length, 0);
    assert.equal(f.timers.size, 1, 'only the bounded fade fallback is active');
    f.finish();
    assert.equal(f.fades().length, 0);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.nominalTimers().length, 1);
    assert.equal(f.timers.size, 1);
  }
  assert.deepEqual(counts, [1, 2, 3, 4, 3, 2, 1]);
  assert.equal(f.events.filter(event => event === 'st-animate-before').length, 6);
  assert.equal(f.events.filter(event => event === 'st-animate-after').length, 6);
  assert.equal(f.events.filter(event => event === 'st-animate').length, 6);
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
  const eventCount = f.events.length, fallback = [...f.timers.keys()];
  f.resize(); f.resize();
  assert.equal(f.api.stats().animating, true, 'same-size desktop resize events must not cancel the fold');
  assert.equal(f.events.length, eventCount);
  assert.deepEqual([...f.timers.keys()], fallback);
  f.resize(800, 1200);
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
  for (let i = 0; i < 200; i++) {
    assert.equal(f.api.frame(), true); f.ready();
    assertPhotos(f);
    assert.ok(f.panes().length <= 4);
    assert.ok(f.fades().length <= 2);
    assert.ok(f.gallery.children().length <= 6);
    assert.equal(f.folds().length, 0);
    assert.equal(f.timers.size, 1);
    f.finish();
    assert.equal(f.fades().length, 0);
    assert.equal(f.nominalTimers().length, 1);
  }
  const detached = Object.values(f.$.cache).filter(entry => entry.handle && entry.handle.elem && entry.handle.elem.matches?.('.origami-photo') && !entry.handle.elem.isConnected);
  assert.equal(detached.length, 0);
  f.api.destroy();
  const retained = Object.values(f.$.cache).filter(entry => entry.handle && entry.handle.elem && entry.handle.elem.matches?.('.origami-photo'));
  assert.equal(retained.length, 0);
});

for (const reducedMotion of [false, true]) {
  test(`explicit full preserves every fold despite reduced preference ${reducedMotion}`, t => {
    const f = fixture(t, 40, {reducedMotion, motionMode: 'full'});
    assert.equal(f.api.stats().motionMode, 'full');
    assert.equal(f.api.stats().effectiveMotion, 'full');
    assert.equal(f.gallery.hasClass('effect-motion-full'), true);
    assert.equal(f.gallery.is('.effect-motion-none, .effect-reduced-fade'), false);
    f.ready();
    const counts = [assertPhotos(f).length];
    for (let i = 0; i < 6; i++) {
      f.tick(); f.ready();
      counts.push(assertPhotos(f).length);
      assert.equal(f.api.stats().animating, true);
      assert.equal(f.fades().length, 0);
      assert.ok(f.folds().length >= 1 && f.folds().length <= 2);
      f.folds().each(function () {
        assert.equal(this.classList.contains('origami-fold--closing'), true);
        assert.equal(this.querySelectorAll('.origami-fold__face').length, 2);
        assert.equal(this.querySelectorAll('.origami-fold__surface').length, 2);
      });
      f.finish();
    }
    assert.deepEqual(counts, [1, 2, 3, 4, 3, 2, 1]);
    assert.equal(f.events.filter(event => event === 'st-animate').length, 6);
  });

  test(`explicit none is immediate without overlays or animation timers under preference ${reducedMotion}`, t => {
    const f = fixture(t, 40, {reducedMotion, motionMode: 'none'});
    assert.equal(f.api.stats().motionMode, 'none');
    assert.equal(f.api.stats().effectiveMotion, 'none');
    assert.equal(f.gallery.hasClass('effect-motion-none'), true);
    assert.equal(f.gallery.is('.effect-motion-full, .effect-reduced-fade'), false);
    f.ready();
    const counts = [assertPhotos(f).length];
    for (let i = 0; i < 6; i++) {
      f.tick(); f.ready();
      counts.push(assertPhotos(f).length);
      assert.equal(f.api.stats().animating, false);
      assert.equal(f.folds().length, 0);
      assert.equal(f.fades().length, 0);
      assert.equal(f.gallery.hasClass('origami-transitioning'), false);
      assert.equal(f.timers.size, 1);
      assert.equal(f.nominalTimers().length, 1);
    }
    assert.deepEqual(counts, [1, 2, 3, 4, 3, 2, 1]);
    assert.equal(f.events.filter(event => event === 'st-animate-before').length, 6);
    assert.equal(f.events.filter(event => event === 'st-animate-after').length, 6);
    assert.equal(f.events.includes('st-animate'), false);
  });
}

function playbackState(f) {
  const state = f.api.stats();
  return {urls: visible(f), albumSize: state.albumSize, seenCount: state.seenCount,
    reservedCount: state.reservedCount, cycle: state.cycle, step: state.step, loading: state.loading};
}

for (const legacyMotion of [false, true]) {
  test(`${legacyMotion ? 'legacy' : 'modern'} media changes finish auto transitions and preserve playback state`, t => {
    const f = fixture(t, 30, {legacyMotion});
    assert.equal(f.motionListeners.size, 1);
    f.ready(); f.api.frame(); f.ready();
    const fullState = playbackState(f), fullPanes = f.panes().toArray();
    assert.equal(f.api.stats().animating, true);
    f.changeMotion(true);
    assert.equal(f.api.stats().effectiveMotion, 'fade');
    assert.equal(f.api.stats().motionMode, 'auto');
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.folds().length, 0);
    assert.deepEqual(playbackState(f), fullState);
    assert.deepEqual(f.panes().toArray(), fullPanes);
    assert.equal(f.gallery.hasClass('effect-reduced-fade'), true);
    assert.equal(f.nominalTimers().length, 1);
    f.tick(); f.ready();
    const fadeState = playbackState(f), fadePanes = f.panes().toArray();
    assert.ok(f.fades().length > 0);
    const timerIDs = [...f.timers.keys()];
    f.changeMotion(true);
    assert.equal(f.api.stats().animating, true, 'identical media notifications are no-ops');
    assert.deepEqual([...f.timers.keys()], timerIDs);
    f.changeMotion(false);
    assert.equal(f.api.stats().effectiveMotion, 'full');
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.fades().length, 0);
    assert.deepEqual(playbackState(f), fadeState);
    assert.deepEqual(f.panes().toArray(), fadePanes);
    assert.equal(f.gallery.is('.effect-motion-full, .effect-motion-none, .effect-reduced-fade'), false);
    assert.equal(f.nominalTimers().length, 1);
    f.tick(); f.ready();
    assert.ok(f.folds().length > 0);
    f.api.destroy();
    assert.equal(f.motionListeners.size, 0);
  });
}

for (const motionMode of ['full', 'none']) {
  test(`media changes do not interrupt explicit ${motionMode} or reset its source`, t => {
    const f = fixture(t, 20, {motionMode});
    f.ready(); f.api.frame(); f.ready();
    const before = playbackState(f), panes = f.panes().toArray(), timerIDs = [...f.timers.keys()];
    f.changeMotion(true); f.changeMotion(false); f.changeMotion(true);
    assert.equal(f.api.stats().motionMode, motionMode);
    assert.equal(f.api.stats().effectiveMotion, motionMode);
    assert.deepEqual(playbackState(f), before);
    assert.deepEqual(f.panes().toArray(), panes);
    assert.deepEqual([...f.timers.keys()], timerIDs);
    assert.equal(f.gallery.hasClass('effect-motion-' + motionMode), true);
    assert.equal(f.gallery.hasClass('effect-reduced-fade'), false);
    assert.equal(f.api.stats().animating, motionMode === 'full');
  });
}

test('setMotionMode finishes active transitions before changing classes without resetting queue or panes', t => {
  const f = fixture(t, 30, {reducedMotion: true});
  f.ready(); f.api.frame(); f.ready();
  const state = playbackState(f), panes = f.panes().toArray(), requests = f.requests.length;
  let modeAtFinish;
  f.gallery.on('st-animate-after.unit-mode', () => { modeAtFinish = f.api.stats().motionMode; });
  assert.equal(f.api.setMotionMode('full'), f.api);
  assert.equal(modeAtFinish, 'auto');
  assert.equal(f.api.stats().motionMode, 'full');
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.fades().length, 0);
  assert.equal(f.gallery.hasClass('effect-motion-full'), true);
  assert.deepEqual(playbackState(f), state);
  assert.deepEqual(f.panes().toArray(), panes);
  assert.equal(f.requests.length, requests);
  assert.equal(f.timers.size, 1);
  f.tick(); f.ready();
  assert.ok(f.folds().length > 0);
  const activeState = playbackState(f), activePanes = f.panes().toArray();
  f.api.setMotionMode('none');
  assert.equal(modeAtFinish, 'full');
  assert.equal(f.folds().length, 0);
  assert.equal(f.gallery.hasClass('effect-motion-none'), true);
  assert.deepEqual(playbackState(f), activeState);
  assert.deepEqual(f.panes().toArray(), activePanes);
  assert.equal(f.timers.size, 1);
  f.api.setMotionMode('auto');
  assert.equal(f.api.stats().effectiveMotion, 'fade');
  assert.equal(f.gallery.hasClass('effect-reduced-fade'), true);
  assert.equal(f.timers.size, 1);
});

test('a same-mode setter is a no-op and unknown modes normalize to auto', t => {
  const f = fixture(t, 20, {motionMode: 'unknown'});
  assert.equal(f.api.stats().motionMode, 'auto');
  f.ready(); f.api.frame(); f.ready();
  const timers = [...f.timers.keys()], events = f.events.length;
  f.api.setMotionMode('auto'); f.api.setMotionMode(undefined); f.api.setMotionMode('invalid');
  assert.equal(f.api.stats().animating, true);
  assert.deepEqual([...f.timers.keys()], timers);
  assert.equal(f.events.length, events);
});

test('setters and media changes preserve a partially loaded batch and use the current mode on activation', t => {
  const f = fixture(t, 20);
  f.ready(); f.api.frame();
  const [first, second] = f.requests.slice(-2), onload = second.onload;
  f.load(first);
  const state = playbackState(f), panes = f.panes().toArray(), count = f.requests.length;
  f.api.setMotionMode('full'); f.changeMotion(true); f.api.setMotionMode('auto');
  assert.deepEqual(playbackState(f), state);
  assert.deepEqual(f.panes().toArray(), panes);
  assert.equal(f.requests.length, count);
  assert.equal(second.onload, onload);
  assert.equal(f.api.stats().effectiveMotion, 'fade');
  assert.equal(f.timers.size, 1, 'only the existing load deadline remains');
  f.load(second);
  assert.equal(f.folds().length, 0);
  assert.equal(f.fades().length, 1);
  assert.equal(assertPhotos(f).length, 2);
  assert.equal(f.api.stats().seenCount, 3);
  f.finish();
  f.api.frame();
  const pending = playbackState(f);
  f.api.setMotionMode('none');
  assert.deepEqual(playbackState(f), pending);
  f.ready();
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.fades().length, 0);
  assert.equal(f.folds().length, 0);
  assert.equal(assertPhotos(f).length, 3);
});

for (const transitionMs of [80, 1600]) {
  test(`reduced fade is opacity-only and capped at 400ms with requested ${transitionMs}ms`, t => {
    const f = fixture(t, 20, {reducedMotion: true, transitionMs});
    f.ready(); f.api.frame(); f.ready();
    assert.equal(f.element.style.getPropertyValue('--origami-duration'), transitionMs + 'ms');
    assert.equal(f.element.style.getPropertyValue('--origami-fade-duration'), Math.min(transitionMs, 400) + 'ms');
    assert.equal([...f.timers.values()][0].ms, Math.min(transitionMs, 400) + 180);
    assert.equal(f.gallery.find('.origami-fold, .origami-fold__face, .origami-fold__surface').length, 0);
    f.fades().each(function () {
      assert.equal(this.style.transform, '');
      assert.equal(this.style.perspective, '');
      assert.equal(this.firstChild.style.transform, '');
    });
    f.finish();
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.fades().length, 0);
    assert.equal(f.nominalTimers().length, 1);
  });
}

for (const reducedMotion of [false, true]) {
  test(`animationend finishes only the current ${reducedMotion ? 'fade' : 'fold'} and emits after once`, t => {
    const f = fixture(t, 20, {reducedMotion});
    f.ready(); f.api.frame(); f.ready();
    const fallback = [...f.timers.values()][0].fn;
    const overlay = reducedMotion ? f.fades()[0] : f.folds()[0];
    const target = reducedMotion ? overlay : overlay.querySelector('.origami-fold__face--1');
    const emit = animationName => f.$(target).trigger(f.$.Event('animationend', {originalEvent: {animationName}}));
    emit('unrelated-animation');
    assert.equal(f.api.stats().animating, true);
    emit(reducedMotion ? 'origami-reduced-fade' : 'origami-fold-right');
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.events.filter(event => event === 'st-animate-after').length, 1);
    assert.equal(f.timers.size, 1);
    assert.equal(f.nominalTimers().length, 1);
    fallback();
    assert.equal(f.events.filter(event => event === 'st-animate-after').length, 1);
    f.tick(); f.ready();
    const nextTimers = [...f.timers.keys()];
    fallback();
    assert.equal(f.api.stats().animating, true, 'a cancelled old fallback must not finish a later transition');
    assert.deepEqual([...f.timers.keys()], nextTimers);
    f.finish();
  });
}

test('reduced fade blocks photo eligibility before incoming ready events, without decorative photo metadata', t => {
  const f = fixture(t, 20, {reducedMotion: true});
  f.ready();
  let ready = 0;
  f.gallery.on('st-image-ready.unit-eligibility', () => {
    ready++;
    assert.equal(f.gallery.hasClass('origami-transitioning'), true);
    assertPhotos(f);
  });
  f.api.frame(); f.ready();
  assert.equal(ready, 2);
  assert.equal(f.gallery.find('.origami-photo').length, 2);
  assert.equal(f.gallery.find('.origami-fade .origami-photo').length, 0);
  assert.equal(f.$(f.fades()[0].firstChild).data('st-image-request'), undefined);
  f.finish();
  assert.equal(f.gallery.hasClass('origami-transitioning'), false);
});

test('withdrawn manifest photos are removed from an active flat fade without changing remaining photos', t => {
  const f = fixture(t, 20, {reducedMotion: true});
  f.ready();
  const removed = visible(f)[0];
  f.api.frame(); f.ready();
  const after = visible(f), state = f.api.stats();
  assert.ok(f.fades()[0].firstChild.style.backgroundImage.includes(removed));
  f.update(f.source.filter(url => url !== removed));
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.fades().length, 0);
  assert.deepEqual(assertPhotos(f), after);
  assert.equal(f.api.stats().step, state.step);
  assert.equal(f.gallery.find('*').toArray().some(node => node.style.backgroundImage.includes(removed)), false);
  assert.equal(f.nominalTimers().length, 1);
});

test('same-size resize preserves a flat fade and real resize finishes it exactly once', t => {
  const f = fixture(t, 20, {reducedMotion: true});
  f.ready(); f.api.frame(); f.ready();
  const state = playbackState(f), timerIDs = [...f.timers.keys()], eventCount = f.events.length;
  f.resize(); f.resize();
  assert.equal(f.api.stats().animating, true);
  assert.equal(f.fades().length, 1);
  assert.deepEqual([...f.timers.keys()], timerIDs);
  assert.equal(f.events.length, eventCount);
  f.resize(1200, 801);
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.fades().length, 0);
  assert.deepEqual(playbackState(f), state);
  assert.equal(f.events.length, eventCount + 1);
  assert.equal(f.nominalTimers().length, 1);
  f.resize();
  assert.equal(f.events.length, eventCount + 1);
  assert.equal(f.timers.size, 1);
});

test('activation records the latest dimensions even when they changed during a pending preload', t => {
  const f = fixture(t);
  f.ready(); f.api.frame();
  // Simulate a layout update before its corresponding desktop resize event.
  Object.defineProperty(f.element, 'clientWidth', {configurable: true, value: 1100});
  f.ready();
  const timers = [...f.timers.keys()];
  f.w.dispatchEvent(new f.w.Event('resize'));
  assert.equal(f.api.stats().animating, true);
  assert.deepEqual([...f.timers.keys()], timers);
  Object.defineProperty(f.element, 'clientWidth', {configurable: true, value: 1000});
  f.w.dispatchEvent(new f.w.Event('resize'));
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.nominalTimers().length, 1);
});

for (const layout of [{width: 1200, height: 800}, {width: 400, height: 800}]) {
  test(`full override matches auto geometry and cover projection exactly at ${layout.width}x${layout.height}`, t => {
    const normal = fixture(t, 40, layout);
    const full = fixture(t, 40, {...layout, reducedMotion: true, motionMode: 'full'});
    const snapshot = f => ({
      panes: Array.from(f.panes().toArray()).map(pane => ({area: pane.style.cssText, url: f.$(pane.firstChild).data('st-photo-url')})),
      folds: Array.from(f.folds().toArray()).map(fold => ({classes: fold.className, area: fold.style.cssText,
        faces: Array.from(fold.children).map(face => ({classes: face.className, projection: face.firstChild.style.cssText}))}))
    });
    normal.ready(); full.ready();
    assert.deepEqual(snapshot(full), snapshot(normal));
    for (let i = 0; i < 12; i++) {
      normal.tick(); full.tick(); normal.ready(); full.ready();
      assert.deepEqual(snapshot(full), snapshot(normal));
      if (i === 0) {
        const fold = normal.folds()[0];
        assert.equal(fold.classList.contains(layout.width >= layout.height ? 'origami-fold--x' : 'origami-fold--y'), true);
        const width = layout.width - 4, height = layout.height - 4;
        const scale = Math.max(width / 1600, height / 900);
        const surface = fold.firstChild.firstChild;
        assert.equal(surface.style.backgroundSize, `${1600 * scale}px ${900 * scale}px`);
        assert.equal(surface.style.backgroundPosition, `${(width - 1600 * scale) / 2}px ${(height - 900 * scale) / 2}px`);
      }
      assertPhotos(normal); assertPhotos(full);
      normal.finish(); full.finish();
    }
  });
}

for (const legacyMotion of [false, true]) {
  for (const motionMode of ['auto', 'full', 'none']) {
    test(`destroy cleans ${motionMode} classes, variables and ${legacyMotion ? 'legacy' : 'modern'} listener including stale callbacks`, t => {
      const f = fixture(t, 20, {legacyMotion, motionMode, reducedMotion: true});
      f.ready(); f.api.frame(); f.ready();
      const mediaCallback = [...f.motionListeners][0], staleTimers = [...f.timers.values()].map(timer => timer.fn);
      f.api.destroy();
      const state = playbackState(f), eventCount = f.events.length;
      assert.equal(f.motionListeners.size, 0);
      assert.equal(f.resizeListeners.size, 0);
      assert.equal(f.timers.size, 0);
      assert.equal(f.gallery.children().length, 0);
      assert.equal(f.gallery.is('.origami-gallery, .origami-transitioning, .effect-motion-full, .effect-motion-none, .effect-reduced-fade'), false);
      assert.equal(f.element.style.getPropertyValue('--origami-duration'), '');
      assert.equal(f.element.style.getPropertyValue('--origami-fade-duration'), '');
      f.motion.matches = false; mediaCallback({matches: false});
      f.api.setMotionMode('full'); f.api.setMotionMode('none'); f.api.setMotionMode('auto');
      staleTimers.forEach(callback => callback());
      f.resize(1000, 900);
      assert.deepEqual(playbackState(f), state);
      assert.equal(f.events.length, eventCount);
      assert.equal(f.timers.size, 0);
      assert.equal(f.gallery.is('.effect-motion-full, .effect-motion-none, .effect-reduced-fade'), false);
    });
  }
}

test('missing matchMedia defaults to full auto motion and remains explicitly configurable', t => {
  const f = fixture(t, 20, {noMatchMedia: true});
  assert.equal(f.api.stats().motionMode, 'auto');
  assert.equal(f.api.stats().effectiveMotion, 'full');
  assert.equal(f.motionListeners.size, 0);
  f.ready(); f.api.frame(); f.ready();
  assert.ok(f.folds().length > 0);
  f.api.setMotionMode('none');
  assert.equal(f.folds().length, 0);
  assert.equal(f.gallery.hasClass('effect-motion-none'), true);
  f.api.destroy();
  assert.equal(f.timers.size, 0);
});

test('Origami CSS contract keeps full keyframes intact and reduced motion strictly flat and scoped', () => {
  const css = fs.readFileSync(path.join(ROOT, 'beta/origami-gallery.css'), 'utf8');
  const reduce = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduce, /\.origami-gallery:not\(\.effect-motion-full\) > \.origami-fold\s*\{\s*display: none;\s*\}/);
  assert.doesNotMatch(reduce, /(?:^|\n)\s*\.origami-fold\s*\{/);
  assert.match(css, /\.origami-gallery\.effect-motion-none > \.origami-fold,\s*\.origami-gallery\.effect-motion-none > \.origami-fade\s*\{ display: none; \}/);
  const fade = Array.from(css.matchAll(/\.origami-gallery > \.origami-fade \{([^}]+)\}/g), match => match[1]).join('\n');
  assert.match(fade, /z-index: 5;/);
  assert.match(fade, /opacity: 1;/);
  assert.match(fade, /pointer-events: none;/);
  assert.doesNotMatch(fade, /transform|perspective/);
  const decoration = css.match(/\.origami-fade__photo \{([^}]+)\}/)[1];
  assert.match(decoration, /inset: 2px;/);
  assert.match(decoration, /background-size: cover;/);
  assert.match(decoration, /background-position: center;/);
  assert.doesNotMatch(decoration, /transform|perspective/);
  assert.match(css, /animation: origami-reduced-fade var\(--origami-fade-duration, 400ms\) ease-out forwards;/);
  assert.match(css, /@keyframes origami-reduced-fade \{ from \{ opacity: 1; \} to \{ opacity: 0; \} \}/);
  for (const keyframe of [
    '@keyframes origami-fold-left { 0%, 5% { transform: rotateY(0); } 100% { transform: rotateY(90deg); } }',
    '@keyframes origami-fold-right { 0%, 10% { transform: rotateY(0); } 100% { transform: rotateY(-90deg); } }',
    '@keyframes origami-fold-top { 0%, 5% { transform: rotateX(0); } 100% { transform: rotateX(-90deg); } }',
    '@keyframes origami-fold-bottom { 0%, 10% { transform: rotateX(0); } 100% { transform: rotateX(90deg); } }',
    '@keyframes origami-fold-shade { 0% { opacity: 0; } 100% { opacity: .85; } }'
  ]) assert.ok(css.includes(keyframe), 'original folding/shading keyframes must remain unchanged');
});
