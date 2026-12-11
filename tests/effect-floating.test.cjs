'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/floating.js');

const source = fs.readFileSync(path.join(__dirname, '../beta/effects/floating.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../beta/effects/floating.css'), 'utf8');

function fixture(t, plugin = descriptor) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--floating"></div>');
  t.after(() => dom.window.close());
  const gallery = dom.window.document.querySelector('div');
  const effect = plugin.create({ window: dom.window, gallery, duration: 1600 });
  t.after(() => effect.destroy());
  let nextId = 0;
  function item(width = 1600, height = 900) {
    const card = dom.window.document.createElement('div');
    const photo = dom.window.document.createElement('div');
    card.className = 'effect-card unrelated-card';
    photo.className = 'effect-photo';
    photo.style.backgroundImage = 'url("https://example.invalid/test-photo.jpg")';
    card.appendChild(photo);
    gallery.appendChild(card);
    return { id: ++nextId, url: 'https://example.invalid/test-photo.jpg', width, height, card, photo };
  }
  return { dom, gallery, effect, item };
}

function custom(item, property) {
  return item.card.style.getPropertyValue('--floating-' + property);
}

function allRules(sheet, callback) {
  for (const rule of Array.from(sheet.cssRules || [])) {
    if (rule.type === 1) callback(rule);
    else if (rule.type !== 7 && rule.cssRules) allRules(rule, callback);
  }
}

test('floating exports the exact lifecycle and supports one to three full photographs', t => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.throws(() => descriptor.create(), TypeError);
  const { effect, gallery, item } = fixture(t);
  assert.equal(effect.maxVisible, 3);
  assert.deepEqual(Object.keys(effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  const items = [item(600, 1200), item(1800, 900), item(1000, 1000)];
  const originalNodes = Array.from(gallery.querySelectorAll('*'));
  const images = items.map(value => value.photo.style.backgroundImage);
  for (let count = 1; count <= 3; count++) {
    const visible = items.slice(0, count);
    effect.layout(visible);
    for (const value of visible) {
      assert.ok(value.card.classList.contains('floating-card'));
      assert.match(custom(value, 'x'), /^\d+%$/);
      assert.match(custom(value, 'slot-w'), /^\d+vw$/);
      assert.match(custom(value, 'slot-h'), /^\d+dvh$/);
      assert.equal(Number(custom(value, 'aspect')), value.width / value.height);
      assert.equal(value.photo.style.backgroundSize, 'contain');
      assert.match(value.photo.style.backgroundPosition, /^center(?: center)?$/);
      assert.equal(value.photo.style.backgroundRepeat, 'no-repeat');
      assert.ok(parseFloat(custom(value, 'period')) >= 30);
    }
    const snapshot = visible.map(value => [value.card.getAttribute('style'), value.photo.getAttribute('style')]);
    effect.layout(visible);
    assert.deepEqual(visible.map(value => [value.card.getAttribute('style'), value.photo.getAttribute('style')]), snapshot);
    effect.settle(visible);
    assert.deepEqual(Array.from(gallery.querySelectorAll('*')), originalNodes);
    assert.deepEqual(items.map(value => value.photo.style.backgroundImage), images);
  }
  assert.equal(gallery.querySelectorAll('img, canvas, iframe').length, 0);
});

test('floating fades only incoming/outgoing and retains outgoing geometry until settle', t => {
  const { effect, gallery, item } = fixture(t);
  const items = [item(600, 1200), item(), item(1200, 1200)];
  effect.layout(items);
  const outgoing = items[1];
  const outgoingStyle = outgoing.card.getAttribute('style');
  const neighborStyle = items[0].card.getAttribute('style');
  const incoming = item(900, 1500);
  items[1] = incoming;
  effect.layout(items);
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  effect.transition({ outgoing, incoming, index: 1, items, reduced: false });
  assert.equal(outgoing.card.getAttribute('style'), outgoingStyle);
  assert.equal(items[0].card.getAttribute('style'), neighborStyle);
  assert.ok(incoming.card.classList.contains('floating-entering'));
  assert.ok(outgoing.card.classList.contains('floating-leaving'));
  assert.ok(!items[0].card.classList.contains('floating-entering'));
  const nodes = gallery.querySelectorAll('*').length;
  effect.settle(items);
  assert.ok(!incoming.card.classList.contains('floating-entering'));
  assert.ok(!outgoing.card.classList.contains('floating-leaving'));
  assert.ok(outgoing.card.classList.contains('effect-outgoing'));
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.equal(gallery.querySelectorAll('*').length, nodes);
  assert.equal(incoming.photo.style.backgroundSize, 'contain');
  assert.match(custom(incoming, 'x'), /%$/);
  effect.settle(items);
  assert.equal(gallery.querySelectorAll('*').length, nodes);
});

test('floating restores only its own styles and classes on destroy, including retired cards', t => {
  const { effect, gallery, item } = fixture(t);
  const first = item();
  first.card.style.setProperty('--floating-x', '12%', 'important');
  first.card.style.color = 'red';
  first.photo.style.setProperty('background-size', 'cover', 'important');
  const background = first.photo.style.backgroundImage;
  effect.layout([first]);
  const replacement = item(800, 1400);
  effect.layout([replacement]);
  effect.transition({ outgoing: first, incoming: replacement, items: [replacement], index: 0 });
  effect.settle([replacement]);
  assert.equal(first.card.style.getPropertyValue('--floating-x'), '12%');
  assert.equal(first.card.style.getPropertyPriority('--floating-x'), 'important');
  assert.equal(first.photo.style.getPropertyValue('background-size'), 'cover');
  assert.equal(first.photo.style.getPropertyPriority('background-size'), 'important');
  assert.equal(first.photo.style.backgroundImage, background);
  assert.equal(first.card.style.color, 'red');
  assert.equal(first.card.className, 'effect-card unrelated-card');
  gallery.classList.add('owned-by-engine');
  replacement.card.classList.add('owned-by-viewer');
  replacement.card.style.zIndex = '7';
  const nodes = Array.from(gallery.querySelectorAll('*'));
  effect.destroy();
  effect.destroy();
  effect.layout([replacement]);
  effect.transition({ incoming: replacement });
  effect.settle([replacement]);
  assert.deepEqual(Array.from(gallery.querySelectorAll('*')), nodes);
  assert.equal(replacement.card.style.zIndex, '7');
  assert.ok(replacement.card.classList.contains('owned-by-viewer'));
  assert.ok(!replacement.card.classList.contains('floating-card'));
  assert.equal(custom(replacement, 'x'), '');
  assert.equal(replacement.photo.style.backgroundSize, '');
  assert.ok(gallery.classList.contains('photo-effects--floating'));
  assert.ok(gallery.classList.contains('owned-by-engine'));
});

test('floating tolerates empty input and absent/invalid dimensions', t => {
  const { effect, item } = fixture(t);
  assert.doesNotThrow(() => effect.layout([]));
  assert.doesNotThrow(() => effect.layout(null));
  assert.doesNotThrow(() => effect.transition());
  assert.doesNotThrow(() => effect.settle([]));
  for (const dimensions of [[undefined, undefined], [0, 900], [-1, 3], [Infinity, 4], [NaN, 8]]) {
    const value = item(...dimensions);
    value.width = dimensions[0];
    value.height = dimensions[1];
    effect.layout([value]);
    assert.equal(Number(custom(value, 'aspect')), 4 / 3);
    assert.ok(!value.card.getAttribute('style').includes('NaN'));
    effect.settle([]);
  }
});

test('floating keeps responsive card bounds inside the viewport throughout drift', t => {
  const { effect, item } = fixture(t);
  const viewports = [
    [320, 568], [390, 844], [640, 360], [641, 360], [768, 1024],
    [1024, 768], [1440, 900], [2560, 1080], [320, 180], [844, 390], [320, 100]
  ];
  const ratios = [0.12, 2 / 3, 1, 4 / 3, 16 / 9, 8];
  for (let count = 1; count <= 3; count++) {
    const items = Array.from({ length: count }, () => item());
    for (const ratio of ratios) {
      items.forEach(value => { value.width = ratio * 1000; value.height = 1000; });
      effect.layout(items);
      for (const [vw, vh] of viewports) {
        const narrow = vw <= 640 || vw / vh <= 4 / 5;
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
          const bounds = items.map(value => {
            const x = parseFloat(custom(value, narrow ? 'mobile-x' : 'x')) * vw / 100;
            const y = parseFloat(custom(value, narrow ? 'mobile-y' : 'y')) * vh / 100;
            const maxW = parseFloat(custom(value, narrow ? 'mobile-w' : 'slot-w')) * vw / 100;
            const maxH = parseFloat(custom(value, narrow ? 'mobile-h' : 'slot-h')) * vh / 100;
            const width = Math.min(maxW, maxH * ratio);
            const height = Math.min(maxH, maxW / ratio);
            const depth = Number(custom(value, 'depth')) + progress * 0.01;
            const radians = narrow ? 0 : (parseFloat(custom(value, 'tilt')) + progress * 0.6) * Math.PI / 180;
            const halfW = (Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians))) * depth / 2;
            const halfH = (Math.abs(height * Math.cos(radians)) + Math.abs(width * Math.sin(radians))) * depth / 2;
            const dx = Math.max(-vw / 100, Math.min(vw / 100, parseFloat(custom(value, 'drift-x')))) * progress;
            const dy = Math.max(-vh / 100, Math.min(vh / 100, parseFloat(custom(value, 'drift-y')))) * progress;
            return { left: x + dx - halfW, right: x + dx + halfW, top: y + dy - halfH, bottom: y + dy + halfH };
          });
          for (const box of bounds) {
            const label = `${count} cards; ${vw}x${vh}; ratio ${ratio}; progress ${progress}`;
            assert.ok(box.left >= 0 && box.right <= vw, 'horizontal bounds: ' + label);
            assert.ok(box.top >= 0 && box.bottom <= vh, 'vertical bounds: ' + label);
          }
          for (let index = 0; index < bounds.length - 1; index++) {
            const a = bounds[index];
            const b = bounds[index + 1];
            const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
              Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            const minArea = Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
            assert.ok(overlap / minArea < 0.1, 'cards must not substantially overlap');
          }
        }
      }
    }
    effect.settle([]);
  }
});

test('floating CSS scopes every selector and stops all animation for reduced motion', t => {
  const { dom, gallery, effect, item } = fixture(t);
  const style = dom.window.document.createElement('style');
  style.textContent = css;
  dom.window.document.head.appendChild(style);
  assert.ok(style.sheet.cssRules.length > 0);
  let count = 0;
  allRules(style.sheet, rule => {
    for (const selector of rule.selectorText.split(',')) {
      assert.ok(selector.trim().startsWith('.photo-effects.photo-effects--floating'), selector);
      count++;
    }
  });
  assert.ok(count >= 8);
  const reduced = Array.from(style.sheet.cssRules).find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
  assert.ok(reduced);
  assert.match(reduced.cssText, /animation:\s*none/);
  assert.match(reduced.cssText, /transition:\s*none/);
  assert.match(css, /background-size:\s*contain/);
  assert.match(css, /--effect-transition-duration,\s*1600ms/);
  assert.match(css, /clamp\(-1dvh,/);
  assert.match(css, /\.floating-card::after\s*\{[^}]*pointer-events:\s*none/s);
  assert.doesNotMatch(css, /\.floating-card\s*\{[^}]*pointer-events:\s*none/s);
  assert.doesNotMatch(css, /\burl\s*\(/);
  const outgoing = item();
  const incoming = item();
  effect.layout([outgoing]);
  effect.layout([incoming]);
  effect.transition({ outgoing, incoming, items: [incoming], index: 0, reduced: true });
  assert.ok(!incoming.card.classList.contains('floating-entering'));
  assert.ok(!outgoing.card.classList.contains('floating-leaving'));
  effect.settle([incoming]);
  assert.equal(gallery.querySelectorAll('.effect-photo').length, 2);
});

test('floating UMD preserves other registrations and has no timers, networking or global listeners', t => {
  const sentinel = {};
  const browser = { OrigamiEffectStyles: { existing: sentinel } };
  const forbidden = name => function () { throw new Error('Forbidden side effect: ' + name); };
  const sandbox = {
    window: browser,
    setTimeout: forbidden('setTimeout'), setInterval: forbidden('setInterval'),
    requestAnimationFrame: forbidden('requestAnimationFrame'), fetch: forbidden('fetch'),
    Image: forbidden('Image'), XMLHttpRequest: forbidden('XMLHttpRequest'),
    addEventListener: forbidden('addEventListener')
  };
  vm.runInNewContext(source, sandbox, { filename: 'floating.js' });
  assert.equal(browser.OrigamiEffectStyles.existing, sentinel);
  assert.equal(typeof browser.OrigamiEffectStyles.floating.create, 'function');
  const { effect, item, dom } = fixture(t, browser.OrigamiEffectStyles.floating);
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'XMLHttpRequest', 'addEventListener']) {
    dom.window[name] = forbidden(name);
  }
  const outgoing = item();
  const incoming = item();
  effect.layout([outgoing]);
  effect.layout([incoming]);
  effect.transition({ outgoing, incoming, items: [incoming], index: 0, reduced: false });
  effect.settle([incoming]);
  effect.destroy();
  assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|Image|XMLHttpRequest|addEventListener|localStorage|sessionStorage)\b/);
  assert.doesNotMatch(source, /\brequire\s*\(/);
  const cleanBrowser = {};
  vm.runInNewContext(source, { window: cleanBrowser });
  assert.equal(typeof cleanBrowser.OrigamiEffectStyles.floating.create, 'function');
});
