'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/wall.js');
const source = fs.readFileSync(path.join(__dirname, '../beta/effects/wall.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../beta/effects/wall.css'), 'utf8');
const commonCSS = fs.readFileSync(path.join(__dirname, '../beta/photo-effects.css'), 'utf8');
const scope = '.photo-effects.photo-effects--wall';

function fixture(t, width = 1440, height = 900) {
  const dom = new JSDOM('<!doctype html><style id="common"></style><style id="wall"></style><div class="photo-effects photo-effects--wall host-root"></div>');
  const window = dom.window;
  const gallery = window.document.querySelector('.photo-effects');
  window.document.querySelector('#common').textContent = commonCSS;
  window.document.querySelector('#wall').textContent = css;
  let size = { width, height };
  gallery.getBoundingClientRect = () => ({ ...size, left: 0, top: 0, right: size.width, bottom: size.height });
  const maps = [];
  class ObservedMap extends Map {
    constructor(...args) { super(...args); maps.push(this); }
  }
  vm.runInNewContext(source, { window, Map: ObservedMap });
  const effect = window.OrigamiEffectStyles.wall.create({ window, gallery, duration: 725 });
  let sequence = 0;
  function item(photoWidth = 1600, photoHeight = 1000) {
    const id = ++sequence;
    const card = window.document.createElement('div');
    const photo = window.document.createElement('div');
    const url = 'https://example.invalid/wall-' + id + '.jpg';
    card.className = 'effect-card';
    photo.className = 'effect-photo';
    photo.style.backgroundImage = 'url("' + url + '")';
    card.append(photo);
    gallery.append(card);
    return { id, url, width: photoWidth, height: photoHeight, card, photo };
  }
  t.after(() => { effect.destroy(); window.close(); });
  return {
    dom, window, gallery, effect, item, maps,
    resize: (w, h) => { size = { width: w, height: h }; },
    plane: () => gallery.querySelector('.wall-plane'),
    rules: window.document.querySelector('#wall').sheet.cssRules
  };
}

const number = (element, name) => parseFloat(element.style.getPropertyValue(name));
const box = card => Object.fromEntries(['left', 'top', 'width', 'height'].map(name => [name, number(card, name)]));
function close(actual, expected, message, tolerance = 0.00005) {
  assert.ok(Math.abs(actual - expected) <= tolerance, message + ': ' + actual + ' != ' + expected);
}

function assertPartition(f, items) {
  const plane = f.plane();
  const width = number(plane, 'width');
  const height = number(plane, 'height');
  assert.ok(width > 0 && height > 0);
  const gap = number(items[0].card, 'left') * 2;
  assert.ok(gap > 0 && gap <= 22.00001, 'Intentional dark separators');
  const rectangles = items.map(item => {
    const b = box(item.card);
    Object.values(b).forEach(value => assert.ok(Number.isFinite(value)));
    assert.ok(b.width > 0 && b.height > 0);
    const expanded = { left: b.left - gap / 2, top: b.top - gap / 2,
      right: b.left + b.width + gap / 2, bottom: b.top + b.height + gap / 2 };
    assert.ok(expanded.left >= -0.00005 && expanded.top >= -0.00005);
    assert.ok(expanded.right <= width + 0.00005 && expanded.bottom <= height + 0.00005);
    assert.equal(item.card.parentNode, plane);
    assert.equal(item.card.children.length, 1);
    assert.equal(item.card.firstElementChild, item.photo);
    return expanded;
  });
  let area = 0;
  rectangles.forEach((a, index) => {
    area += (a.right - a.left) * (a.bottom - a.top);
    rectangles.slice(index + 1).forEach(b => {
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      assert.ok(overlapX <= 0.00005 || overlapY <= 0.00005, 'Cells must be disjoint');
    });
  });
  close(area, width * height, 'Rows tile the complete plane, with no blank last row', width * height * 0.000001);
  return { width, height, rectangles, gap };
}

function retainedNodes(maps) {
  const nodes = new Set();
  const visited = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (value.nodeType) { nodes.add(value); return; }
    if (Object.prototype.toString.call(value) === '[object Map]') {
      value.forEach((entry, key) => { visit(key); visit(entry); });
    } else if (Array.isArray(value)) value.forEach(visit);
    else Object.values(value).forEach(visit);
  }
  maps.forEach(visit);
  return nodes;
}

// Read the actual camera keyframes, not a second hand-written camera trajectory.
function cameraPoses(f) {
  const keyframes = [...f.rules].find(rule => rule.type === 7 && rule.name === 'origami-wall-camera');
  assert.ok(keyframes);
  const result = [];
  for (const frame of keyframes.cssRules) {
    const transform = frame.style.getPropertyValue('transform');
    const match = /^translate3d\(var\((--[\w-]+)\), var\((--[\w-]+)\), 0\) rotateY\(([-\d.]+)deg\) rotateX\(([-\d.]+)deg\) scale\(([\d.]+)\)$/.exec(transform);
    assert.ok(match, 'Camera must preserve its coordinated transform order: ' + transform);
    const pose = [number(f.plane(), match[1]), number(f.plane(), match[2]), Number(match[3]), Number(match[4]), Number(match[5])];
    for (const key of frame.keyText.matchAll(/([\d.]+)%/g)) result.push({ percent: Number(key[1]), pose });
  }
  return result.sort((a, b) => a.percent - b.percent);
}

// CSS parent transform T * Ry * Rx * S, followed by root perspective. All
// tiles share this matrix; checking only their independent 2D boxes is not enough.
function project(x, y, pose, width, height, perspective) {
  const [panX, panY, yaw, pitch, scale] = pose;
  const a = yaw * Math.PI / 180;
  const b = pitch * Math.PI / 180;
  x *= scale;
  y *= scale;
  const pitchY = y * Math.cos(b);
  const pitchZ = y * Math.sin(b);
  const yawX = x * Math.cos(a) + pitchZ * Math.sin(a);
  const yawZ = -x * Math.sin(a) + pitchZ * Math.cos(a);
  assert.ok(perspective - yawZ > 0, 'No perspective horizon crosses the wall');
  const factor = perspective / (perspective - yawZ);
  return [width / 2 + (yawX + panX) * factor, height / 2 + (pitchY + panY) * factor];
}

function assertInsideQuad(point, quad) {
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    const cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
    assert.ok(cross >= -0.001, 'Viewport corner outside the projected wall: ' + JSON.stringify({ point, quad }));
  }
}

test('wall exposes the exact UMD lifecycle, capacity 12 and only the wall browser ID', t => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  const f = fixture(t);
  assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  assert.equal(f.effect.maxVisible, 12);
  assert.throws(() => descriptor.create({}), TypeError);
  const sibling = {};
  const browser = { OrigamiEffectStyles: { sibling } };
  vm.runInNewContext(source, { window: browser });
  assert.equal(browser.OrigamiEffectStyles.sibling, sibling);
  assert.deepEqual(Object.keys(browser.OrigamiEffectStyles).sort(), ['sibling', 'wall']);
  assert.equal(typeof browser.OrigamiEffectStyles.wall.create, 'function');
  assert.equal(f.gallery.children.length, 0, 'Creation is lazy until the initial layout');
});

test('1–12 photos tessellate a responsive oversized wall, including every small-album capacity', t => {
  const f = fixture(t);
  for (const [width, height] of [[1920, 1080], [390, 844], [900, 900], [3200, 300], [300, 3200], [8, 8]]) {
    f.resize(width, height);
    for (let count = 1; count <= 12; count++) {
      const items = Array.from({ length: count }, (_, i) => f.item(i % 2 ? 900 : 1600, i % 2 ? 1600 : 900));
      const originals = items.map(item => [item.url, item.width, item.height, item.photo.style.backgroundImage]);
      f.effect.layout(items);
      const geometry = assertPartition(f, items);
      assert.ok(geometry.width > width && geometry.height > height, 'The stage extends beyond both viewport axes');
      const rowOrigins = new Set(items.map(item => item.card.style.top));
      if (count === 12) {
        const expectedRows = height > width ? 4 : 3;
        assert.equal(rowOrigins.size, expectedRows);
        for (const top of rowOrigins) assert.equal(items.filter(item => item.card.style.top === top).length, 12 / expectedRows);
      }
      if (count === 1) {
        close(number(items[0].card, 'width') + geometry.gap, geometry.width, 'Singleton is a full-plane hero');
        close(number(items[0].card, 'height') + geometry.gap, geometry.height, 'Singleton is a full-plane hero');
      }
      assert.equal(f.gallery.querySelectorAll('.effect-photo').length, count);
      assert.equal(f.gallery.querySelectorAll('.wall-plane').length, 1);
      assert.deepEqual(items.map(item => [item.url, item.width, item.height, item.photo.style.backgroundImage]), originals);
      f.effect.settle([]);
      items.forEach(item => item.card.remove());
      assert.ok(f.maps.every(map => map.size === 0));
    }
  }
  // The engine intentionally leaves one album member available for replacement.
  for (let albumSize = 1; albumSize <= 8; albumSize++) {
    const count = Math.min(f.effect.maxVisible, Math.max(1, albumSize - 1));
    const items = Array.from({ length: count }, () => f.item());
    f.effect.layout(items);
    assertPartition(f, items);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, count, 'No photos are cloned to pad a small album');
    f.effect.settle([]);
    items.forEach(item => item.card.remove());
  }
});

test('the projected wall encloses all viewport corners throughout the actual pan/yaw/pitch/zoom keyframes', t => {
  const f = fixture(t);
  const items = Array.from({ length: 12 }, () => f.item());
  for (const [width, height] of [[1920, 1080], [390, 844], [1024, 768], [844, 390], [240, 240], [160, 120], [3200, 300], [300, 3200], [10000, 100], [100, 10000]]) {
    f.resize(width, height);
    f.effect.layout(items);
    const geometry = assertPartition(f, items);
    const perspective = number(f.gallery, '--wall-perspective');
    const poses = cameraPoses(f);
    assert.deepEqual(poses[0].pose, poses.at(-1).pose, 'The continuous loop has no seam');
    const corners = [[-geometry.width / 2, -geometry.height / 2], [geometry.width / 2, -geometry.height / 2],
      [geometry.width / 2, geometry.height / 2], [-geometry.width / 2, geometry.height / 2]];
    for (let segment = 0; segment < poses.length - 1; segment++) {
      for (let step = 0; step <= 100; step++) {
        // Easing reparametrizes t but cannot leave the sampled component ranges.
        const pose = poses[segment].pose.map((value, i) => value + (poses[segment + 1].pose[i] - value) * step / 100);
        const quad = corners.map(([x, y]) => project(x, y, pose, width, height, perspective));
        for (const point of [[0, 0], [width, 0], [width, height], [0, height]]) assertInsideQuad(point, quad);
        // The exact tiled geometry is projected with the same matrix, not with
        // twelve separate pans. Perspective keeps each expanded tile on-plane.
        for (const tile of geometry.rectangles) {
          const center = project((tile.left + tile.right) / 2 - geometry.width / 2,
            (tile.top + tile.bottom) / 2 - geometry.height / 2, pose, width, height, perspective);
          assertInsideQuad(center, quad);
        }
      }
    }
  }
});

test('layout is idempotent, reuses one plane, adapts on resize and does not touch excess items', t => {
  const f = fixture(t);
  const items = Array.from({ length: 13 }, () => f.item());
  const excess = items[12].card.outerHTML;
  f.effect.layout(items);
  const plane = f.plane();
  const initial = f.gallery.innerHTML;
  for (let i = 0; i < 10; i++) f.effect.layout(items);
  assert.equal(f.gallery.innerHTML, initial);
  f.effect.settle(items);
  assert.equal(f.gallery.innerHTML, initial);
  const previous = items[0].card.style.cssText;
  f.resize(390, 844);
  f.effect.layout(items);
  assert.equal(f.plane(), plane);
  assert.notEqual(items[0].card.style.cssText, previous);
  assertPartition(f, items.slice(0, 12));
  assert.equal(items[12].card.outerHTML, excess);
});

test('a gentle 3D replacement affects one cell while the same camera keeps moving', t => {
  const f = fixture(t);
  const items = Array.from({ length: 12 }, () => f.item());
  f.effect.layout(items);
  const plane = f.plane();
  const cameraState = plane.getAttribute('style');
  const outgoing = items[5];
  const outgoingGeometry = box(outgoing.card);
  const others = items.filter((_, index) => index !== 5).map(item => item.card.outerHTML);
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('inert', '');
  outgoing.card.setAttribute('aria-hidden', 'true');
  const incoming = f.item(900, 1600);
  items[5] = incoming;
  f.effect.layout(items);
  f.effect.transition({ outgoing, incoming, index: 5, items, reduced: false });
  assert.deepEqual(box(incoming.card), outgoingGeometry);
  assert.deepEqual(box(outgoing.card), outgoingGeometry);
  assert.ok(incoming.card.classList.contains('wall-entering'));
  assert.ok(outgoing.card.classList.contains('wall-leaving'));
  assert.equal(plane.getAttribute('style'), cameraState);
  assert.equal(f.plane(), plane);
  assert.deepEqual(items.filter((_, index) => index !== 5).map(item => item.card.outerHTML), others);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 13);
  f.effect.layout(items);
  assert.ok(incoming.card.classList.contains('wall-entering'), 'Layout must not restart the flip');
  f.resize(390, 844);
  f.effect.layout(items);
  assert.deepEqual(box(outgoing.card), box(incoming.card), 'A direct resize keeps both faces coordinated');
  outgoing.card.remove(); // Mirrors engine finish(): remove before settle().
  f.effect.settle(items);
  assert.equal(outgoing.card.className, 'effect-card effect-outgoing');
  assert.equal(outgoing.card.style.length, 0);
  assert.equal(outgoing.photo.className, 'effect-photo');
  assert.ok(outgoing.card.hasAttribute('inert'));
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.ok(!incoming.card.classList.contains('wall-entering'));
  assert.equal(f.plane(), plane);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 12);
  assert.ok(!retainedNodes(f.maps).has(outgoing.card));
  assert.ok(!retainedNodes(f.maps).has(outgoing.photo));
});

test('200 replacements release retired nodes from every strategy-owned Map and keep DOM bounded', t => {
  const f = fixture(t);
  const items = Array.from({ length: 12 }, () => f.item());
  f.effect.layout(items);
  assert.ok(f.maps.length > 0, 'The ownership probe must observe real strategy Maps');
  const plane = f.plane();
  for (let cycle = 0; cycle < 200; cycle++) {
    const index = cycle % items.length;
    const outgoing = items[index];
    const incoming = f.item(cycle % 2 ? 1000 : 1600, cycle % 2 ? 1600 : 1000);
    items[index] = incoming;
    f.effect.layout(items);
    f.effect.transition({ outgoing, incoming, index, items, reduced: false });
    assert.equal(f.gallery.querySelectorAll('.effect-card').length, 13);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 13);
    assert.ok(f.maps.every(map => map.size <= 13));
    outgoing.card.remove();
    f.effect.settle(items);
    assert.equal(f.gallery.querySelectorAll('.effect-card').length, 12);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 12);
    assert.equal(f.gallery.querySelectorAll('.wall-entering, .wall-leaving').length, 0);
    assert.equal(outgoing.card.style.length, 0);
    assert.equal(outgoing.photo.className, 'effect-photo');
    assert.ok([...retainedNodes(f.maps)].every(node => node.isConnected), 'No retired DOM remains in any Map');
    assert.ok(f.maps.every(map => map.size <= 12));
    assert.equal(f.plane(), plane);
  }
  f.effect.destroy();
  assert.ok(f.maps.every(map => map.size === 0));
  assert.equal(f.gallery.querySelectorAll('.wall-plane').length, 0);
  assert.equal(f.gallery.children.length, 12, 'Destroy returns engine-owned cards to the gallery for engine cleanup');
  items.forEach(item => { assert.equal(item.card.parentNode, f.gallery); item.card.remove(); });
  assert.equal(retainedNodes(f.maps).size, 0);
});

test('settle and destroy restore only owned styles/classes including priorities; destroy is terminal', t => {
  const f = fixture(t);
  const first = f.item();
  const second = f.item();
  f.gallery.style.setProperty('--wall-perspective', '301px', 'important');
  f.gallery.style.setProperty('color', 'red');
  f.gallery.classList.add('wall-ready');
  first.card.style.setProperty('left', '17px', 'important');
  first.card.style.setProperty('width', '31%');
  first.card.style.setProperty('color', 'blue');
  first.card.classList.add('wall-card', 'host-card');
  first.photo.classList.add('wall-photo', 'host-photo');
  const rootStyle = f.gallery.style.cssText;
  const rootClasses = f.gallery.className;
  const cardStyle = first.card.style.cssText;
  const cardClasses = first.card.className;
  const photo = first.photo.outerHTML;
  f.effect.layout([first, second]);
  f.effect.transition({ outgoing: second, incoming: first, index: 0, items: [first], reduced: false });
  f.effect.settle([first]); // Attached retired nodes are unwrapped, not deleted.
  assert.equal(second.card.parentNode, f.gallery);
  assert.equal(second.card.style.length, 0);
  assert.equal(second.card.className, 'effect-card');
  f.gallery.style.setProperty('outline', '1px solid white'); // Unowned host updates survive.
  f.effect.destroy();
  assert.equal(first.card.style.cssText, cardStyle);
  assert.equal(first.card.style.getPropertyPriority('left'), 'important');
  assert.equal(first.card.className, cardClasses);
  assert.equal(first.photo.outerHTML, photo);
  assert.equal(f.gallery.style.getPropertyPriority('--wall-perspective'), 'important');
  f.gallery.style.removeProperty('outline');
  assert.equal(f.gallery.style.cssText, rootStyle);
  assert.equal(f.gallery.className, rootClasses);
  assert.equal(first.card.parentNode, f.gallery);
  assert.ok(f.maps.every(map => map.size === 0));
  const final = f.gallery.outerHTML;
  f.effect.destroy();
  f.effect.layout([first, second]);
  f.effect.transition({ incoming: first, outgoing: second, reduced: false });
  f.effect.settle([]);
  assert.equal(f.gallery.outerHTML, final);
});

test('empty layout/settle and album reset release all stale ownership without reattaching retired cards', t => {
  const f = fixture(t, 0, 0);
  f.effect.layout();
  f.effect.layout([]);
  f.effect.transition(null);
  f.effect.transition({});
  const old = [f.item(0, NaN), f.item(-1, Infinity), f.item(1e9, 1)];
  f.effect.layout(old);
  assertPartition(f, old);
  old.forEach(item => item.card.remove());
  const fresh = f.item();
  f.effect.layout([fresh]);
  assert.ok(old.every(item => item.card.parentNode === null));
  assert.ok([...retainedNodes(f.maps)].every(node => node.isConnected));
  assert.ok(f.maps.every(map => map.size === 1));
  fresh.card.remove();
  f.effect.settle([]);
  assert.equal(f.plane(), null);
  assert.equal(f.gallery.children.length, 0);
  assert.equal(f.gallery.style.getPropertyValue('--wall-perspective'), '');
  assert.ok(!f.gallery.classList.contains('wall-ready'));
  assert.ok(f.maps.every(map => map.size === 0));
});

test('reduced motion settles immediately without entry/exit classes and no camera restart', t => {
  const f = fixture(t);
  const outgoing = f.item();
  f.effect.layout([outgoing]);
  const incoming = f.item();
  f.effect.layout([incoming]);
  const plane = f.plane();
  const style = plane.getAttribute('style');
  f.effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: true });
  for (const item of [outgoing, incoming]) {
    assert.ok(!item.card.classList.contains('wall-entering'));
    assert.ok(!item.card.classList.contains('wall-leaving'));
  }
  outgoing.card.remove();
  f.effect.settle([incoming]);
  assert.equal(plane.getAttribute('style'), style);
  assert.equal(f.plane(), plane);
});

test('strategy uses no timer, listener, network, storage, photo clone, or background mutation', t => {
  const f = fixture(t);
  const items = [f.item(), f.item()];
  const forbidden = () => { throw new Error('Forbidden strategy side effect'); };
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'XMLHttpRequest', 'WebSocket', 'addEventListener']) f.window[name] = forbidden;
  f.window.document.addEventListener = forbidden;
  Object.defineProperty(f.window, 'localStorage', { get: forbidden });
  Object.defineProperty(f.window, 'sessionStorage', { get: forbidden });
  const backgrounds = items.map(item => item.photo.style.backgroundImage);
  f.effect.layout(items);
  f.effect.transition({ outgoing: items[0], incoming: items[1], index: 0, items: [items[1]], reduced: false });
  f.effect.settle([items[1]]);
  f.effect.destroy();
  assert.deepEqual(items.map(item => item.photo.style.backgroundImage), backgrounds);
  assert.equal(f.gallery.querySelectorAll('*').length, 4);
  assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
  assert.doesNotMatch(source, /cloneNode|backgroundImage\s*=|\brequire\s*\(|\bimport\s/);
});

test('all CSS is wall-scoped; continuous motion belongs only to the plane and finite flips are genuinely 3D', t => {
  const f = fixture(t);
  const animations = [];
  const selectors = [];
  const media = [];
  function inspect(rules) {
    for (const rule of rules) {
      if (rule.selectorText) {
        rule.selectorText.split(',').forEach(selector => {
          assert.ok(selector.trim().startsWith(scope), selector);
          selectors.push(selector);
        });
      } else if (rule.type === 7) {
        assert.match(rule.name, /^origami-wall-/);
        animations.push(rule);
      } else if (rule.cssRules) {
        media.push(rule);
        inspect(rule.cssRules);
      }
    }
  }
  inspect(f.rules);
  assert.ok(selectors.length >= 10);
  assert.deepEqual(animations.map(rule => rule.name).sort(), ['origami-wall-camera', 'origami-wall-turn-in', 'origami-wall-turn-out']);
  assert.equal((css.match(/\binfinite\b/g) || []).length, 1);
  assert.match(css, /\.wall-ready \.wall-plane\s*\{[^}]*animation:\s*origami-wall-camera[^;]*infinite/);
  assert.match(css, /transform-style:\s*preserve-3d/);
  assert.match(css, /perspective:\s*var\(--wall-perspective/);
  assert.match(css, /backface-visibility:\s*hidden/);
  assert.match(css, /animation-iteration-count:\s*1/);
  assert.match(css, /var\(--effect-transition-duration/);
  for (const animation of animations.filter(rule => rule.name !== 'origami-wall-camera')) {
    for (const frame of animation.cssRules) assert.match(frame.style.getPropertyValue('transform'), /translateZ\([\d.]+px\) rotateY\(-?[\d.]+deg\)/);
  }
  const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
  assert.ok(reduced);
  const defaults = reduced.cssRules[0];
  assert.equal(defaults.style.getPropertyValue('animation'), 'none');
  assert.equal(defaults.style.getPropertyPriority('animation'), 'important');
  assert.equal(defaults.style.getPropertyValue('transition'), 'none');
  assert.equal(defaults.style.getPropertyValue('transform'), 'none');
  assert.equal(reduced.cssRules[1].style.getPropertyValue('opacity'), '0');
  assert.match(commonCSS, /\.photo-effects\.effect-paused \*/);
  assert.match(commonCSS, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(css, /url\s*\(|@import|blur\(/i);
});
