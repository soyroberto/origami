const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');

const ROOT = path.resolve(__dirname, '..');
const INTERVAL = 1000;
const TRANSITION = 80;
const LOAD_TIMEOUT = 4000;
const FINISH_TIMEOUT = TRANSITION + 100;
const EFFECTS = ['kenburns', 'panels', 'floating', 'classic', 'cube', 'scrapbook', 'mobile', 'wall', 'vintage', 'tiles'];
const MAX_VISIBLE = {kenburns: 1, panels: 4, floating: 3, classic: 1, cube: 1, scrapbook: 3, mobile: 5, wall: 12, vintage: 5, tiles: 6};
const source = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const photos = (count, directory = 'effects') =>
  Array.from({length: count}, (_, index) => `photos/${directory}/photo-${index}.jpg`);

// Only scalar snapshots are retained by this spy, never cards or item objects.
function descriptorSpy(maxVisible) {
  const calls = {create: 0, layout: 0, transition: 0, settle: 0, destroy: 0};
  const state = {calls, lastLayout: null, lastTransition: null, lastSettle: null};
  const descriptor = {
    create(context) {
      calls.create++;
      state.duration = context.duration;
      return {
        maxVisible,
        layout(items) {
          calls.layout++;
          state.lastLayout = {
            urls: Array.from(items, item => item.url),
            width: context.gallery.clientWidth,
            height: context.gallery.clientHeight
          };
        },
        transition(change) {
          calls.transition++;
          state.lastTransition = {
            outgoing: change.outgoing.url, incoming: change.incoming.url,
            index: change.index, urls: Array.from(change.items, item => item.url),
            reduced: change.reduced,
            outgoingAttached: change.outgoing.card.parentElement === context.gallery,
            incomingAttached: change.incoming.card.parentElement === context.gallery,
            outgoingInert: change.outgoing.card.hasAttribute('inert'),
            outgoingHidden: change.outgoing.card.getAttribute('aria-hidden')
          };
        },
        settle(items) { calls.settle++; state.lastSettle = Array.from(items, item => item.url); },
        destroy() { calls.destroy++; }
      };
    }
  };
  return {descriptor, state};
}

function fixture(t, count = 20, options = {}) {
  const dom = new JSDOM('<!doctype html><body><main><div class="gallery"></div></main></body>', {
    url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  w.eval(source('jquery-1.8.3.js'));
  const $ = w.jQuery, gallery = $('.gallery'), element = gallery[0];
  const effect = options.effect || 'panels', maxVisible = MAX_VISIBLE[effect];
  const spy = descriptorSpy(maxVisible);
  let hidden = false, nextTimer = 0, maximumInFlight = 0, closed = false;
  let width = 1200, height = 800;
  const timers = new Map(), requests = [], inFlight = new Set(), events = [];
  const resizeListeners = new Set(), observers = [], mediaQueries = [], maps = [];
  const motion = {matches: !!options.reducedMotion, media: '(prefers-reduced-motion: reduce)'};
  Object.defineProperty(w.document, 'hidden', {configurable: true, get: () => hidden});
  Object.defineProperty(element, 'clientWidth', {configurable: true, get: () => width});
  Object.defineProperty(element, 'clientHeight', {configurable: true, get: () => height});
  element.getBoundingClientRect = () => ({x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, width, height});
  w.setTimeout = (fn, ms) => { timers.set(++nextTimer, {fn, ms}); return nextTimer; };
  w.clearTimeout = id => timers.delete(id);
  w.matchMedia = query => { mediaQueries.push(query); return motion; };
  w.Image = class {
    constructor() {
      this.naturalWidth = 1600; this.naturalHeight = 900;
      this.onload = null; this.onerror = null; this._src = '';
    }
    set src(value) {
      this._src = value;
      if (!value) { inFlight.delete(this); return; }
      this.url = value;
      requests.push(this); inFlight.add(this);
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
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class {
    constructor(callback) {
      this.native = new NativeObserver(callback); this.connected = false;
      observers.push(this);
    }
    observe(...args) { this.connected = true; this.native.observe(...args); }
    disconnect() { this.connected = false; this.native.disconnect(); }
    takeRecords() { return this.native.takeRecords(); }
  };
  if (options.trackMaps) {
    const NativeMap = w.Map;
    w.Map = class extends NativeMap {
      constructor(...args) { super(...args); maps.push(this); }
    };
  }
  w.Math.random = () => 0.999999;
  w.eval(source('album-queue.js'));
  w.eval(source('beta/photo-effects.js'));
  if (options.real) w.eval(source(`beta/effects/${effect}.js`));
  for (const name of ['st-image-ready', 'st-initial-ready', 'st-animate-before', 'st-animate',
    'st-animate-after', 'st-galleryrestart', 'st-preload-cancelled', 'st-layout-updated']) {
    gallery.on(name, () => events.push(name));
  }
  function pause(kind, value, notify = true) {
    if (kind === 'document hidden') {
      hidden = value;
      if (notify) $(w.document).trigger('visibilitychange');
    } else {
      const node = kind.startsWith('ancestor') ? element.parentElement : element;
      if (kind.endsWith('hidden')) node.hidden = value;
      else if (value) node.setAttribute('inert', '');
      else node.removeAttribute('inert');
    }
  }
  if (options.initialPause) pause(options.initialPause, true, false);
  const images = options.images || photos(count);
  const api = w.OrigamiEffects.attach({
    window: w, gallery: options.domGallery ? element : gallery, images, effect,
    descriptor: options.real ? undefined : spy.descriptor,
    intervalMs: INTERVAL, transitionMs: TRANSITION, loadTimeoutMs: LOAD_TIMEOUT
  });
  function runTimer(ms) {
    const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms);
    assert.ok(entry, `expected a controlled ${ms}ms timer`);
    timers.delete(entry[0]); entry[1].fn();
  }
  function load(request) {
    assert.equal(typeof request.onload, 'function', 'request must still have its load callback');
    inFlight.delete(request); request.onload();
  }
  function ready() {
    // Completing a slot can start the next one, so drain rather than take one snapshot.
    for (let guard = 0; guard < 32; guard++) {
      const request = requests.find(candidate => typeof candidate.onload === 'function');
      if (!request) return;
      load(request);
    }
    assert.fail('preload pump did not become idle after thirty-two completions');
  }
  function close() {
    if (closed) return;
    closed = true; api.destroy(); dom.window.close();
  }
  t.after(close);
  return {
    dom, w, $, gallery, element, source: images, api, effect, maxVisible, spy: spy.state,
    timers, requests, inFlight, events, resizeListeners, observers, mediaQueries, motion, maps,
    cards: () => Array.from(element.querySelectorAll('.effect-card')),
    nominalTimers: () => [...timers.values()].filter(timer => timer.ms === INTERVAL),
    maxInFlight: () => maximumInFlight,
    load, ready, runTimer, pause, close,
    fail(request) {
      assert.equal(typeof request.onerror, 'function');
      inFlight.delete(request); request.onerror();
    },
    tick() { runTimer(INTERVAL); },
    finish() { if (api.stats().animating) runTimer(FINISH_TIMEOUT); },
    update(next) { gallery.trigger('st-photos-update', [next]); },
    resize(nextWidth = width, nextHeight = height) {
      width = nextWidth; height = nextHeight;
      w.dispatchEvent(new w.Event('resize'));
    }
  };
}

const visible = f => Array.from(f.api.stats().visibleURLs);
const occurrences = (f, event) => f.events.filter(value => value === event).length;
const callbacks = f => f.requests.filter(request => request.onload).map(request => [request.onload, request.onerror]);
const invokeLate = pairs => pairs.forEach(([load, error]) => { load(); error(); });
async function mutations() { await Promise.resolve(); await Promise.resolve(); }

function assertPhotos(f) {
  const state = f.api.stats(), urls = visible(f), cards = f.cards();
  assert.equal(new Set(urls).size, urls.length, 'visible URLs must be unique');
  assert.equal(state.photoCount, urls.length);
  assert.ok(urls.length <= f.maxVisible);
  assert.ok(cards.length <= f.maxVisible + 1, 'at most one outgoing card may coexist with visible cards');
  assert.equal(cards.length, urls.length + (state.animating ? 1 : 0));
  const current = cards.filter(card => !card.classList.contains('effect-outgoing'));
  assert.deepEqual(current.map(card => f.$(card.firstElementChild).data('st-photo-url')).sort(), urls.slice().sort());
  const painted = [];
  for (const card of cards) {
    assert.equal(card.children.length, 1);
    const photo = card.firstElementChild, tile = f.$(photo), url = tile.data('st-photo-url');
    assert.ok(photo.classList.contains('effect-photo'));
    assert.ok(photo.style.backgroundImage.includes(url), 'only successfully preloaded images may be painted');
    assert.equal(tile.data('st-natural-width'), 1600);
    assert.equal(tile.data('st-natural-height'), 900);
    assert.ok(tile.data('st-image-request'));
    assert.equal(tile.data('st-image-request'), tile.data('st-image-loaded-request'));
    painted.push(url);
  }
  assert.equal(new Set(painted).size, painted.length, 'incoming and outgoing cards must also have distinct URLs');
  return urls;
}

function playbackHandlers(f, node) {
  return Object.values(f.$._data(node, 'events') || {}).flat()
    .filter(handler => /^photoEffects\d+$/.test(handler.namespace));
}

// Instrument strategy-owned Maps, without changing plugin code or requiring GC.
function retainedDetachedNodes(maps) {
  const detached = new Set(), visited = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (value.nodeType) { if (!value.isConnected) detached.add(value); return; }
    if (Array.isArray(value)) value.forEach(visit);
    else if (Object.prototype.toString.call(value) === '[object Map]') {
      value.forEach((entry, key) => { visit(key); visit(entry); });
    } else for (const key of Object.keys(value)) visit(value[key]);
  }
  maps.forEach(visit);
  return detached;
}

function cachedPhotoNodes(f) {
  return Object.values(f.$.cache).map(entry => entry.handle && entry.handle.elem)
    .filter(node => node && node.nodeType === 1 && node.classList.contains('effect-photo'));
}

test('UMD exposes CommonJS APIs without a DOM and registers all ten browser descriptors', t => {
  for (const file of ['beta/photo-effects.js', ...EFFECTS.map(effect => `beta/effects/${effect}.js`)]) {
    const context = {module: {exports: {}}};
    vm.runInNewContext(source(file), context, {filename: file});
    assert.equal(typeof context.module.exports[file === 'beta/photo-effects.js' ? 'attach' : 'create'], 'function');
    assert.equal(context.OrigamiEffects, undefined);
    assert.equal(context.OrigamiEffectStyles, undefined);
  }
  const f = fixture(t, 0, {domGallery: true});
  for (const effect of EFFECTS) wEval(effect);
  function wEval(effect) { f.w.eval(source(`beta/effects/${effect}.js`)); }
  assert.deepEqual(Object.keys(f.w.OrigamiEffectStyles).sort(), EFFECTS.slice().sort());
  assert.equal(typeof f.w.OrigamiEffects.attach, 'function');
  assert.equal(f.requests.length, 0);
});

test('panels reserves four initial slots atomically, preloads at most two and then replaces one per frame', t => {
  const f = fixture(t, 443);
  assert.equal(f.gallery.data('shiftingtiles-playback'), f.api);
  assert.equal(typeof f.api.frame, 'function');
  assert.equal(typeof f.api.destroy, 'function');
  assert.equal(f.api.stats().style, 'panels');
  assert.deepEqual(f.mediaQueries, ['(prefers-reduced-motion: reduce)']);
  assert.equal(f.spy.calls.create, 1);
  assert.equal(f.spy.duration, TRANSITION);
  assert.equal(f.requests.length, 2);
  assert.equal(f.api.stats().pendingLoads, 2);
  assert.equal(f.api.stats().reservedCount, 4);
  assert.equal(f.api.stats().seenCount, 0);
  assert.equal(f.api.stats().loading, true);
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.element.style.visibility, 'hidden');
  assert.equal(f.api.frame(), false);
  assert.throws(() => f.w.OrigamiEffects.attach({window: f.w, gallery: f.element,
    effect: 'panels', descriptor: descriptorSpy(4).descriptor}), /already mounted/);
  for (const index of [1, 0, 3]) {
    f.load(f.requests[index]);
    assert.equal(f.cards().length, 0, 'no partial initial DOM is published');
    assert.equal(f.api.stats().seenCount, 0, 'loaded siblings are not committed early');
    assert.equal(f.api.stats().reservedCount, 4);
    assert.equal(f.events.length, 0);
    assert.ok(f.api.stats().pendingLoads <= 2);
  }
  assert.equal(f.requests.length, 4);
  assert.equal(f.api.stats().pendingLoads, 1);
  f.load(f.requests[2]);
  const before = assertPhotos(f);
  assert.equal(before.length, 4);
  assert.equal(f.api.stats().seenCount, 4);
  assert.equal(f.api.stats().reservedCount, 0);
  assert.equal(f.api.stats().pendingLoads, 0);
  assert.equal(f.api.stats().loading, false);
  assert.equal(f.element.style.visibility, '');
  assert.equal(occurrences(f, 'st-image-ready'), 4);
  assert.equal(occurrences(f, 'st-initial-ready'), 1);
  assert.equal(f.spy.calls.layout, 1);
  assert.equal(f.spy.calls.settle, 1);
  assert.equal(f.nominalTimers().length, 1);
  const start = f.requests.length;
  f.tick();
  assert.equal(f.requests.length, start + 1);
  assert.equal(f.api.stats().pendingLoads, 1);
  assert.equal(f.api.stats().reservedCount, 1);
  assert.deepEqual(assertPhotos(f), before);
  for (let attempt = 0; attempt < 5; attempt++) assert.equal(f.api.frame(), false);
  f.ready();
  const after = assertPhotos(f);
  assert.equal(after.filter(url => !before.includes(url)).length, 1);
  assert.equal(f.cards().length, 5);
  assert.equal(f.api.stats().animating, true);
  assert.equal(f.api.frame(), false);
  assert.equal(f.spy.calls.transition, 1);
  assert.equal(f.spy.lastTransition.index, 0);
  assert.equal(f.spy.lastTransition.outgoing, before[0]);
  assert.equal(f.spy.lastTransition.incoming, after[0]);
  assert.equal(f.spy.lastTransition.reduced, false);
  assert.equal(f.spy.lastTransition.outgoingAttached, true);
  assert.equal(f.spy.lastTransition.incomingAttached, true);
  assert.equal(f.spy.lastTransition.outgoingInert, true);
  assert.equal(f.spy.lastTransition.outgoingHidden, 'true');
  assert.equal(f.nominalTimers().length, 0);
  f.finish();
  assertPhotos(f);
  assert.equal(f.cards().length, 4);
  assert.equal(f.api.stats().animating, false);
  assert.equal(f.spy.calls.settle, 2);
  assert.equal(occurrences(f, 'st-animate-before'), 1);
  assert.equal(occurrences(f, 'st-animate'), 1);
  assert.equal(occurrences(f, 'st-animate-after'), 1);
  assert.equal(f.nominalTimers().length, 1);
  assert.equal(f.maxInFlight(), 2);
  assert.equal(f.inFlight.size, 0);
});

for (const effect of ['panels', 'classic', 'mobile', 'wall', 'vintage', 'tiles']) {
  test(`${effect}: one photo remains static through automatic and manual frames`, t => {
    const f = fixture(t, 1, {effect});
    assert.equal(f.requests.length, 1);
    f.ready();
    const initial = assertPhotos(f);
    for (let index = 0; index < 12; index++) {
      assert.equal(f.api.frame(), false);
      if (f.nominalTimers().length) f.tick();
      assert.deepEqual(assertPhotos(f), initial);
      assert.equal(f.api.stats().animating, false);
      assert.equal(f.api.stats().loading, false);
    }
    assert.equal(f.requests.length, 1);
    assert.equal(f.api.stats().seenCount, 1);
    assert.equal(f.api.stats().cycle, 1);
    assert.equal(f.spy.calls.transition, 0);
    assert.equal(occurrences(f, 'st-animate-before'), 0);
  });

  for (const size of [2, 3, 5, 443]) {
    test(`${effect}: ${size} photos complete two cycles without visible or within-cycle repetition`, t => {
      const f = fixture(t, size, {effect});
      const capacity = Math.min(MAX_VISIBLE[effect], size - 1);
      assert.equal(f.requests.length, Math.min(2, capacity));
      assert.equal(f.api.stats().reservedCount, capacity);
      f.ready();
      assert.equal(assertPhotos(f).length, capacity);
      let cycle = f.api.stats().cycle, seen = new Set(visible(f)), completed = 0;
      for (let index = 0; index < size * 3 && completed < 2; index++) {
        const before = visible(f), start = f.requests.length;
        assert.equal(f.api.frame(), true, 'a small album or odd tail must not starve');
        const state = f.api.stats();
        if (state.cycle !== cycle) {
          assert.equal(state.cycle, cycle + 1);
          assert.equal(seen.size, size, 'every photo must be committed before a cycle restarts');
          completed++; cycle = state.cycle; seen = new Set();
        }
        const batch = f.requests.slice(start);
        assert.equal(batch.length, 1, 'every noninitial frame reserves one photo');
        assert.equal(state.reservedCount, 1);
        assert.equal(state.pendingLoads, 1);
        assert.equal(state.seenCount, seen.size, 'reserve is not commit');
        assert.deepEqual(visible(f), before);
        assert.ok(!before.includes(batch[0].url), 'never reserve a visible/outgoing URL');
        assert.ok(!seen.has(batch[0].url), 'never repeat within the current cycle');
        assert.ok(f.source.includes(batch[0].url));
        seen.add(batch[0].url);
        f.ready();
        assert.equal(assertPhotos(f).length, capacity);
        assert.equal(f.api.stats().seenCount, seen.size);
        assert.equal(f.api.stats().reservedCount, 0);
        f.finish();
        assertPhotos(f);
        assert.equal(f.nominalTimers().length, 1);
      }
      assert.equal(completed, 2);
      assert.equal(occurrences(f, 'st-galleryrestart'), 2);
      assert.ok(f.maxInFlight() <= 2);
    });
  }
}

for (const phase of ['initial', 'replacement']) {
  for (const failure of ['onerror', 'timeout', 'zero dimensions']) {
    test(`${failure} during ${phase} cancels atomically and ignores late load/error callbacks`, t => {
      const f = fixture(t, 12);
      if (phase === 'replacement') { f.ready(); f.api.frame(); }
      const before = visible(f), seen = f.api.stats().seenCount;
      if (phase === 'initial') f.load(f.requests[0]);
      const late = callbacks(f), pendingRequests = f.requests.filter(request => request.onload);
      const failed = pendingRequests[0], requestCount = f.requests.length;
      if (failure === 'timeout') f.runTimer(LOAD_TIMEOUT);
      else if (failure === 'onerror') f.fail(failed);
      else { failed.naturalWidth = 0; f.load(failed); }
      assert.deepEqual(assertPhotos(f), before);
      assert.equal(f.api.stats().seenCount, seen);
      assert.equal(f.api.stats().reservedCount, 0);
      assert.equal(f.api.stats().failedCount, failure === 'timeout' ? 0 : 1);
      assert.equal(f.api.stats().pendingLoads, 0);
      assert.equal(f.api.stats().loading, false);
      assert.equal(f.api.stats().animating, false);
      assert.equal(f.inFlight.size, 0);
      for (const request of f.requests) {
        assert.equal(request.src, '');
        assert.equal(request.onload, null);
        assert.equal(request.onerror, null);
      }
      const events = f.events.length;
      invokeLate(late);
      assert.equal(f.events.length, events);
      assert.equal(f.requests.length, requestCount);
      assert.deepEqual(assertPhotos(f), before);
      assert.equal(f.nominalTimers().length, 1);
      if (phase === 'initial') {
        assert.equal(f.element.style.visibility, 'hidden');
        assert.equal(occurrences(f, 'st-initial-ready'), 0);
      }
      f.tick();
      const retryStart = requestCount;
      f.ready();
      const retry = f.requests.slice(retryStart);
      if (failure !== 'timeout') assert.ok(retry.every(request => request.url !== failed.url));
      if (phase === 'initial') assert.ok(retry.some(request => request.url === f.requests[0].url),
        'successful but uncommitted siblings must be released for retry');
      assert.equal(assertPhotos(f).length, 4);
      f.finish();
    });
  }
}

test('a partially broken small album reduces the initial fill rather than starving', t => {
  const f = fixture(t, 5);
  f.fail(f.requests[0]);
  f.tick(); f.fail(f.requests.at(-1));
  f.tick();
  assert.equal(f.api.stats().failedCount, 2);
  assert.equal(f.api.stats().reservedCount, 3);
  f.ready();
  assert.equal(assertPhotos(f).length, 3);
  assert.equal(f.api.stats().seenCount, 3);
  assert.equal(f.element.style.visibility, '');
});

test('a refresh preserves history and a pending URL which still belongs to the album', t => {
  const f = fixture(t, 12);
  f.ready(); f.api.frame();
  const before = visible(f), pending = f.requests.at(-1), count = f.requests.length;
  f.update(f.source.slice().reverse().concat('photos/effects/new.jpg'));
  assert.equal(f.requests.length, count);
  assert.equal(f.api.stats().seenCount, 4);
  assert.equal(f.api.stats().reservedCount, 1);
  assert.deepEqual(visible(f), before);
  f.load(pending);
  assert.equal(f.api.stats().seenCount, 5);
  assertPhotos(f); f.finish();
});

test('withdrawing a pending URL releases its reservation and discards its callbacks', t => {
  const f = fixture(t, 12);
  f.ready(); f.api.frame();
  const before = visible(f), request = f.requests.at(-1), late = callbacks(f);
  const next = f.source.filter(url => url !== request.url);
  f.update(next);
  assert.equal(f.api.stats().albumSize, next.length);
  assert.equal(f.api.stats().loading, false);
  assert.equal(f.api.stats().reservedCount, 0);
  invokeLate(late);
  assert.deepEqual(assertPhotos(f), before);
  const start = f.requests.length;
  f.tick(); f.ready();
  assert.ok(f.requests.slice(start).every(candidate => next.includes(candidate.url)));
  assertPhotos(f); f.finish();
});

test('withdrawing a URL present only in the outgoing transition removes it immediately', t => {
  const f = fixture(t, 12);
  f.ready();
  const removed = visible(f)[0], outgoing = f.cards()[0];
  f.api.frame(); f.ready();
  assert.equal(f.api.stats().animating, true);
  assert.equal(visible(f).includes(removed), false);
  assert.equal(outgoing.isConnected, true);
  f.update(f.source.filter(url => url !== removed));
  assert.equal(f.api.stats().animating, false);
  assert.equal(outgoing.isConnected, false);
  assert.ok(f.cards().every(card => !card.firstElementChild.style.backgroundImage.includes(removed)));
  assert.equal(f.nominalTimers().length, 1);
  assert.equal(f.timers.size, 1);
  assertPhotos(f);
});

for (const phase of ['initial', 'idle', 'pending', 'active']) {
  test(`an all-foreign manifest resets ${phase} state and rejects the old generation`, t => {
    const f = fixture(t, 12);
    if (phase !== 'initial') f.ready();
    if (phase === 'pending' || phase === 'active') f.api.frame();
    if (phase === 'active') f.ready();
    const oldCards = f.cards(), late = callbacks(f), staleTimers = [...f.timers.values()].map(timer => timer.fn);
    const replacement = photos(6, 'foreign');
    f.update(replacement);
    assert.equal(f.api.stats().albumSize, replacement.length);
    assert.equal(f.api.stats().cycle, 1);
    assert.equal(f.api.stats().seenCount, 0);
    assert.equal(f.api.stats().reservedCount, 4);
    assert.equal(f.api.stats().pendingLoads, 2);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.cards().length, 0);
    assert.ok(oldCards.every(card => !card.isConnected));
    assert.equal(f.element.style.visibility, 'hidden');
    const count = f.requests.length;
    invokeLate(late); staleTimers.forEach(callback => callback());
    assert.equal(f.requests.length, count);
    assert.equal(f.cards().length, 0);
    f.ready();
    assert.ok(assertPhotos(f).every(url => replacement.includes(url)));
    assert.equal(occurrences(f, 'st-initial-ready'), phase === 'initial' ? 1 : 2);
    assert.equal(f.nominalTimers().length, 1);
  });

  test(`an empty manifest clears ${phase} work and can later accept a singleton`, t => {
    const f = fixture(t, 12);
    if (phase !== 'initial') f.ready();
    if (phase === 'pending' || phase === 'active') f.api.frame();
    if (phase === 'active') f.ready();
    const late = callbacks(f), staleTimers = [...f.timers.values()].map(timer => timer.fn);
    const count = f.requests.length;
    f.update([]);
    invokeLate(late); staleTimers.forEach(callback => callback());
    assert.equal(f.requests.length, count);
    assert.equal(f.api.frame(), false);
    assert.equal(f.api.stats().albumSize, 0);
    assert.equal(f.api.stats().photoCount, 0);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.api.stats().pendingLoads, 0);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.inFlight.size, 0);
    assertPhotos(f);
    f.update(['photos/foreign/only.jpg']); f.ready();
    assert.deepEqual(assertPhotos(f), ['photos/foreign/only.jpg']);
  });

  test(`destroy during ${phase} removes listeners, observers, timers and all late work`, async t => {
    const f = fixture(t);
    if (phase !== 'initial') f.ready();
    if (phase === 'pending' || phase === 'active') f.api.frame();
    if (phase === 'active') f.ready();
    const late = callbacks(f), staleTimers = [...f.timers.values()].map(timer => timer.fn);
    assert.ok(playbackHandlers(f, f.element).length > 0);
    assert.ok(playbackHandlers(f, f.w.document).length > 0);
    assert.equal(f.resizeListeners.size, 1);
    assert.ok(f.observers.some(observer => observer.connected));
    f.api.destroy(); f.api.destroy();
    const count = f.requests.length, eventCount = f.events.length;
    assert.equal(f.spy.calls.destroy, 1);
    assert.equal(f.gallery.data('shiftingtiles-playback'), undefined);
    assert.equal(playbackHandlers(f, f.element).length, 0);
    assert.equal(playbackHandlers(f, f.w.document).length, 0);
    assert.equal(f.resizeListeners.size, 0);
    assert.ok(f.observers.every(observer => !observer.connected));
    invokeLate(late); staleTimers.forEach(callback => callback());
    f.update(f.source); f.pause('document hidden', true); f.pause('document hidden', false);
    f.pause('gallery hidden', true); f.pause('gallery hidden', false);
    f.pause('ancestor inert', true); f.pause('ancestor inert', false);
    f.resize(); await mutations();
    assert.equal(f.api.frame(), false);
    assert.equal(f.requests.length, count);
    assert.equal(f.events.length, eventCount);
    assert.equal(f.api.stats().reservedCount, 0);
    assert.equal(f.api.stats().loading, false);
    assert.equal(f.api.stats().animating, false);
    assert.equal(f.api.stats().pendingLoads, 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.inFlight.size, 0);
    assertPhotos(f);
    assert.equal(f.gallery.hasClass('photo-effects'), false);
    assert.equal(f.gallery.hasClass('effect-transitioning'), false);
    assert.equal(f.element.style.getPropertyValue('--effect-transition-duration'), '');
  });
}

for (const kind of ['document hidden', 'gallery hidden', 'gallery inert', 'ancestor hidden', 'ancestor inert']) {
  test(`${kind} at attach suppresses all loads and timers until resumed`, async t => {
    const f = fixture(t, 12, {initialPause: kind});
    await mutations();
    assert.equal(f.api.stats().paused, true);
    assert.equal(f.requests.length, 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.api.frame(), false);
    f.pause(kind, false); await mutations();
    assert.equal(f.requests.length, 2);
    f.ready();
    assert.equal(assertPhotos(f).length, 4);
    assert.equal(f.nominalTimers().length, 1);
  });
}

for (const kind of ['document hidden', 'gallery hidden', 'ancestor inert']) {
  for (const phase of ['initial', 'idle', 'pending', 'active']) {
    test(`${kind} during ${phase} cancels work, rejects stale callbacks and resumes once`, async t => {
      const f = fixture(t, 12);
      if (phase !== 'initial') f.ready();
      if (phase === 'pending' || phase === 'active') f.api.frame();
      if (phase === 'active') f.ready();
      const late = callbacks(f), staleTimers = [...f.timers.values()].map(timer => timer.fn);
      const before = visible(f);
      f.pause(kind, true); await mutations();
      const count = f.requests.length;
      assert.equal(f.api.stats().paused, true);
      assert.equal(f.api.stats().loading, false);
      assert.equal(f.api.stats().animating, false);
      assert.equal(f.api.stats().reservedCount, 0);
      assert.equal(f.timers.size, 0);
      assert.equal(f.inFlight.size, 0);
      invokeLate(late); staleTimers.forEach(callback => callback());
      assert.equal(f.api.frame(), false);
      assert.equal(f.requests.length, count);
      assert.deepEqual(assertPhotos(f), before);
      f.pause(kind, false); await mutations();
      assert.equal(f.api.stats().paused, false);
      if (phase === 'initial') {
        assert.equal(f.requests.length, count + 2);
        f.ready();
      } else assert.equal(f.requests.length, count, 'resume must not immediately advance an already visible album');
      assert.equal(f.nominalTimers().length, 1);
      f.tick(); f.ready(); f.finish();
      assertPhotos(f);
      assert.equal(f.nominalTimers().length, 1);
    });
  }
}

for (const kind of ['document hidden', 'gallery hidden', 'gallery inert']) {
  test(`${kind}: an initial load callback must not pump extra images before pause notification`, t => {
    const f = fixture(t, 12);
    const count = f.requests.length;
    // Simulate the load task winning the race with visibilitychange/MutationObserver.
    f.pause(kind, true, false);
    assert.equal(f.api.stats().paused, true);
    f.load(f.requests[0]);
    assert.equal(f.requests.length, count, 'a paused initial transaction must not launch its third image');
    assert.equal(f.cards().length, 0);
    assert.equal(f.api.stats().seenCount, 0);
  });
}

for (const effect of ['panels', 'classic', 'mobile', 'wall', 'vintage', 'tiles']) {
  test(`${effect}: reduced motion commits and settles without strategy transitions or a finish timer`, t => {
    const f = fixture(t, 20, {effect, reducedMotion: true});
    f.ready();
    for (let index = 0; index < 6; index++) {
      f.tick(); f.ready();
      assertPhotos(f);
      assert.equal(f.api.stats().animating, false);
      assert.equal(f.gallery.hasClass('effect-transitioning'), false);
      assert.equal(f.cards().some(card => card.classList.contains('effect-outgoing')), false);
      assert.equal(f.nominalTimers().length, 1);
      assert.equal(f.timers.size, 1);
    }
    assert.equal(f.spy.calls.transition, 0);
    assert.equal(f.spy.calls.settle, 7);
    assert.equal(occurrences(f, 'st-animate-before'), 6);
    assert.equal(occurrences(f, 'st-animate-after'), 6);
    assert.equal(occurrences(f, 'st-animate'), 0);
  });

  test(`${effect}: resize finishes the transition and recalculates layout at the final dimensions`, t => {
    const f = fixture(t, 20, {effect});
    f.ready();
    const outgoing = f.cards()[0];
    f.api.frame(); f.ready();
    assert.equal(f.api.stats().animating, true);
    const layoutCount = f.spy.calls.layout, settleCount = f.spy.calls.settle;
    const fallback = [...f.timers.values()].find(timer => timer.ms === FINISH_TIMEOUT).fn;
    f.resize(640, 960);
    assert.equal(f.api.stats().animating, false);
    assert.equal(outgoing.isConnected, false);
    assert.equal(f.spy.calls.layout, layoutCount + 1);
    assert.equal(f.spy.calls.settle, settleCount + 1);
    assert.equal(f.spy.lastLayout.width, 640);
    assert.equal(f.spy.lastLayout.height, 960);
    assert.deepEqual(f.spy.lastLayout.urls, visible(f));
    assert.equal(occurrences(f, 'st-layout-updated'), 1);
    assert.equal(occurrences(f, 'st-animate-after'), 1);
    assert.equal(f.timers.size, 1);
    fallback();
    assert.equal(occurrences(f, 'st-animate-after'), 1);
    assert.equal(f.nominalTimers().length, 1);
    assertPhotos(f);
  });
}

for (const effect of EFFECTS) {
  test(`real ${effect}: 200 replacements stay bounded and release all retired strategy-owned DOM`, t => {
    const f = fixture(t, 443, {effect, real: true, trackMaps: true});
    f.ready();
    assert.equal(assertPhotos(f).length, MAX_VISIBLE[effect]);
    assert.ok(f.maps.length > 0, 'real strategy Map ownership must actually be observed');
    for (let index = 0; index < 200; index++) {
      const before = visible(f), start = f.requests.length;
      assert.equal(f.api.frame(), true);
      assert.equal(f.requests.length, start + 1);
      assert.ok(!before.includes(f.requests.at(-1).url));
      f.ready();
      assertPhotos(f);
      assert.equal(f.cards().length, MAX_VISIBLE[effect] + 1);
      f.finish();
      assert.equal(f.cards().length, MAX_VISIBLE[effect]);
      assert.equal(retainedDetachedNodes(f.maps).size, 0, `retired DOM retained after replacement ${index + 1}`);
    }
    assertPhotos(f);
    f.resize(540, 960);
    assertPhotos(f);
    f.update([]);
    assert.equal(f.api.stats().photoCount, 0);
    assert.equal(f.cards().length, 0);
    assert.equal(retainedDetachedNodes(f.maps).size, 0, 'an empty manifest must release strategy-owned retired DOM immediately');
    f.update(photos(20, 'restored'));
    f.ready();
    assert.equal(assertPhotos(f).length, MAX_VISIBLE[effect]);
    const currentCards = f.cards();
    f.api.destroy();
    assert.ok(currentCards.every(card => !card.isConnected));
    assert.equal(retainedDetachedNodes(f.maps).size, 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.cards().length, 0);
  });
}

test('200 replacements also release retired photo DOM from jQuery listener/data ownership', t => {
  const f = fixture(t, 443);
  // A consumer may bind per-photo handlers in response to the public ready event.
  // jQuery 1.8 stores handle.elem in its global cache; native Element.remove alone
  // cannot clean that cache and therefore keeps the entire retired card alive.
  f.gallery.on('st-image-ready.retentionProbe', '.effect-photo', function () {
    f.$(this).on('click.retentionProbe', function () {});
  });
  f.ready();
  assert.equal(cachedPhotoNodes(f).length, 4, 'the retention probe must observe actual jQuery-owned nodes');
  for (let index = 0; index < 200; index++) {
    assert.equal(f.api.frame(), true);
    f.ready(); f.finish();
    assertPhotos(f);
  }
  const detached = cachedPhotoNodes(f).filter(node => !node.isConnected);
  assert.equal(detached.length, 0, 'retired cards must not remain reachable through jQuery.cache handle.elem');
  f.api.destroy();
  assert.equal(cachedPhotoNodes(f).length, 0, 'destroy must release the remaining jQuery-owned photos too');
});
