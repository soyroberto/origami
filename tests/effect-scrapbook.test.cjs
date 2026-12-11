'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/scrapbook.js');

const source = fs.readFileSync(path.join(__dirname, '../beta/effects/scrapbook.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../beta/effects/scrapbook.css'), 'utf8');

function fixture(width = 1440, height = 900) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--scrapbook"></div>');
  const window = dom.window;
  const gallery = window.document.querySelector('.photo-effects');
  let size = { width, height };
  gallery.getBoundingClientRect = () => ({ ...size, left: 0, top: 0, right: size.width, bottom: size.height });
  const effect = descriptor.create({ window, gallery, duration: 1600 });
  let sequence = 0;

  function item(photoWidth = 1600, photoHeight = 1000) {
    const card = window.document.createElement('div');
    card.className = 'effect-card';
    const photo = window.document.createElement('div');
    photo.className = 'effect-photo';
    photo.style.backgroundImage = 'url("https://example.invalid/fixture.jpg")';
    card.append(photo);
    gallery.append(card);
    return { id: 'scrapbook-' + sequence++, url: 'https://example.invalid/fixture.jpg', width: photoWidth, height: photoHeight, card, photo };
  }

  return { dom, window, gallery, effect, item, resize: (w, h) => { size = { width: w, height: h }; } };
}

function rotatedBounds(item, width, height) {
  const style = item.card.style;
  const cardWidth = parseFloat(style.width) * width / 100;
  const cardHeight = parseFloat(style.height) * height / 100;
  const centerX = parseFloat(style.left) * width / 100;
  const centerY = parseFloat(style.top) * height / 100;
  const angle = parseFloat(style.getPropertyValue('--scrapbook-angle')) * Math.PI / 180;
  const extentX = Math.abs(cardWidth * Math.cos(angle)) + Math.abs(cardHeight * Math.sin(angle));
  const extentY = Math.abs(cardWidth * Math.sin(angle)) + Math.abs(cardHeight * Math.cos(angle));
  return { left: centerX - extentX / 2, right: centerX + extentX / 2, top: centerY - extentY / 2, bottom: centerY + extentY / 2, cardWidth, cardHeight };
}

function assertInside(item, width, height) {
  const box = rotatedBounds(item, width, height);
  for (const value of Object.values(box)) assert.ok(Number.isFinite(value));
  assert.ok(box.cardWidth > 0 && box.cardHeight > 0);
  assert.ok(box.left >= -0.01 && box.top >= -0.01, JSON.stringify(box));
  assert.ok(box.right <= width + 0.01 && box.bottom <= height + 0.01, JSON.stringify(box));
  return box;
}

test('CommonJS descriptor provides the exact lifecycle and fixed capacity', () => {
  const f = fixture();
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  assert.equal(f.effect.maxVisible, 3);
  assert.ok(Number.isInteger(f.effect.maxVisible));
  assert.ok(f.effect.maxVisible >= 1 && f.effect.maxVisible <= 4);
  f.effect.destroy();
  f.window.close();
});

test('browser UMD registers scrapbook without replacing sibling styles', () => {
  const sibling = { create() {} };
  const browser = { OrigamiEffectStyles: { sibling } };
  vm.runInNewContext(source, { window: browser });
  assert.equal(browser.OrigamiEffectStyles.sibling, sibling);
  assert.equal(typeof browser.OrigamiEffectStyles.scrapbook.create, 'function');
  const emptyBrowser = {};
  vm.runInNewContext(source, { window: emptyBrowser });
  assert.equal(typeof emptyBrowser.OrigamiEffectStyles.scrapbook.create, 'function');
});

test('1–3 full photographs fit rotated viewport bounds in wide and tall scenes', () => {
  const f = fixture();
  const sizes = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 568], [844, 390], [240, 240], [160, 120]];
  const ratios = [[1800, 1200], [1200, 1800], [1200, 1200], [4000, 700], [700, 4000]];
  for (const [width, height] of sizes) {
    f.resize(width, height);
    for (let count = 1; count <= 3; count++) {
      for (let offset = 0; offset < ratios.length; offset++) {
        const items = Array.from({ length: count }, (_, index) => f.item(...ratios[(offset + index) % ratios.length]));
        f.effect.layout(items);
        const boxes = items.map(item => {
          const box = assertInside(item, width, height);
          const mat = parseFloat(item.card.style.getPropertyValue('--scrapbook-mat'));
          assert.ok(mat > 0);
          assert.ok(Math.abs((box.cardWidth - 2 * mat) / (box.cardHeight - 2 * mat) - item.width / item.height) < 0.005);
          assert.equal(item.photo.style.backgroundSize, 'contain');
          assert.equal(item.photo.style.backgroundRepeat, 'no-repeat');
          assert.equal(item.photo.style.inset, 'var(--scrapbook-mat)');
          return box;
        });
        // Disjoint rotated bounds are stronger than merely avoiding complete occlusion.
        for (let a = 0; a < boxes.length; a++) {
          for (let b = a + 1; b < boxes.length; b++) {
            const first = boxes[a];
            const second = boxes[b];
            assert.ok(first.right <= second.left || second.right <= first.left || first.bottom <= second.top || second.bottom <= first.top);
          }
        }
        f.effect.settle([]);
        items.forEach(item => item.card.remove());
      }
    }
  }
  f.window.close();
});

test('small albums use generous one- and two-photo slots without duplicate nodes', () => {
  const f = fixture(1440, 900);
  const first = f.item(1600, 1000);
  const second = f.item(1000, 1600);
  second.card.remove();
  f.effect.layout([first]);
  assert.equal(parseFloat(first.card.style.left), 50);
  assert.equal(parseFloat(first.card.style.top), 50);
  assert.ok(parseFloat(first.card.style.width) >= 60);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 1);
  f.gallery.append(second.card);
  f.effect.layout([first, second]);
  assert.ok(parseFloat(first.card.style.left) < 50);
  assert.ok(parseFloat(second.card.style.left) > 50);
  assert.ok(parseFloat(first.card.style.width) > 35);
  assert.ok(parseFloat(second.card.style.height) > 60);
  assert.ok(parseFloat(first.card.style.getPropertyValue('--scrapbook-angle')) < 0);
  assert.ok(parseFloat(second.card.style.getPropertyValue('--scrapbook-angle')) > 0);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 2);
  f.effect.destroy();
  f.window.close();
});

test('layout is idempotent and resize recomputes slots without appending nodes', () => {
  const f = fixture();
  const items = [f.item(), f.item(900, 1500), f.item(1000, 1000)];
  f.effect.layout(items);
  const first = f.gallery.innerHTML;
  for (let iteration = 0; iteration < 10; iteration++) f.effect.layout(items);
  assert.equal(f.gallery.innerHTML, first);
  const previousTop = items[1].card.style.top;
  f.resize(390, 844);
  f.effect.layout(items);
  assert.notEqual(items[1].card.style.top, previousTop);
  items.forEach(item => assertInside(item, 390, 844));
  assert.equal(f.gallery.children.length, 3);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 3);
  f.effect.destroy();
  f.window.close();
});

test('entry and exit are finite CSS states; outgoing geometry and nodes remain intact', () => {
  const f = fixture();
  const items = [f.item(), f.item(900, 1500), f.item()];
  f.effect.layout(items);
  const outgoing = items[1];
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  outgoing.card.setAttribute('inert', '');
  const outgoingStyle = outgoing.card.getAttribute('style');
  const incoming = f.item(1800, 1200);
  items[1] = incoming;
  f.effect.layout(items);
  f.effect.transition({ outgoing, incoming, index: 1, items, reduced: false });
  assert.ok(incoming.card.classList.contains('scrapbook-entering'));
  assert.ok(outgoing.card.classList.contains('scrapbook-leaving'));
  assert.equal(outgoing.card.getAttribute('style'), outgoingStyle);
  assert.equal(f.gallery.children.length, 4);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 4);
  f.effect.settle(items);
  assert.ok(!incoming.card.classList.contains('scrapbook-entering'));
  assert.ok(!outgoing.card.classList.contains('scrapbook-leaving'));
  assert.ok(!outgoing.card.classList.contains('scrapbook-card'));
  assert.ok(outgoing.card.classList.contains('effect-outgoing'));
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.ok(outgoing.card.hasAttribute('inert'));
  assert.equal(outgoing.card.parentNode, f.gallery);
  assert.ok(incoming.card.style.width);
  f.effect.destroy();
  f.window.close();
});

test('defensive reduced-motion transition does not add animation classes', () => {
  const f = fixture();
  const outgoing = f.item();
  const incoming = f.item();
  f.effect.layout([outgoing]);
  f.effect.layout([incoming]);
  f.effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: true });
  for (const item of [outgoing, incoming]) {
    assert.ok(!item.card.classList.contains('scrapbook-entering'));
    assert.ok(!item.card.classList.contains('scrapbook-leaving'));
  }
  f.effect.settle([incoming]);
  f.effect.destroy();
  f.window.close();
});

test('destroy restores only plugin-owned changes and tolerates repeated cleanup', () => {
  const f = fixture();
  const item = f.item();
  item.card.classList.add('keep-card');
  item.card.style.setProperty('left', '17px', 'important');
  item.card.style.setProperty('color', 'red');
  item.photo.classList.add('keep-photo');
  item.photo.style.setProperty('background-size', 'cover', 'important');
  item.photo.style.setProperty('inset', '0px');
  const cardStyle = item.card.style.cssText;
  const photoStyle = item.photo.style.cssText;
  const rootMarkup = f.gallery.outerHTML;
  f.effect.layout([item]);
  f.effect.transition({ incoming: item, outgoing: null, items: [item], index: 0, reduced: false });
  f.effect.destroy();
  assert.equal(item.card.style.cssText, cardStyle);
  assert.equal(item.photo.style.cssText, photoStyle);
  assert.equal(item.card.className, 'effect-card keep-card');
  assert.equal(item.photo.className, 'effect-photo keep-photo');
  assert.equal(f.gallery.outerHTML, rootMarkup);
  f.effect.destroy();
  f.effect.layout([item]);
  f.effect.transition({ incoming: item });
  f.effect.settle([item]);
  assert.equal(f.gallery.outerHTML, rootMarkup);
  f.window.close();
});

test('repeated replacement cycles neither accumulate decorations nor retain retired styles', () => {
  const f = fixture();
  const items = [f.item(), f.item(), f.item()];
  f.effect.layout(items);
  for (let cycle = 0; cycle < 60; cycle++) {
    const index = cycle % items.length;
    const outgoing = items[index];
    const incoming = f.item(cycle % 2 ? 1000 : 1600, cycle % 2 ? 1600 : 1000);
    items[index] = incoming;
    f.effect.layout(items);
    f.effect.transition({ outgoing, incoming, index, items, reduced: false });
    f.effect.settle(items);
    assert.equal(outgoing.card.className, 'effect-card');
    assert.equal(outgoing.card.style.length, 0);
    assert.equal(outgoing.photo.className, 'effect-photo');
    outgoing.card.remove();
    assert.equal(f.gallery.children.length, 3);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 3);
    assert.equal(f.gallery.querySelectorAll('.scrapbook-entering, .scrapbook-leaving').length, 0);
  }
  f.effect.destroy();
  f.window.close();
});

test('invalid metadata, empty albums, and hidden galleries have safe finite geometry', () => {
  const f = fixture(0, 0);
  f.effect.layout([]);
  f.effect.settle([]);
  const items = [f.item(0, NaN), f.item(-1, Infinity), f.item(1e9, 1)];
  f.effect.layout(items);
  items.forEach(item => assertInside(item, f.window.innerWidth, f.window.innerHeight));
  f.effect.settle(items);
  f.effect.destroy();
  f.window.close();
});

test('plugin uses no timers, network, Image, storage, or global listeners', () => {
  const f = fixture();
  const items = [f.item(), f.item()];
  const forbidden = () => { throw new Error('Forbidden side effect'); };
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'XMLHttpRequest', 'WebSocket', 'addEventListener']) {
    f.window[name] = forbidden;
  }
  f.window.document.addEventListener = forbidden;
  Object.defineProperty(f.window, 'localStorage', { get: forbidden });
  Object.defineProperty(f.window, 'sessionStorage', { get: forbidden });
  // Browser evaluation has no Node globals or timer/network APIs to fall back to.
  const browser = { OrigamiEffectStyles: {} };
  vm.runInNewContext(source, { window: browser, setTimeout: forbidden, setInterval: forbidden, requestAnimationFrame: forbidden, fetch: forbidden, Image: forbidden });
  const effect = browser.OrigamiEffectStyles.scrapbook.create({ window: f.window, gallery: f.gallery, duration: 1600 });
  const initialNodes = f.gallery.querySelectorAll('*').length;
  const photos = items.map(item => item.photo.style.backgroundImage);
  effect.layout(items);
  effect.transition({ outgoing: items[0], incoming: items[1], items: [items[1]], index: 0, reduced: false });
  effect.settle([items[1]]);
  effect.destroy();
  assert.equal(f.gallery.querySelectorAll('*').length, initialNodes);
  assert.deepEqual(items.map(item => item.photo.style.backgroundImage), photos);
  assert.doesNotMatch(source, /\brequire\s*\(|\bimport\s|\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|localStorage|sessionStorage)\s*\(/);
  f.effect.destroy();
  f.window.close();
});

test('all CSS selectors are scoped; entry is finite and reduced motion disables animation', () => {
  const dom = new JSDOM('<!doctype html><style></style>');
  const style = dom.window.document.querySelector('style');
  style.textContent = css;
  let scopedSelectors = 0;
  let reducedMotion = false;
  const animations = new Set();
  function checkRules(rules) {
    for (const rule of rules) {
      if (rule.selectorText) {
        for (const selector of rule.selectorText.split(',')) {
          assert.ok(selector.trim().startsWith('.photo-effects.photo-effects--scrapbook'), selector);
          scopedSelectors++;
        }
      }
      if (rule.type === 7) {
        assert.ok(rule.name.startsWith('origami-scrapbook-'));
        animations.add(rule.name);
      } else if (rule.cssRules) {
        if (rule.conditionText && rule.conditionText.includes('prefers-reduced-motion: reduce')) {
          reducedMotion = true;
          for (const child of rule.cssRules) {
            assert.equal(child.style.getPropertyValue('animation'), 'none');
            assert.equal(child.style.getPropertyPriority('animation'), 'important');
            assert.equal(child.style.getPropertyValue('transition'), 'none');
          }
        }
        checkRules(rule.cssRules);
      }
    }
  }
  checkRules(style.sheet.cssRules);
  assert.ok(scopedSelectors >= 8);
  assert.equal(reducedMotion, true);
  assert.deepEqual([...animations].sort(), ['origami-scrapbook-deposit', 'origami-scrapbook-remove']);
  assert.doesNotMatch(css, /\binfinite\b|url\s*\(|@import/i);
  assert.match(css, /--effect-transition-duration,\s*1600ms/);
  assert.match(css, /background-size:\s*contain/);
  assert.match(css, /\.scrapbook-card\s*\{[^}]*animation:\s*none;/);
  dom.window.close();
});
