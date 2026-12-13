'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/mobile.js');
const javascript = fs.readFileSync(path.join(__dirname, '../beta/effects/mobile.js'), 'utf8');
const stylesheet = fs.readFileSync(path.join(__dirname, '../beta/effects/mobile.css'), 'utf8');
const commonCSS = fs.readFileSync(path.join(__dirname, '../beta/photo-effects.css'), 'utf8');
const scope = '.photo-effects.photo-effects--mobile';

function item(document, gallery, index, dimensions) {
  const card = document.createElement('div');
  card.className = 'effect-card host-card';
  const photo = document.createElement('div');
  photo.className = 'effect-photo host-photo';
  photo.style.backgroundImage = 'url("https://example.invalid/mobile-' + index + '.jpg")';
  card.appendChild(photo);
  gallery.appendChild(card);
  return { id: index, url: 'https://example.invalid/mobile-' + index + '.jpg',
    width: dimensions ? dimensions[0] : (index % 2 ? 900 : 1600),
    height: dimensions ? dimensions[1] : (index % 2 ? 1600 : 900), card, photo };
}
function fixture(count = 5, width = 1600, height = 900, plugin = descriptor, before) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--mobile host-root"><span data-host-decor></span></div>');
  const gallery = dom.window.document.querySelector('.photo-effects');
  const items = Array.from({ length: count }, (_, index) => item(dom.window.document, gallery, index));
  let size = { width, height };
  gallery.getBoundingClientRect = () => ({ ...size, left: 0, top: 0 });
  const calls = [];
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'addEventListener']) {
    dom.window[name] = () => { calls.push(name); throw new Error('Unexpected side effect: ' + name); };
  }
  if (before) before({ gallery, items });
  const effect = plugin.create({ window: dom.window, gallery, duration: 725 });
  return { dom, gallery, items, effect, calls, resize: (w, h) => { size = { width: w, height: h }; } };
}
function close(f) { f.effect.destroy(); f.dom.window.close(); }
function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 0.002, label + ': ' + actual + ' != ' + expected);
}
function pivot(element, gallery) {
  let x = 0, y = 0;
  for (let node = element; node !== gallery; node = node.parentElement) {
    assert.ok(node, 'Every suspension is inside the gallery');
    x += parseFloat(node.style.left) || 0;
    y += parseFloat(node.style.top) || 0;
  }
  return { x, y };
}
function verifyGeometry(f, width, height) {
  const root = f.gallery.querySelector('.mobile-rig');
  assert.ok(root);
  const rectangles = [];
  const leaves = [...f.gallery.querySelectorAll('.mobile-hanger')];
  assert.equal(leaves.length, Math.min(f.items.length, 5));
  assert.ok(f.gallery.querySelectorAll('[data-mobile-decor]').length <= 10);
  for (const element of f.gallery.querySelectorAll('[data-mobile-decor]')) {
    const origin = pivot(element, f.gallery);
    const wire = parseFloat(element.style.getPropertyValue('--mobile-wire'));
    assert.ok(wire > 0, 'Suspension lines have physical positive length');
    if (element === root) near(origin.y - wire, height * 0.035, 'Top ceiling attachment');
    else near(wire, parseFloat(element.style.top), 'Line connects exactly to parent arm');
    const children = [...element.children].filter(child => child.hasAttribute('data-mobile-decor'));
    if (children.length) {
      const endpoints = children.map(child => pivot(child, f.gallery).x);
      const armLeft = parseFloat(element.style.getPropertyValue('--mobile-arm-left'));
      const armWidth = parseFloat(element.style.getPropertyValue('--mobile-arm-width'));
      near(origin.x + armLeft, Math.min(...endpoints), 'Arm starts at child attachment');
      near(origin.x + armLeft + armWidth, Math.max(...endpoints), 'Arm ends at child attachment');
      let torque = 0;
      children.forEach(child => {
        const mass = child.matches('.mobile-hanger') ? 1 : child.querySelectorAll('.mobile-hanger').length;
        torque += (pivot(child, f.gallery).x - origin.x) * mass;
      });
      near(torque, 0, 'Lever arms balance their suspended photographic loads');
    }
    assert.ok(!element.hasAttribute('aria-hidden'), 'Decor ancestors must not hide interactive photographs');
  }
  f.items.slice(0, 5).forEach((entry, index) => {
    assert.equal(entry.card.parentElement, leaves.find(leaf => leaf.getAttribute('data-mobile-slot') === String(index)));
    assert.deepEqual([...entry.card.children], [entry.photo], 'No children added inside engine cards');
    assert.equal(entry.photo.style.backgroundSize, 'contain');
    assert.match(entry.photo.style.backgroundPosition, /^center(?: center)?$/);
    assert.equal(entry.photo.style.backgroundRepeat, 'no-repeat');
    const p = pivot(entry.card, f.gallery);
    const w = parseFloat(entry.card.style.width), h = parseFloat(entry.card.style.height);
    const mat = parseFloat(entry.card.style.getPropertyValue('--mobile-mat'));
    assert.ok(w > 0 && h > 0);
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + w <= width + 0.002 && p.y + h <= height + 0.002,
      'Complete nominal frame stays inside the viewport');
    if (Number.isFinite(entry.width) && entry.width > 0 && Number.isFinite(entry.height) && entry.height > 0) {
      near((w - 2 * mat) / (h - 2 * mat), entry.width / entry.height, 'Photo aspect is preserved');
    }
    rectangles.push({ x: p.x, y: p.y, w, h });
  });
  rectangles.forEach((a, index) => rectangles.slice(index + 1).forEach(b => {
    const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    assert.ok(overlapX <= 0.002 || overlapY <= 0.002, 'Independent nominal frames never overlap');
  }));
}
function cleanEmptyStyles(gallery) {
  [gallery, ...gallery.querySelectorAll('[style]')].forEach(node => {
    if (!node.style.length) node.removeAttribute('style');
  });
}

test('UMD exports only create, registers mobile without replacing existing descriptors', () => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.throws(() => descriptor.create({}), TypeError);
  const existing = {};
  const window = { OrigamiEffectStyles: { existing } };
  vm.runInNewContext(javascript, { window });
  assert.equal(window.OrigamiEffectStyles.existing, existing);
  assert.deepEqual(Object.keys(window.OrigamiEffectStyles).sort(), ['existing', 'mobile']);
  const f = fixture(1, 1600, 900, window.OrigamiEffectStyles.mobile);
  try {
    assert.equal(f.effect.maxVisible, 5);
    assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
    f.effect.layout(f.items); f.effect.settle(f.items);
    verifyGeometry(f, 1600, 900);
  } finally { close(f); }
});

for (let count = 1; count <= 5; count += 1) {
  test('connected, balanced and contained geometry for ' + count + ' cards in landscape and portrait', () => {
    const f = fixture(count);
    try {
      const images = f.items.map(entry => entry.photo.style.backgroundImage);
      for (const [width, height] of [[1600, 900], [390, 844], [900, 1600], [800, 800]]) {
        f.resize(width, height); f.effect.layout(f.items); f.effect.settle(f.items);
        verifyGeometry(f, width, height);
        assert.deepEqual(f.items.map(entry => entry.photo.style.backgroundImage), images);
        assert.equal(f.gallery.querySelectorAll('.effect-photo').length, count);
        assert.ok(f.gallery.querySelector('[data-host-decor]'));
      }
      assert.deepEqual(f.calls, []);
    } finally { close(f); }
  });
}

test('layout is idempotent, resize retains topology and extreme photographic ratios remain complete', () => {
  const f = fixture(5);
  try {
    f.items[0].width = 8000; f.items[0].height = 100;
    f.items[1].width = 100; f.items[1].height = 8000;
    f.items[2].width = NaN; f.items[2].height = 0;
    f.effect.layout(f.items); f.effect.settle(f.items);
    const initial = f.gallery.outerHTML;
    const nodes = [...f.gallery.querySelectorAll('*')];
    for (let cycle = 0; cycle < 12; cycle++) { f.effect.layout(f.items); f.effect.settle(f.items); }
    assert.equal(f.gallery.outerHTML, initial);
    assert.deepEqual([...f.gallery.querySelectorAll('*')], nodes);
    verifyGeometry(f, 1600, 900);
    f.resize(1200, 800); f.effect.layout(f.items);
    assert.deepEqual([...f.gallery.querySelectorAll('*')], nodes, 'Resize changes geometry, not suspension nodes');
    verifyGeometry(f, 1200, 800);
    assert.deepEqual(f.calls, []);
  } finally { close(f); }
});

test('replacement stays on the same hanger, preserves other branches and releases ALL retired Map entries', () => {
  const maps = [];
  class TrackedMap extends Map { constructor(...args) { super(...args); maps.push(this); } }
  const window = {};
  vm.runInNewContext(javascript, { window, Map: TrackedMap });
  const f = fixture(5, 1600, 900, window.OrigamiEffectStyles.mobile);
  try {
    f.effect.layout(f.items); f.effect.settle(f.items);
    const rig = f.gallery.querySelector('.mobile-rig');
    for (let cycle = 0; cycle < 60; cycle++) {
      const index = cycle % 5;
      const outgoing = f.items[index];
      const hanger = outgoing.card.parentElement;
      const previous = outgoing.card.style.cssText;
      const unchanged = f.items.filter((_, slot) => slot !== index).map(entry => entry.card.outerHTML);
      outgoing.card.classList.add('effect-outgoing');
      outgoing.card.setAttribute('inert', ''); outgoing.card.setAttribute('aria-hidden', 'true');
      const incoming = item(f.dom.window.document, f.gallery, cycle + 100, [outgoing.width, outgoing.height]);
      f.items[index] = incoming;
      f.effect.layout(f.items);
      f.effect.transition({ outgoing, incoming, index, items: f.items, reduced: false });
      assert.equal(incoming.card.parentElement, hanger);
      assert.equal(outgoing.card.parentElement, hanger);
      assert.equal(incoming.card.style.cssText, previous);
      assert.ok(incoming.card.classList.contains('mobile-entering'));
      assert.ok(outgoing.card.classList.contains('mobile-leaving'));
      assert.deepEqual(f.items.filter((_, slot) => slot !== index).map(entry => entry.card.outerHTML), unchanged);
      assert.equal(f.gallery.querySelectorAll('.effect-card').length, 6);
      assert.equal(f.gallery.querySelector('.mobile-rig'), rig);
      assert.ok(maps.every(map => map.size <= 6), 'At most visible plus one outgoing record');
      f.effect.layout(f.items);
      assert.ok(incoming.card.classList.contains('mobile-entering'), 'Layout does not restart or cancel a transition');
      outgoing.card.remove(); // Actual engine order: remove outgoing, then settle.
      f.effect.settle(f.items);
      assert.equal(outgoing.card.parentNode, null, 'Retired card must not be resurrected');
      assert.equal(outgoing.card.style.length, 0);
      assert.equal(outgoing.photo.style.length, 1, 'Only original background-image survives');
      assert.ok(!outgoing.card.classList.contains('mobile-card'));
      assert.ok(outgoing.card.classList.contains('effect-outgoing'));
      assert.ok(outgoing.card.hasAttribute('inert'));
      assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
      assert.ok(!incoming.card.classList.contains('mobile-entering'));
      assert.equal(f.gallery.querySelectorAll('.effect-card').length, 5);
      assert.ok(maps.length > 0 && maps.every(map => map.size <= 5));
      for (const map of maps) assert.ok(!map.has(outgoing.card) && !map.has(outgoing.photo));
    }
    f.effect.settle([]);
    assert.ok(maps.every(map => map.size === 0), 'Empty settle clears every strategy-owned Map');
    assert.equal(f.gallery.querySelectorAll('[data-mobile-decor]').length, 0);
    f.effect.layout(f.items);
    f.effect.destroy();
    assert.ok(maps.every(map => map.size === 0), 'Destroy clears every strategy-owned Map');
    assert.equal(f.gallery.querySelectorAll('[data-mobile-decor]').length, 0);
    assert.deepEqual(f.calls, []);
  } finally { close(f); }
});

test('settle can unwrap a still-attached retiring card without deleting engine-owned DOM', () => {
  const f = fixture(2);
  try {
    f.effect.layout(f.items);
    const outgoing = f.items[0];
    const incoming = item(f.dom.window.document, f.gallery, 77);
    f.items[0] = incoming;
    f.effect.layout(f.items);
    f.effect.transition({ outgoing, incoming, index: 0, items: f.items, reduced: false });
    f.effect.settle(f.items);
    assert.equal(outgoing.card.parentElement, f.gallery);
    assert.equal(outgoing.card.style.length, 0);
    assert.equal(f.gallery.querySelectorAll('.effect-card').length, 3, 'Only engine removes cards');
    outgoing.card.remove();
  } finally { close(f); }
});

test('reduced motion and engine shortcut work without transition; empty and surplus items are safe', () => {
  const f = fixture(6);
  try {
    const surplus = f.items[5].card.outerHTML;
    f.effect.layout(); f.effect.layout([]); f.effect.transition(null); f.effect.transition({});
    f.effect.layout(f.items); f.effect.settle(f.items);
    assert.equal(f.items[5].card.outerHTML, surplus);
    const outgoing = f.items[0], incoming = item(f.dom.window.document, f.gallery, 88);
    f.items[0] = incoming;
    f.effect.layout(f.items);
    f.effect.transition({ outgoing, incoming, index: 0, items: f.items, reduced: true });
    [outgoing, incoming].forEach(entry => {
      assert.ok(!entry.card.classList.contains('mobile-entering'));
      assert.ok(!entry.card.classList.contains('mobile-leaving'));
    });
    outgoing.card.remove(); f.effect.settle(f.items);
    const next = item(f.dom.window.document, f.gallery, 99);
    const retired = f.items[1]; f.items[1] = next;
    f.effect.layout(f.items); retired.card.remove(); f.effect.settle(f.items); // Engine skips transition entirely.
    assert.ok(!next.card.classList.contains('mobile-entering'));
    f.effect.settle([]);
    assert.equal(f.gallery.querySelectorAll('[data-mobile-decor]').length, 0);
    assert.ok(!f.gallery.classList.contains('mobile-mounted'));
    assert.equal(f.gallery.style.length, 0);
    f.effect.layout(f.items.slice(0, 1)); f.effect.settle(f.items.slice(0, 1));
    assert.equal(f.gallery.querySelectorAll('.mobile-hanger').length, 1);
    assert.deepEqual(f.calls, []);
  } finally { close(f); }
});

test('destroy restores host declarations, priorities, classes and parentage and is terminal/idempotent', () => {
  const f = fixture(3, 1600, 900, descriptor, ({ gallery, items }) => {
    gallery.style.setProperty('--mobile-perspective', '901px', 'important');
    gallery.style.setProperty('--effect-transition-duration', '725ms');
    gallery.style.backgroundColor = 'rgb(1, 2, 3)';
    gallery.classList.add('mobile-mounted', 'effect-paused');
    items[0].card.style.setProperty('width', '17%', 'important');
    items[0].card.style.setProperty('--mobile-mat', '3px', 'important');
    items[0].card.style.opacity = '0.8';
    items[0].card.classList.add('mobile-card', 'mobile-entering');
    items[0].photo.style.setProperty('background-size', 'cover', 'important');
    items[0].photo.classList.add('mobile-photo');
  });
  try {
    const root = f.gallery.outerHTML;
    const cards = f.items.map(entry => entry.card);
    f.effect.layout(f.items);
    f.effect.transition({ outgoing: f.items[0], incoming: f.items[1], items: f.items, reduced: false });
    f.effect.destroy(); f.effect.destroy();
    cleanEmptyStyles(f.gallery);
    assert.equal(f.gallery.outerHTML, root);
    assert.equal(f.items[0].card.style.getPropertyPriority('width'), 'important');
    assert.equal(f.items[0].photo.style.getPropertyPriority('background-size'), 'important');
    assert.deepEqual([...f.gallery.querySelectorAll('.effect-card')], cards);
    f.effect.layout(f.items); f.effect.transition({ incoming: f.items[0] }); f.effect.settle([]);
    assert.equal(f.gallery.outerHTML, root);
    assert.deepEqual(f.calls, []);
  } finally { close(f); }
});

test('CSS scopes every selector, uses real 3D hierarchy and visible connections, and respects shared motion controls', () => {
  const dom = new JSDOM('<!doctype html><style></style>');
  try {
    const style = dom.window.document.querySelector('style'); style.textContent = stylesheet;
    const keyframes = [], media = [];
    function inspect(rules) {
      for (const rule of rules) {
        if (rule.type === 1) rule.selectorText.split(',').forEach(selector => {
          assert.ok(selector.trim() === scope || selector.trim().startsWith(scope + ' ') ||
            selector.trim().startsWith(scope + ':not(.effect-motion-full) '), selector);
        });
        else if (rule.type === 4) { media.push(rule); inspect(rule.cssRules); }
        else if (rule.type === 7) {
          keyframes.push(rule.name);
          assert.match(rule.name, /^origami-mobile-/);
          for (const frame of rule.cssRules) {
            assert.equal(frame.style.getPropertyValue('opacity'), '', 'Not a generic crossfade');
            assert.match(frame.style.getPropertyValue('transform'), /rotate[YZ]\(/);
          }
        } else assert.fail('Unexpected CSS rule type ' + rule.type);
      }
    }
    inspect(style.sheet.cssRules);
    assert.deepEqual(keyframes.sort(), ['origami-mobile-arm', 'origami-mobile-pendulum', 'origami-mobile-rig', 'origami-mobile-turn-in', 'origami-mobile-turn-out']);
    assert.match(stylesheet, /perspective:\s*var\(--mobile-perspective/);
    assert.match(stylesheet, /transform-style:\s*preserve-3d/);
    assert.match(stylesheet, /transform-origin:\s*0 calc\(0px - var\(--mobile-wire/);
    assert.match(stylesheet, /height:\s*var\(--mobile-wire/);
    assert.match(stylesheet, /width:\s*var\(--mobile-arm-width/);
    assert.match(stylesheet, /animation-iteration-count:\s*infinite/);
    assert.match(stylesheet, /background-size:\s*contain/);
    assert.match(stylesheet, /var\(--effect-transition-duration, 1600ms\)/);
    const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
    assert.ok(reduced);
    for (const rule of reduced.cssRules) for (const selector of rule.selectorText.split(',')) {
      assert.ok(selector.trim().startsWith(scope + ':not(.effect-motion-full) '), 'Explicit full choice only: ' + selector);
    }
    assert.equal(reduced.cssRules[0].style.getPropertyValue('animation'), 'none');
    assert.equal(reduced.cssRules[0].style.getPropertyPriority('animation'), 'important');
    assert.equal(reduced.cssRules[0].style.getPropertyValue('transform'), 'none');
    assert.match(commonCSS, /effect-paused[^\n]+animation-play-state:\s*paused !important/);
    assert.match(commonCSS, /prefers-reduced-motion: reduce/);
    assert.doesNotMatch(stylesheet, /@import|url\(|blur\(/i);
    assert.doesNotMatch(javascript, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
  } finally { dom.window.close(); }
});
