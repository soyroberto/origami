'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/tiles.js');
const javascript = fs.readFileSync(path.join(__dirname, '../beta/effects/tiles.js'), 'utf8');
const stylesheet = fs.readFileSync(path.join(__dirname, '../beta/effects/tiles.css'), 'utf8');
const commonCSS = fs.readFileSync(path.join(__dirname, '../beta/photo-effects.css'), 'utf8');
const scope = '.photo-effects.photo-effects--tiles';
const edges = ['left', 'top', 'width', 'height'];
const motion = ['tiles-shifting', 'tiles-entering', 'tiles-leaving'];

function item(document, gallery, id) {
  const card = document.createElement('div');
  const photo = document.createElement('div');
  card.className = 'effect-card host-card';
  photo.className = 'effect-photo host-photo';
  photo.style.backgroundImage = `url("https://example.invalid/tiles-${id}.jpg")`;
  card.append(photo);
  gallery.append(card);
  return {id, url: `https://example.invalid/tiles-${id}.jpg`, width: id % 2 ? 900 : 1600,
    height: id % 2 ? 1600 : 900, card, photo};
}

function fixture(t, count = 6, width = 1600, height = 900, options = {}) {
  const dom = new JSDOM('<!doctype html><main class="photo-effects photo-effects--tiles host-root"></main>', {
    runScripts: 'outside-only'
  });
  const window = dom.window;
  const gallery = window.document.querySelector('main');
  gallery.style.setProperty('--tiles-duration', '17ms', 'important');
  gallery.style.setProperty('background-color', 'navy');
  gallery.getBoundingClientRect = () => ({width, height});
  const items = Array.from({length: count}, (_, index) => item(window.document, gallery, index));
  const maps = [], calls = [];
  class ObservedMap extends Map {
    constructor(...args) { super(...args); maps.push(this); }
  }
  window.Map = ObservedMap;
  window.eval(javascript);
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'addEventListener']) {
    window[name] = () => { calls.push(name); throw new Error('Unexpected strategy side effect: ' + name); };
  }
  if (options.prepare) options.prepare({items, gallery});
  const rootStyle = gallery.style.cssText, rootClasses = gallery.className;
  const effect = window.OrigamiEffectStyles.tiles.create({window, gallery, duration: 725});
  t.after(() => { effect.destroy(); dom.window.close(); });
  return {dom, window, gallery, items, maps, calls, effect, rootStyle, rootClasses,
    resize(w, h) { width = w; height = h; },
    next(id) { return item(window.document, gallery, id); }};
}

function geometry(card, from = false) {
  const prefix = from ? '--tiles-from-' : '--tiles-';
  return Object.fromEntries(edges.map(edge => {
    const value = card.style.getPropertyValue(prefix + edge);
    assert.match(value, /^-?[\d.eE+-]+%$/);
    return [edge, parseFloat(value) / 100];
  }));
}

function interpolate(a, b, progress) {
  return Object.fromEntries(edges.map(edge => [edge, a[edge] + (b[edge] - a[edge]) * progress]));
}

function near(actual, expected, message = '') {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`);
}

function partition(rectangles) {
  let area = 0;
  rectangles.forEach((a, index) => {
    assert.ok(a.width > 0 && a.height > 0, 'Positive tile dimensions');
    assert.ok(a.left >= -1e-9 && a.top >= -1e-9, 'Nonnegative origin');
    assert.ok(a.left + a.width <= 1 + 1e-9 && a.top + a.height <= 1 + 1e-9, 'Inside stage');
    area += a.width * a.height;
    rectangles.slice(index + 1).forEach(b => {
      const overlapX = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      assert.ok(overlapX <= 1e-9 || overlapY <= 1e-9, 'No overlapping cells');
    });
  });
  if (rectangles.length) near(area, 1, 'Full stage coverage without holes');
}

function replace(f, index, id, reduced = false) {
  const outgoing = f.items[index];
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  outgoing.card.setAttribute('inert', '');
  const incoming = f.next(id);
  f.items[index] = incoming;
  f.effect.layout(f.items);
  f.effect.transition({outgoing, incoming, index, items: f.items, reduced});
  return {outgoing, incoming};
}

// Traverse all observable ownership Maps, including keys and snapshot values.
function retainedNodes(maps) {
  const nodes = new Set(), seen = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (value.nodeType) { nodes.add(value); return; }
    if (value instanceof Map) value.forEach((entry, key) => { visit(key); visit(entry); });
    else if (Array.isArray(value)) value.forEach(visit);
    else Object.values(value).forEach(visit);
  }
  maps.forEach(visit);
  return nodes;
}

function assertMotionFree(card) {
  motion.forEach(name => assert.ok(!card.classList.contains(name), name));
}

test('UMD exposes only create and registers only tiles without a DOM', t => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  const existing = {};
  const window = {OrigamiEffectStyles: {existing}};
  vm.runInNewContext(javascript, {window});
  assert.equal(window.OrigamiEffectStyles.existing, existing);
  assert.deepEqual(Object.keys(window.OrigamiEffectStyles).sort(), ['existing', 'tiles']);
  const common = {module: {exports: {}}};
  vm.runInNewContext(javascript, common);
  assert.deepEqual(Object.keys(common.module.exports), ['create']);
  assert.equal(common.OrigamiEffectStyles, undefined);
  assert.throws(() => descriptor.create({}), TypeError);
  const f = fixture(t);
  assert.equal(f.effect.maxVisible, 6);
  assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
});

for (let count = 1; count <= 6; count++) {
  test(`adaptive complete partition with ${count} visible photo(s), landscape and portrait`, t => {
    const f = fixture(t, count);
    const backgrounds = f.items.map(entry => entry.photo.style.backgroundImage);
    const nodes = [...f.gallery.querySelectorAll('*')];
    for (const [width, height] of [[1600, 900], [390, 844], [900, 1600], [3000, 500], [500, 3000]]) {
      f.resize(width, height);
      f.effect.layout(f.items);
      f.effect.settle(f.items);
      const rectangles = f.items.map(entry => geometry(entry.card));
      partition(rectangles);
      if (count === 6) {
        const areas = rectangles.map(rectangle => rectangle.width * rectangle.height);
        near(Math.max(...areas), 0.54 * 0.72, 'Substantial asymmetric hero');
        assert.ok(Math.max(...areas) / Math.min(...areas) > 3, 'Not an equal grid');
        if (height > width) assert.equal(new Set(rectangles.map(rectangle => rectangle.top)).size, 3);
        else assert.equal(new Set(rectangles.map(rectangle => rectangle.left)).size, 3);
      }
    }
    assert.deepEqual([...f.gallery.querySelectorAll('*')], nodes, 'No wrappers, clones or generated nodes');
    f.items.forEach((entry, index) => {
      assert.equal(entry.card.children.length, 1);
      assert.equal(entry.photo.style.backgroundImage, backgrounds[index]);
      assert.equal(entry.width, index % 2 ? 900 : 1600);
      assert.equal(entry.height, index % 2 ? 1600 : 900);
      assertMotionFree(entry.card);
    });
    assert.deepEqual(f.calls, []);
  });
}

for (const [width, height] of [[1600, 900], [390, 844]]) {
  test(`all six cells coordinate with hole-free intermediate geometry at ${width}x${height}`, t => {
    const f = fixture(t, 6, width, height);
    f.effect.layout(f.items);
    f.effect.settle(f.items);
    const heroLocations = new Set();
    for (let cycle = 0; cycle < 12; cycle++) {
      const before = f.items.map(entry => geometry(entry.card));
      const index = cycle % 6;
      const {outgoing, incoming} = replace(f, index, 20 + cycle);
      const after = f.items.map(entry => geometry(entry.card));
      const starts = f.items.map(entry => geometry(entry.card, true));
      assert.deepEqual(starts, before, 'All tiles start at the committed geometry, including the new one');
      assert.deepEqual(geometry(outgoing.card, true), before[index]);
      assert.deepEqual(geometry(outgoing.card), after[index], 'Old and new photo shells move together');
      assert.ok(f.items.every(entry => entry.card.classList.contains('tiles-shifting')));
      assert.ok(outgoing.card.classList.contains('tiles-shifting'));
      assert.ok(outgoing.card.classList.contains('tiles-leaving'));
      assert.ok(incoming.card.classList.contains('tiles-entering'));
      assert.ok(after.filter((rectangle, slot) => slot !== index && JSON.stringify(rectangle) !== JSON.stringify(before[slot])).length >= 4,
        'At least four surviving cells shift/resize, unlike a local panel reveal');
      const hero = after.reduce((best, rectangle) => rectangle.width * rectangle.height > best.width * best.height ? rectangle : best);
      heroLocations.add(`${hero.left.toFixed(4)},${hero.top.toFixed(4)}`);
      for (let sample = 0; sample <= 40; sample++) {
        // CSS uses one easing curve: every eased progress in [0, 1] is covered.
        partition(starts.map((rectangle, slot) => interpolate(rectangle, after[slot], sample / 40)));
      }
      const x = incoming.card.style.getPropertyValue('--tiles-travel-x');
      const y = incoming.card.style.getPropertyValue('--tiles-travel-y');
      assert.equal(x === '0%', cycle % 2 === 1, 'Alternating horizontal/vertical arrival');
      assert.equal(y === '0%', cycle % 2 === 0);
      assert.equal(outgoing.card.style.getPropertyValue('--tiles-travel-x'), x);
      assert.equal(outgoing.card.style.getPropertyValue('--tiles-travel-y'), y);
      // At each eased progress old/new translates meet exactly inside their
      // coincident clipping cell. Scale/depth add overlap, never a coverage gap.
      const travel = parseFloat(x === '0%' ? y : x) / 100;
      for (let sample = 0; sample <= 20; sample++) {
        const p = sample / 20;
        const incomingStart = travel * (1 - p), outgoingStart = -travel * p;
        if (travel > 0) near(outgoingStart + 1, incomingStart, 'Complementary glide boundary');
        else near(incomingStart + 1, outgoingStart, 'Reverse complementary glide boundary');
      }
      assert.equal(f.gallery.children.length, 7, 'Only six active cards and one engine-retired card');
      outgoing.card.remove();
      f.effect.settle(f.items);
      assertMotionFree(outgoing.card);
      assert.equal(outgoing.card.style.length, 0);
      assert.ok(outgoing.card.classList.contains('effect-outgoing'));
      assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
      assert.ok(outgoing.card.hasAttribute('inert'));
      partition(f.items.map(entry => geometry(entry.card)));
    }
    assert.equal(heroLocations.size, 6, 'The hero visits all six locations');
    assert.deepEqual(f.calls, []);
  });
}

test('layout/settle are idempotent; resize never advances or restarts a turn', t => {
  const f = fixture(t);
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  const initial = f.gallery.outerHTML;
  for (let i = 0; i < 10; i++) { f.effect.layout(f.items); f.effect.settle(f.items); }
  assert.equal(f.gallery.outerHTML, initial);
  const {outgoing} = replace(f, 1, 30);
  const moving = f.gallery.outerHTML;
  f.effect.layout(f.items);
  assert.equal(f.gallery.outerHTML, moving);
  outgoing.card.remove();
  f.effect.settle(f.items); // The engine finishes first, then asks for resize.
  const beforeResize = f.items.map(entry => geometry(entry.card));
  f.resize(390, 844);
  f.effect.layout(f.items);
  const resized = f.items.map(entry => geometry(entry.card));
  resized.forEach((rectangle, index) => {
    near(rectangle.left, beforeResize[index].top);
    near(rectangle.top, beforeResize[index].left);
    near(rectangle.width, beforeResize[index].height);
    near(rectangle.height, beforeResize[index].width);
    assertMotionFree(f.items[index].card);
  });
  partition(resized);
});

test('reduced motion and skipped transition still commit the new partition and release retired state', t => {
  const f = fixture(t);
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  for (let cycle = 0; cycle < 8; cycle++) {
    const index = cycle % 6;
    const outgoing = f.items[index];
    const incoming = f.next(40 + cycle);
    f.items[index] = incoming;
    const before = f.items.map(entry => entry === incoming ? geometry(outgoing.card) : geometry(entry.card));
    f.effect.layout(f.items);
    if (cycle % 2 === 0) f.effect.transition({outgoing, incoming, index, items: f.items, reduced: true});
    // On odd cycles model the engine's reduced-motion path: no transition call.
    outgoing.card.remove();
    f.effect.settle(f.items);
    f.items.forEach(entry => assertMotionFree(entry.card));
    assertMotionFree(outgoing.card);
    assert.equal(outgoing.card.style.length, 0);
    const after = f.items.map(entry => geometry(entry.card));
    assert.notDeepEqual(after, before, 'Reduced motion must not freeze layout progression');
    partition(after);
    assert.ok(!retainedNodes(f.maps).has(outgoing.card));
    assert.ok(!retainedNodes(f.maps).has(outgoing.photo));
  }
  assert.deepEqual(f.calls, []);
});

test('one-to-five visible slots keep complete partitions through a full sequence of replacements', t => {
  for (let count = 1; count <= 5; count++) {
    const f = fixture(t, count);
    f.effect.layout(f.items);
    f.effect.settle(f.items);
    for (let cycle = 0; cycle < 12; cycle++) {
      const {outgoing} = replace(f, cycle % count, 700 + cycle);
      const from = f.items.map(entry => geometry(entry.card, true));
      const to = f.items.map(entry => geometry(entry.card));
      for (let sample = 0; sample <= 20; sample++) {
        partition(from.map((rectangle, index) => interpolate(rectangle, to[index], sample / 20)));
      }
      outgoing.card.remove();
      f.effect.settle(f.items);
      assert.equal(f.gallery.children.length, count);
      assert.ok(!retainedNodes(f.maps).has(outgoing.card));
      assert.ok(f.maps.every(map => map.size === count * 2 + 1));
    }
  }
});

test('settle restores retired host declarations and class presence rather than blindly deleting them', t => {
  const f = fixture(t, 6, 1600, 900, {prepare({items}) {
    items[0].card.style.setProperty('--tiles-width', '17%', 'important');
    items[0].card.style.setProperty('opacity', '0.8');
    items[0].card.classList.add('tiles-card', 'tiles-entering');
    items[0].photo.classList.add('tiles-photo');
  }});
  const original = f.items[0];
  const style = original.card.style.cssText;
  const photo = original.photo.outerHTML;
  const classes = new Set(original.card.classList);
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  const {outgoing} = replace(f, 0, 900);
  outgoing.card.remove();
  f.effect.settle(f.items);
  assert.equal(outgoing, original);
  assert.equal(outgoing.card.style.cssText, style);
  assert.equal(outgoing.card.style.getPropertyPriority('--tiles-width'), 'important');
  classes.add('effect-outgoing');
  assert.deepEqual(new Set(outgoing.card.classList), classes);
  assert.equal(outgoing.photo.outerHTML, photo);
  assert.ok(!retainedNodes(f.maps).has(outgoing.card));
  assert.ok(!retainedNodes(f.maps).has(outgoing.photo));
});

test('200 replacements prune every ownership Map and stay bounded before and after engine removal', t => {
  const f = fixture(t);
  assert.equal(f.maps.length, 1, 'Observe all strategy-owned Maps');
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  for (let cycle = 0; cycle < 200; cycle++) {
    const {outgoing} = replace(f, cycle % 6, 100 + cycle);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 7);
    assert.ok(f.maps.every(map => map.size <= 15));
    // Test both valid call orders: engine removes first, or caller settles first.
    if (cycle % 2 === 0) outgoing.card.remove();
    f.effect.settle(f.items);
    assert.ok(!retainedNodes(f.maps).has(outgoing.card));
    assert.ok(!retainedNodes(f.maps).has(outgoing.photo));
    assert.equal(outgoing.card.style.length, 0);
    assert.equal(outgoing.photo.className, 'effect-photo host-photo');
    outgoing.card.remove();
    assert.equal(f.gallery.children.length, 6);
    assert.ok(f.maps.every(map => map.size === 13));
    assert.ok([...retainedNodes(f.maps)].every(node => node.isConnected));
  }
  f.effect.destroy();
  assert.ok(f.maps.every(map => map.size === 0), 'Every ownership Map is empty at destroy');
  assert.deepEqual(f.calls, []);
});

test('destroy restores gallery and exact owned styles/classes, preserves host state, and is terminal', t => {
  const f = fixture(t, 6, 1600, 900, {prepare({items}) {
    items[0].card.style.setProperty('--tiles-width', '17%', 'important');
    items[0].card.style.setProperty('opacity', '0.8');
    items[0].card.classList.add('tiles-card', 'tiles-entering');
    items[0].photo.classList.add('tiles-photo');
    items[0].photo.style.setProperty('outline', '1px solid red');
  }});
  const initial = f.items.map(entry => ({card: entry.card.style.cssText, classes: entry.card.className, photo: entry.photo.outerHTML}));
  const nodes = [...f.gallery.querySelectorAll('*')];
  f.effect.layout(f.items);
  const {outgoing} = replace(f, 4, 500);
  f.effect.destroy();
  f.effect.destroy();
  assert.equal(f.gallery.style.cssText, f.rootStyle);
  assert.equal(f.gallery.style.getPropertyPriority('--tiles-duration'), 'important');
  assert.equal(f.gallery.className, f.rootClasses);
  const originals = f.items.slice();
  originals[4] = outgoing;
  originals.forEach((entry, index) => {
    assert.equal(entry.card.style.cssText, initial[index].card);
    assert.deepEqual(new Set(entry.card.classList), new Set(initial[index].classes.split(' ').concat(index === 4 ? ['effect-outgoing'] : [])));
    assert.equal(entry.photo.outerHTML, initial[index].photo);
  });
  assert.ok(nodes.every(node => node.isConnected), 'Strategy does not remove engine/host nodes');
  assert.ok(f.maps.every(map => map.size === 0));
  const after = f.gallery.outerHTML;
  f.effect.layout(f.items);
  f.effect.transition({outgoing, incoming: f.items[4], items: f.items});
  f.effect.settle(f.items);
  assert.equal(f.gallery.outerHTML, after);
});

test('empty and surplus layouts are safe; album reset releases formerly active ownership', t => {
  const f = fixture(t, 7);
  const untouched = f.items[6].card.outerHTML;
  f.effect.layout();
  f.effect.layout([]);
  f.effect.transition(null);
  f.effect.transition({});
  f.effect.layout(f.items);
  assert.equal(f.items[6].card.outerHTML, untouched, 'Surplus items are untouched');
  f.effect.settle([]);
  assert.ok(f.maps.every(map => map.size === 1));
  f.items.forEach(entry => {
    assert.equal(entry.card.style.length, 0);
    assert.equal(entry.photo.className, 'effect-photo host-photo');
  });
  f.items.forEach(entry => entry.card.remove());
  const singleton = f.next(600);
  f.effect.layout([singleton]);
  f.effect.settle([singleton]);
  assert.deepEqual(geometry(singleton.card), {left: 0, top: 0, width: 1, height: 1});
  const second = f.next(601);
  f.effect.layout([singleton, second]);
  f.effect.settle([singleton, second]);
  partition([singleton, second].map(entry => geometry(entry.card)));
  assert.equal(f.maps[0].size, 5);
});

test('CSS is strictly scoped, uses real coordinated geometry and 3D glide, and respects root motion policy', () => {
  const dom = new JSDOM('<!doctype html><style></style>');
  try {
    const style = dom.window.document.querySelector('style');
    style.textContent = stylesheet;
    const animations = [], media = [];
    let selectors = 0;
    function inspect(rules) {
      for (const rule of rules) {
        if (rule.type === 1) {
          selectors++;
          rule.selectorText.split(',').forEach(selector => {
            assert.ok(selector.trim() === scope || selector.trim().startsWith(scope + ' ') ||
              selector.trim().startsWith(scope + ':not(.effect-motion-full) '), selector);
          });
        } else if (rule.type === 4) { media.push(rule); inspect(rule.cssRules); }
        else if (rule.type === 7) {
          animations.push(rule);
          assert.match(rule.name, /^origami-tiles-/);
          for (const frame of rule.cssRules) assert.equal(frame.style.getPropertyValue('opacity'), '', 'Never a generic fade');
        } else assert.fail('Unexpected CSS rule ' + rule.type);
      }
    }
    inspect(style.sheet.cssRules);
    assert.ok(selectors >= 10);
    assert.deepEqual(animations.map(rule => rule.name).sort(),
      ['origami-tiles-arrive', 'origami-tiles-depart', 'origami-tiles-drift', 'origami-tiles-reflow']);
    const reflow = animations.find(rule => rule.name === 'origami-tiles-reflow');
    assert.deepEqual(Array.from(reflow.cssRules[0].style), edges);
    assert.deepEqual(Array.from(reflow.cssRules[1].style), edges);
    assert.match(stylesheet, /perspective:\s*1000px/);
    assert.match(stylesheet, /translate3d\(/);
    assert.match(stylesheet, /background-size:\s*cover/);
    assert.match(stylesheet, /infinite alternate/);
    assert.match(stylesheet, /box-shadow:\s*inset 0 0 0 1px/);
    const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
    assert.ok(reduced);
    for (const rule of reduced.cssRules) for (const selector of rule.selectorText.split(',')) {
      assert.ok(selector.trim().startsWith(scope + ':not(.effect-motion-full) '), 'Explicit full choice only: ' + selector);
    }
    assert.equal(reduced.cssRules[0].style.getPropertyValue('animation'), 'none');
    assert.equal(reduced.cssRules[0].style.getPropertyPriority('animation'), 'important');
    assert.equal(reduced.cssRules[0].style.getPropertyValue('transform'), 'none');
    assert.equal(reduced.cssRules[0].style.getPropertyValue('scale'), '1');
    assert.equal(reduced.cssRules[1].style.getPropertyValue('visibility'), 'hidden');
    assert.match(commonCSS, /effect-paused.*animation-play-state:\s*paused\s*!important/);
    assert.match(commonCSS, /prefers-reduced-motion:\s*reduce/);
    assert.doesNotMatch(stylesheet, /(?:url\(|@import|background-size:\s*100% 100%)/i);
    assert.doesNotMatch(javascript, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
    assert.doesNotMatch(javascript, /(?:createElement|appendChild|insertAdjacentHTML|\.remove\(|backgroundImage\s*=)/);
  } finally { dom.window.close(); }
});
