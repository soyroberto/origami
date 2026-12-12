'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/vintage.js');
const source = fs.readFileSync(path.join(__dirname, '../beta/effects/vintage.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../beta/effects/vintage.css'), 'utf8');
const scope = '.photo-effects.photo-effects--vintage';
const motion = ['vintage-entering', 'vintage-receding', 'vintage-leaving'];

function fixture(t, width = 1440, height = 900, options = {}) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--vintage host-root"></div>');
  const window = dom.window;
  const gallery = window.document.querySelector('.photo-effects');
  let size = { width, height };
  gallery.getBoundingClientRect = () => ({ ...size, left: 0, top: 0, right: size.width, bottom: size.height });
  if (options.rootSetup) options.rootSetup(gallery);
  const maps = [];
  class TrackedMap extends Map {
    constructor(...args) { super(...args); maps.push(this); }
  }
  // Instrument the actual UMD implementation, not a reimplementation or a spy.
  const browser = { OrigamiEffectStyles: {} };
  vm.runInNewContext(source, { window: browser, Map: TrackedMap });
  const effect = browser.OrigamiEffectStyles.vintage.create({ window, gallery, duration: 725 });
  let serial = 0;
  function item(photoWidth = 1600, photoHeight = 1000) {
    const card = window.document.createElement('div');
    card.className = 'effect-card host-card';
    const photo = window.document.createElement('div');
    photo.className = 'effect-photo host-photo';
    const id = ++serial;
    const url = 'https://example.invalid/vintage-' + id + '.jpg';
    photo.style.backgroundImage = 'url("' + url + '")';
    card.append(photo);
    gallery.append(card);
    return { id, url, width: photoWidth, height: photoHeight, card, photo };
  }
  t.after(() => { effect.destroy(); window.close(); });
  return { dom, window, gallery, effect, item, maps, resize: (width, height) => { size = { width, height }; } };
}

const value = (item, name) => item.card.style.getPropertyValue('--vintage-' + name);
const depth = item => Number(value(item, 'depth'));
const order = item => Number(value(item, 'order'));

// Bounds use the actual transform, including depth scale and the stage's
// perspective projection about its CSS perspective-origin (50% 50%).
function bounds(item, gallery, width, height) {
  const style = item.card.style;
  const cardWidth = parseFloat(style.width) * width / 100;
  const cardHeight = parseFloat(style.height) * height / 100;
  const centerX = parseFloat(style.left) * width / 100;
  const centerY = parseFloat(style.top) * height / 100;
  const angle = parseFloat(value(item, 'angle')) * Math.PI / 180;
  const scaleMatch = /scale\(([\d.]+)\)/.exec(value(item, 'pose'));
  assert.ok(scaleMatch, value(item, 'pose'));
  const scale = Number(scaleMatch[1]);
  const perspective = parseFloat(gallery.style.getPropertyValue('--vintage-perspective'));
  const projection = perspective / (perspective - parseFloat(value(item, 'z')));
  const projectedX = width / 2 + (centerX - width / 2) * projection;
  const projectedY = height / 2 + (centerY - height / 2) * projection;
  const extentX = (cardWidth * Math.abs(Math.cos(angle)) + cardHeight * Math.abs(Math.sin(angle))) * scale * projection;
  const extentY = (cardWidth * Math.abs(Math.sin(angle)) + cardHeight * Math.abs(Math.cos(angle))) * scale * projection;
  return {
    left: projectedX - extentX / 2, right: projectedX + extentX / 2,
    top: projectedY - extentY / 2, bottom: projectedY + extentY / 2,
    cardWidth, cardHeight, centerX, centerY, scale, projection
  };
}

function inside(item, gallery, width, height) {
  const box = bounds(item, gallery, width, height);
  Object.values(box).forEach(number => assert.ok(Number.isFinite(number), JSON.stringify(box)));
  assert.ok(box.cardWidth > 0 && box.cardHeight > 0);
  assert.ok(box.left >= -0.001 && box.top >= -0.001, JSON.stringify(box));
  assert.ok(box.right <= width + 0.001 && box.bottom <= height + 0.001, JSON.stringify(box));
  return box;
}

function retainedNodes(maps) {
  const nodes = new Set(), visited = new Set();
  function walk(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (value.nodeType) { nodes.add(value); return; }
    if (value instanceof Map) value.forEach((entry, key) => { walk(entry); walk(key); });
    else if (Array.isArray(value)) value.forEach(walk);
    else Object.values(value).forEach(walk);
  }
  maps.forEach(walk);
  return nodes;
}

function replace(f, items, index, reduced = false, callTransition = true) {
  const outgoing = items[index];
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  outgoing.card.setAttribute('inert', '');
  const incoming = f.item(index % 2 ? 1000 : 1600, index % 2 ? 1600 : 1000);
  items[index] = incoming; // Exact engine contract: same slot, one replacement.
  f.effect.layout(items);
  if (callTransition) f.effect.transition({ outgoing, incoming, index, items, reduced });
  return { outgoing, incoming };
}

function finish(f, items, outgoing) {
  // The engine owns DOM removal (and jQuery data cleanup), not the strategy.
  outgoing.card.remove();
  f.effect.settle(items);
}

test('CommonJS exports the exact lifecycle with maxVisible 5; invalid contexts are rejected', t => {
  const f = fixture(t);
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  assert.equal(f.effect.maxVisible, 5);
  assert.throws(() => descriptor.create(), TypeError);
  assert.throws(() => descriptor.create({}), TypeError);
  assert.throws(() => descriptor.create({ gallery: {} }), TypeError);
  const isolated = { module: { exports: {} } };
  vm.runInNewContext(source, isolated);
  assert.equal(typeof isolated.module.exports.create, 'function');
  assert.equal(isolated.OrigamiEffectStyles, undefined);
});

test('browser UMD registers only vintage and preserves existing descriptors', () => {
  const sibling = { create() {} };
  const browser = { OrigamiEffectStyles: { sibling } };
  vm.runInNewContext(source, { window: browser });
  assert.equal(browser.OrigamiEffectStyles.sibling, sibling);
  assert.deepEqual(Object.keys(browser.OrigamiEffectStyles).sort(), ['sibling', 'vintage']);
  const fresh = {};
  vm.runInNewContext(source, { window: fresh });
  assert.equal(typeof fresh.OrigamiEffectStyles.vintage.create, 'function');
});

test('1–5 complete prints fit their rotated, scaled and perspective-projected bounds after resize', t => {
  const f = fixture(t);
  const sizes = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 568], [844, 390], [240, 240], [160, 120], [96, 96]];
  const ratios = [[1800, 1200], [1200, 1800], [1000, 1000], [6000, 700], [700, 6000]];
  for (const [width, height] of sizes) {
    f.resize(width, height);
    for (let count = 1; count <= 5; count++) {
      for (let offset = 0; offset < ratios.length; offset++) {
        const items = Array.from({ length: count }, (_, index) => f.item(...ratios[(index + offset) % ratios.length]));
        const urls = items.map(item => item.photo.style.backgroundImage);
        f.effect.layout(items);
        items.forEach((item, index) => {
          const box = inside(item, f.gallery, width, height);
          const mat = parseFloat(value(item, 'mat'));
          const bottom = parseFloat(value(item, 'bottom'));
          const actualRatio = (box.cardWidth - 2 * mat) / (box.cardHeight - mat - bottom);
          assert.ok(Math.abs(actualRatio - item.width / item.height) < 0.001, actualRatio);
          assert.ok(bottom > mat && mat > 0, 'Thicker bottom paper border');
          assert.equal(item.photo.style.backgroundSize, 'contain');
          assert.match(item.photo.style.backgroundPosition, /^center(?: center)?$/);
          assert.equal(item.photo.style.backgroundRepeat, 'no-repeat');
          assert.equal(item.photo.style.backgroundImage, urls[index]);
          assert.equal(item.card.children.length, 1);
          assert.equal(order(item), index + 2);
          assert.equal(depth(item), count - index - 1);
          assert.ok(Math.abs(parseFloat(value(item, 'angle'))) <= 3.2);
        });
        assert.equal(f.gallery.children.length, count);
        f.effect.settle([]);
        assert.ok(f.maps.every(map => map.size === 0));
        items.forEach(item => item.card.remove());
      }
    }
  }
});

test('the geometry is a tightly overlapping central pile, not a disjoint scrapbook grid', t => {
  const f = fixture(t);
  for (const [width, height] of [[1440, 900], [390, 844], [844, 390]]) {
    f.resize(width, height);
    const items = [f.item(), f.item(1200, 1800), f.item(1000, 1000), f.item(), f.item()];
    f.effect.layout(items);
    const boxes = items.map(item => inside(item, f.gallery, width, height));
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        assert.ok(Math.min(boxes[a].right, boxes[b].right) > Math.max(boxes[a].left, boxes[b].left));
        assert.ok(Math.min(boxes[a].bottom, boxes[b].bottom) > Math.max(boxes[a].top, boxes[b].top));
        assert.ok(Math.abs(boxes[a].centerX - boxes[b].centerX) < Math.min(width, height) * 0.08);
        assert.ok(Math.abs(boxes[a].centerY - boxes[b].centerY) < Math.min(width, height) * 0.06);
      }
    }
    assert.ok(new Set(items.map(item => value(item, 'angle'))).size >= 4);
    f.effect.settle([]);
    items.forEach(item => item.card.remove());
  }
});

test('new arrivals become the top print in any reused array slot; every survivor recedes coherently', t => {
  const f = fixture(t);
  const items = Array.from({ length: 5 }, () => f.item());
  f.effect.layout(items);
  f.effect.settle(items);
  const newestToOldest = items.slice().reverse();
  for (const index of [3, 0, 4, 1, 2, 0, 3]) {
    const before = new Map(items.map(item => [item.card, {
      left: item.card.style.left, top: item.card.style.top,
      pose: value(item, 'pose'), angle: value(item, 'angle')
    }]));
    const { outgoing, incoming } = replace(f, items, index);
    newestToOldest.splice(newestToOldest.indexOf(outgoing), 1);
    newestToOldest.unshift(incoming);
    newestToOldest.forEach((item, expectedDepth) => {
      assert.equal(depth(item), expectedDepth);
      assert.equal(order(item), 6 - expectedDepth);
      if (item !== incoming) {
        assert.equal(value(item, 'angle'), before.get(item.card).angle, 'Existing paper rotation remains natural and stable');
        assert.equal(value(item, 'from-pose'), before.get(item.card).pose);
        assert.equal(parseFloat(value(item, 'from-left')), parseFloat(before.get(item.card).left));
        assert.equal(parseFloat(value(item, 'from-top')), parseFloat(before.get(item.card).top));
        assert.equal(item.card.classList.contains('vintage-receding'), before.get(item.card).pose !== value(item, 'pose'));
      }
    });
    assert.ok(incoming.card.classList.contains('vintage-entering'));
    assert.ok(outgoing.card.classList.contains('vintage-leaving'));
    assert.equal(depth(outgoing), 5);
    assert.equal(order(outgoing), 1, 'Retiring card stays beneath all five current prints');
    assert.equal(value(outgoing, 'from-pose'), before.get(outgoing.card).pose);
    inside(outgoing, f.gallery, 1440, 900);
    assert.equal(f.gallery.children.length, 6);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 6);
    assert.equal(outgoing.card.parentNode, f.gallery, 'Only the engine removes cards');
    finish(f, items, outgoing);
    assert.equal(f.gallery.children.length, 5);
    assert.ok([...retainedNodes(f.maps)].every(node => node.isConnected));
  }
});

test('layout, settle and resize are idempotent and do not restart active CSS animations', t => {
  const f = fixture(t);
  const items = [f.item(), f.item(900, 1500), f.item(), f.item(), f.item()];
  f.effect.layout(items);
  f.effect.settle(items);
  const initial = f.gallery.outerHTML;
  for (let iteration = 0; iteration < 10; iteration++) {
    f.effect.layout(items);
    f.effect.settle(items);
  }
  assert.equal(f.gallery.outerHTML, initial);
  const { outgoing, incoming } = replace(f, items, 1);
  const active = f.gallery.outerHTML;
  for (let iteration = 0; iteration < 5; iteration++) f.effect.layout(items);
  assert.equal(f.gallery.outerHTML, active);
  assert.ok(incoming.card.classList.contains('vintage-entering'));
  finish(f, items, outgoing); // Engine finishes before its resize layout.
  const orders = items.map(order);
  const oldWidth = incoming.card.style.width;
  f.resize(390, 844);
  f.effect.layout(items);
  items.forEach(item => inside(item, f.gallery, 390, 844));
  assert.notEqual(incoming.card.style.width, oldWidth);
  assert.deepEqual(items.map(order), orders);
  assert.equal(f.gallery.children.length, 5);
});

test('album sizes 0–6 follow engine capacity, including singleton and settle-without-transition reduced motion', t => {
  const f = fixture(t);
  for (let albumSize = 0; albumSize <= 6; albumSize++) {
    const count = albumSize ? Math.min(f.effect.maxVisible, Math.max(1, albumSize - 1)) : 0;
    const items = Array.from({ length: count }, () => f.item());
    f.effect.layout(items);
    f.effect.settle(items);
    assert.equal(f.gallery.children.length, count);
    if (albumSize > 1) {
      const { outgoing, incoming } = replace(f, items, 0, true, false);
      assert.equal(depth(incoming), 0, 'Ordering is finalized by layout, not transition');
      finish(f, items, outgoing);
      items.forEach(item => motion.forEach(name => assert.ok(!item.card.classList.contains(name))));
    }
    f.effect.settle([]);
    items.forEach(item => item.card.remove());
    assert.ok(f.maps.every(map => map.size === 0));
  }
});

test('explicit reduced transition clears motion without altering engine-owned accessibility state', t => {
  const f = fixture(t);
  const items = [f.item(), f.item()];
  f.effect.layout(items);
  const { outgoing, incoming } = replace(f, items, 1, true);
  for (const item of [...items, outgoing]) motion.forEach(name => assert.ok(!item.card.classList.contains(name)));
  f.effect.settle(items);
  assert.equal(outgoing.card.className, 'effect-card host-card effect-outgoing');
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.ok(outgoing.card.hasAttribute('inert'));
  assert.equal(outgoing.card.style.length, 0);
  assert.equal(outgoing.photo.className, 'effect-photo host-photo');
  assert.equal(depth(incoming), 0);
  assert.equal(outgoing.card.parentNode, f.gallery, 'settle releases ownership, not DOM');
});

test('200 replacements keep DOM and ALL Maps bounded and release detached photo/card references every cycle', t => {
  const f = fixture(t);
  const items = Array.from({ length: 5 }, () => f.item());
  f.effect.layout(items);
  f.effect.settle(items);
  assert.ok(f.maps.length > 0, 'Instrumentation must actually observe strategy ownership');
  assert.ok(f.maps.every(map => map.size <= 5));
  for (let cycle = 0; cycle < 200; cycle++) {
    const { outgoing, incoming } = replace(f, items, cycle % 5);
    assert.ok(f.maps.every(map => map.size <= 6));
    assert.equal(f.gallery.children.length, 6);
    finish(f, items, outgoing);
    assert.equal(outgoing.card.className, 'effect-card host-card effect-outgoing');
    assert.equal(outgoing.card.style.length, 0);
    assert.equal(outgoing.photo.className, 'effect-photo host-photo');
    assert.equal(outgoing.photo.style.length, 1, 'Only the host background image remains');
    assert.equal(f.gallery.children.length, 5);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 5);
    assert.ok(f.maps.every(map => map.size <= 5));
    const retained = retainedNodes(f.maps);
    assert.ok(!retained.has(outgoing.card) && !retained.has(outgoing.photo));
    assert.ok([...retained].every(node => node.isConnected));
    assert.equal(depth(incoming), 0);
    assert.equal(f.gallery.querySelectorAll('.vintage-entering, .vintage-receding, .vintage-leaving').length, 0);
  }
  f.effect.destroy();
  assert.ok(f.maps.every(map => map.size === 0));
  items.forEach(item => item.card.remove());
  assert.equal(retainedNodes(f.maps).size, 0);
});

test('manifest resets release detached records on next layout; settle([]) clears all ownership immediately', t => {
  const f = fixture(t);
  const old = [f.item(), f.item(), f.item()];
  f.effect.layout(old);
  f.effect.settle(old);
  old.forEach(item => item.card.remove());
  const items = [f.item()];
  f.effect.layout(items);
  assert.ok(f.maps.every(map => map.size <= 1));
  old.forEach(item => {
    assert.equal(item.card.style.length, 0);
    assert.ok(!retainedNodes(f.maps).has(item.card));
  });
  f.effect.settle([]);
  assert.ok(f.maps.every(map => map.size === 0));
  assert.equal(f.gallery.style.getPropertyValue('--vintage-perspective'), '');
  assert.equal(items[0].card.style.length, 0);
});

test('destroy restores owned root/card/photo properties, priorities and preexisting classes; it is terminal', t => {
  const f = fixture(t, 1440, 900, { rootSetup(gallery) {
    gallery.style.setProperty('--vintage-perspective', '1200px', 'important');
    gallery.style.setProperty('--effect-transition-duration', '725ms');
    gallery.style.setProperty('color', 'blue');
  } });
  const items = [f.item(), f.item()];
  const first = items[0];
  first.card.style.setProperty('left', '17px', 'important');
  first.card.style.setProperty('--vintage-order', '42', 'important');
  first.card.style.setProperty('opacity', '0.8');
  first.card.classList.add('vintage-card', 'vintage-receding');
  first.photo.style.setProperty('background-size', 'cover', 'important');
  first.photo.style.setProperty('inset', '1px');
  first.photo.classList.add('vintage-photo');
  const rootStyle = f.gallery.style.cssText, rootClasses = f.gallery.className;
  const cardStyle = first.card.style.cssText, cardClasses = first.card.className;
  const photoStyle = first.photo.style.cssText, photoClasses = first.photo.className;
  const nodes = [...f.gallery.querySelectorAll('*')];
  f.effect.layout(items);
  f.effect.transition({ outgoing: items[1], incoming: first, index: 0, items, reduced: false });
  f.effect.destroy();
  assert.equal(f.gallery.style.cssText, rootStyle);
  assert.equal(f.gallery.className, rootClasses);
  assert.equal(first.card.style.cssText, cardStyle);
  assert.equal(first.card.style.getPropertyPriority('left'), 'important');
  assert.deepEqual(new Set(first.card.classList), new Set(cardClasses.split(' ')));
  assert.equal(first.photo.style.cssText, photoStyle);
  assert.deepEqual(new Set(first.photo.classList), new Set(photoClasses.split(' ')));
  assert.deepEqual([...f.gallery.querySelectorAll('*')], nodes);
  assert.ok(f.maps.every(map => map.size === 0));
  const markup = f.gallery.outerHTML;
  f.effect.destroy();
  f.effect.layout(items);
  f.effect.transition({ incoming: first, items });
  f.effect.settle(items);
  assert.equal(f.gallery.outerHTML, markup);
});

test('empty, malformed, hidden and surplus inputs are safe; no surplus photograph is touched', t => {
  const f = fixture(t, 0, 0);
  f.effect.layout();
  f.effect.layout([null, {}, { card: {} }]);
  f.effect.transition(null);
  f.effect.transition({});
  f.effect.settle();
  const items = [f.item(0, NaN), f.item(-1, Infinity), f.item(1e9, 1), f.item(1, 1e9), f.item(), f.item()];
  const surplus = items[5].card.outerHTML;
  f.effect.layout(items);
  assert.equal(items[5].card.outerHTML, surplus);
  items.slice(0, 5).forEach(item => inside(item, f.gallery, f.window.innerWidth, f.window.innerHeight));
  f.effect.settle(items);
  assert.ok(f.maps.every(map => map.size <= 5));
  f.effect.settle([]);
  assert.ok(f.maps.every(map => map.size === 0));
});

test('the strategy creates no DOM, listeners, timers, network, providers or storage side effects', t => {
  const f = fixture(t);
  const items = [f.item(), f.item(), f.item()];
  const forbidden = () => { throw new Error('Forbidden strategy side effect'); };
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'XMLHttpRequest', 'WebSocket', 'addEventListener']) f.window[name] = forbidden;
  f.window.document.addEventListener = forbidden;
  f.window.document.createElement = forbidden;
  Object.defineProperty(f.window, 'localStorage', { get: forbidden });
  Object.defineProperty(f.window, 'sessionStorage', { get: forbidden });
  const nodes = [...f.gallery.querySelectorAll('*')];
  const urls = items.map(item => item.photo.style.backgroundImage);
  f.effect.layout(items);
  f.effect.transition({ outgoing: items[0], incoming: items[2], index: 2, items: items.slice(1), reduced: false });
  f.effect.settle(items.slice(1));
  f.effect.destroy();
  assert.deepEqual([...f.gallery.querySelectorAll('*')], nodes);
  assert.deepEqual(items.map(item => item.photo.style.backgroundImage), urls);
  assert.doesNotMatch(source, /\b(?:require|import|setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage|createElement)\b/);
});

test('all CSS selectors are scoped; materials require no assets; finite true 3D motion respects reduced motion', () => {
  const dom = new JSDOM('<!doctype html><style></style>');
  try {
    const style = dom.window.document.querySelector('style');
    style.textContent = css;
    const animations = new Map(), media = [];
    let selectors = 0;
    function inspect(rules) {
      for (const rule of rules) {
        if (rule.selectorText) {
          for (const selector of rule.selectorText.split(',')) {
            assert.ok(selector.trim().startsWith(scope), selector);
            selectors++;
          }
        }
        if (rule.type === 7) {
          assert.ok(rule.name.startsWith('origami-vintage-'));
          animations.set(rule.name, rule);
        } else if (rule.cssRules) {
          if (rule.conditionText) media.push(rule);
          inspect(rule.cssRules);
        }
      }
    }
    inspect(style.sheet.cssRules);
    assert.ok(selectors >= 10);
    assert.deepEqual([...animations.keys()].sort(), ['origami-vintage-deposit', 'origami-vintage-focus', 'origami-vintage-recede', 'origami-vintage-refocus']);
    const deposit = animations.get('origami-vintage-deposit');
    assert.match(deposit.cssRules[0].style.transform, /translate3d\([\s\S]*180px\) rotateX\(23deg\) rotateY\(-11deg\)/);
    for (const frame of deposit.cssRules) assert.equal(frame.style.getPropertyValue('opacity'), '', 'No generic fade');
    const recede = animations.get('origami-vintage-recede');
    assert.equal(recede.cssRules[0].style.left, 'var(--vintage-from-left)');
    assert.equal(recede.cssRules[0].style.top, 'var(--vintage-from-top)');
    assert.equal(recede.cssRules[1].style.left, 'var(--vintage-left)');
    assert.equal(recede.cssRules[1].style.top, 'var(--vintage-top)');
    assert.equal(recede.cssRules[1].style.transform, 'var(--vintage-pose)');
    const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
    assert.ok(reduced);
    for (const rule of reduced.cssRules) {
      assert.equal(rule.style.getPropertyValue('animation'), 'none');
      assert.equal(rule.style.getPropertyPriority('animation'), 'important');
      assert.equal(rule.style.getPropertyValue('transition'), 'none');
      assert.equal(rule.style.getPropertyPriority('transition'), 'important');
    }
    assert.match(css, /--effect-transition-duration,\s*1600ms/);
    assert.match(css, /background-size:\s*contain/);
    assert.match(css, /perspective:\s*var\(--vintage-perspective/);
    assert.match(css, /repeating-linear-gradient/);
    assert.doesNotMatch(css, /url\s*\(|@import|\binfinite\b/i);
  } finally { dom.window.close(); }
});
