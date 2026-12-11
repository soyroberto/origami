'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/panels.js');

const javascript = fs.readFileSync(path.join(__dirname, '../beta/effects/panels.js'), 'utf8');
const stylesheet = fs.readFileSync(path.join(__dirname, '../beta/effects/panels.css'), 'utf8');
const scope = '.photo-effects.photo-effects--panels';
const motionClasses = ['panels-entering', 'panels-leaving', 'panels-open-x', 'panels-open-y'];

function fixture(count = 4) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--panels"></div>');
  const gallery = dom.window.document.querySelector('.photo-effects');
  const items = Array.from({ length: count }, (_, index) => item(dom.window.document, gallery, index));
  const calls = [];
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'addEventListener']) {
    dom.window[name] = function () {
      calls.push(name);
      throw new Error('Unexpected plugin side effect: ' + name);
    };
  }
  const effect = descriptor.create({ window: dom.window, gallery, duration: 725 });
  return { dom, gallery, items, effect, calls };
}

function item(document, gallery, index) {
  const card = document.createElement('div');
  card.className = 'effect-card host-card';
  card.setAttribute('data-host', String(index));
  const photo = document.createElement('div');
  photo.className = 'effect-photo host-photo';
  photo.style.backgroundImage = 'url("https://example.invalid/panel-' + index + '.jpg")';
  card.append(photo);
  gallery.append(card);
  return {
    id: 'photo-' + index,
    url: 'https://example.invalid/panel-' + index + '.jpg',
    width: index % 2 ? 900 : 1600,
    height: index % 2 ? 1600 : 900,
    card,
    photo
  };
}

function close(f) {
  f.effect.destroy();
  f.dom.window.close();
}

function number(length, total) {
  if (/^-?[\d.]+%$/.test(length)) return parseFloat(length) * total / 100;
  const match = /^calc\((-?[\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(length);
  assert.ok(match, 'Expected percentage or pixel-adjusted percentage, received ' + length);
  return Number(match[1]) * total / 100 + (match[2] === '+' ? 1 : -1) * Number(match[3]);
}

function geometry(card, portrait = false, width = 1600, height = 900) {
  const prefix = portrait ? '--panels-portrait-' : '--panels-';
  const value = name => card.style.getPropertyValue(prefix + name);
  return {
    x: number(value('left'), width),
    y: number(value('top'), height),
    width: number(value('width'), width),
    height: number(value('height'), height)
  };
}

function assertClose(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 0.000001, message + ': ' + actual + ' != ' + expected);
}

function assertCompletePartition(rectangles, width, height) {
  const expanded = rectangles.map(rectangle => {
    const right = rectangle.x + rectangle.width;
    const bottom = rectangle.y + rectangle.height;
    assert.ok(rectangle.x >= 0 && rectangle.y >= 0, 'No negative origin');
    assert.ok(rectangle.width > 0 && rectangle.height > 0, 'Positive panel area');
    assert.ok(right <= width + 0.000001 && bottom <= height + 0.000001, 'Inside viewport');
    return {
      left: rectangle.x > 0.000001 ? rectangle.x - 2 : 0,
      top: rectangle.y > 0.000001 ? rectangle.y - 2 : 0,
      right: right < width - 0.000001 ? right + 2 : width,
      bottom: bottom < height - 0.000001 ? bottom + 2 : height
    };
  });
  let totalArea = 0;
  expanded.forEach((a, index) => {
    totalArea += (a.right - a.left) * (a.bottom - a.top);
    expanded.slice(index + 1).forEach((b, offset) => {
      const other = rectangles[index + offset + 1];
      const horizontalOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const verticalOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      assert.ok(horizontalOverlap <= 0.000001 || verticalOverlap <= 0.000001, 'No overlapping panels');
      if (verticalOverlap > 0.000001 && Math.abs(a.right - b.left) < 0.000001) {
        assertClose(other.x - rectangles[index].x - rectangles[index].width, 4, 'Vertical separator');
      }
      if (horizontalOverlap > 0.000001 && Math.abs(a.bottom - b.top) < 0.000001) {
        assertClose(other.y - rectangles[index].y - rectangles[index].height, 4, 'Horizontal separator');
      }
    });
  });
  assertClose(totalArea, width * height, 'Panels cover the viewport except intentional 4px separators');
}

test('exports the exact lifecycle and maxVisible 4, independently of album size', () => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  for (let count = 1; count <= 4; count += 1) {
    const f = fixture(count);
    assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
    assert.equal(f.effect.maxVisible, 4);
    assert.ok(Number.isInteger(f.effect.maxVisible));
    close(f);
  }
  assert.throws(() => descriptor.create({}), TypeError);
});

for (let count = 1; count <= 4; count += 1) {
  test('complete responsive geometry for ' + count + ' visible photograph(s)', () => {
    const f = fixture(count);
    try {
      const images = f.items.map(entry => entry.photo.style.backgroundImage);
      f.effect.layout(f.items);
      for (const [portrait, width, height] of [[false, 1600, 900], [true, 390, 844], [true, 900, 1600]]) {
        const rectangles = f.items.map(entry => geometry(entry.card, portrait, width, height));
        assertCompletePartition(rectangles, width, height);
        if (portrait) rectangles.forEach(rectangle => assertClose(rectangle.width, width, 'Portrait full-width band'));
        if (!portrait && count === 4) {
          assert.equal(new Set(rectangles.map(rectangle => rectangle.x)).size, 2);
          assert.equal(new Set(rectangles.map(rectangle => rectangle.y)).size, 2);
        }
        if (!portrait && count === 3) assertClose(rectangles[0].height, height, 'Three-panel hero is full-height');
      }
      f.items.forEach((entry, index) => {
        assert.equal(entry.photo.style.backgroundImage, images[index]);
        assert.equal(entry.width, index % 2 ? 900 : 1600);
        assert.equal(entry.height, index % 2 ? 1600 : 900);
      });
    } finally {
      close(f);
    }
  });
}

test('layout and settle are idempotent and never duplicate nodes or photographs', () => {
  const f = fixture(4);
  try {
    const originalNodes = [...f.gallery.querySelectorAll('*')];
    const root = f.gallery.outerHTML;
    f.effect.layout(f.items);
    const initial = f.gallery.outerHTML;
    for (let iteration = 0; iteration < 10; iteration += 1) f.effect.layout(f.items);
    assert.equal(f.gallery.outerHTML, initial);
    f.effect.settle(f.items);
    f.effect.settle(f.items);
    assert.equal(f.gallery.outerHTML, initial);
    assert.deepEqual([...f.gallery.querySelectorAll('*')], originalNodes);
    assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 4);
    f.effect.destroy();
    // Empty style attributes are harmless DOM bookkeeping; styles and classes are restored.
    for (const entry of f.items) {
      assert.equal(entry.card.style.length, 0);
      entry.card.removeAttribute('style');
    }
    assert.equal(f.gallery.outerHTML, root);
    assert.deepEqual(f.calls, []);
  } finally {
    close(f);
  }
});

test('reveal is local, alternates its central axis, and preserves outgoing geometry until settle', () => {
  const f = fixture(4);
  try {
    f.effect.layout(f.items);
    const rootStyle = f.gallery.style.cssText;
    for (let cycle = 0; cycle < 6; cycle += 1) {
      const outgoing = f.items[1];
      const previousGeometry = geometry(outgoing.card);
      const previousStyle = outgoing.card.style.cssText;
      const unchanged = [f.items[0], f.items[2], f.items[3]].map(entry => entry.card.outerHTML);
      outgoing.card.classList.add('effect-outgoing');
      outgoing.card.setAttribute('aria-hidden', 'true');
      outgoing.card.setAttribute('inert', '');
      const incoming = item(f.dom.window.document, f.gallery, 10 + cycle);
      f.items[1] = incoming;
      f.effect.layout(f.items);
      f.effect.transition({ outgoing, incoming, index: 1, items: f.items, reduced: false });
      assert.equal(outgoing.card.style.cssText, previousStyle);
      assert.deepEqual(geometry(incoming.card), previousGeometry);
      assert.ok(incoming.card.classList.contains('panels-entering'));
      assert.ok(incoming.card.classList.contains(cycle % 2 ? 'panels-open-y' : 'panels-open-x'));
      assert.ok(!incoming.card.classList.contains(cycle % 2 ? 'panels-open-x' : 'panels-open-y'));
      assert.ok(outgoing.card.classList.contains('panels-leaving'));
      assert.equal(incoming.card.style.transform, '');
      assert.equal(outgoing.card.style.transform, '');
      assert.equal(f.gallery.style.cssText, rootStyle);
      assert.deepEqual([f.items[0], f.items[2], f.items[3]].map(entry => entry.card.outerHTML), unchanged);
      assert.equal(f.gallery.children.length, 5, 'The plugin must not remove the outgoing card');
      f.effect.layout(f.items);
      assert.ok(incoming.card.classList.contains('panels-entering'), 'Resize must not restart the animation');
      f.effect.settle(f.items);
      for (const name of motionClasses) {
        assert.ok(!incoming.card.classList.contains(name));
        assert.ok(!outgoing.card.classList.contains(name));
      }
      assert.deepEqual(geometry(incoming.card), previousGeometry);
      assert.equal(outgoing.card.style.length, 0, 'Discarded cards release plugin declarations');
      assert.ok(outgoing.card.classList.contains('effect-outgoing'));
      assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
      assert.ok(outgoing.card.hasAttribute('inert'));
      assert.equal(f.gallery.children.length, 5, 'Only the engine removes cards');
      outgoing.card.remove();
    }
    assert.deepEqual(f.calls, []);
  } finally {
    close(f);
  }
});

test('reduced motion does not enter an animation and ordinary layout/settle work without transition', () => {
  const f = fixture(2);
  try {
    f.effect.layout(f.items);
    const outgoing = f.items[0];
    const incoming = item(f.dom.window.document, f.gallery, 20);
    f.items[0] = incoming;
    f.effect.layout(f.items);
    f.effect.transition({ outgoing, incoming, index: 0, items: f.items, reduced: true });
    for (const entry of [outgoing, incoming]) {
      motionClasses.forEach(name => assert.ok(!entry.card.classList.contains(name)));
    }
    f.effect.settle(f.items);
    outgoing.card.remove();
    f.effect.layout(f.items);
    f.effect.settle(f.items);
    assertCompletePartition(f.items.map(entry => geometry(entry.card)), 1600, 900);
    assert.deepEqual(f.calls, []);
  } finally {
    close(f);
  }
});

test('destroy restores owned state, preserves host state and is terminal and repeatable', () => {
  const f = fixture(2);
  try {
    const first = f.items[0];
    f.gallery.style.setProperty('--effect-transition-duration', '725ms');
    f.gallery.classList.add('effect-transitioning', 'host-root');
    first.card.style.setProperty('--panels-width', '17%', 'important');
    first.card.style.setProperty('opacity', '0.8');
    first.card.classList.add('panels-card', 'panels-open-x');
    first.photo.classList.add('panels-photo');
    const initialCard = first.card.style.cssText;
    const initialClasses = first.card.className;
    const initialPhoto = first.photo.outerHTML;
    const rootClasses = f.gallery.className;
    const rootStyle = f.gallery.style.cssText;
    const originalNodes = [...f.gallery.querySelectorAll('*')];
    f.effect.layout(f.items);
    f.effect.transition({ incoming: first, outgoing: f.items[1], reduced: false });
    f.effect.destroy();
    f.effect.destroy();
    assert.equal(first.card.style.cssText, initialCard);
    assert.equal(first.card.style.getPropertyPriority('--panels-width'), 'important');
    assert.deepEqual(new Set(first.card.classList), new Set(initialClasses.split(' ')));
    assert.equal(first.photo.outerHTML, initialPhoto);
    assert.equal(f.gallery.className, rootClasses);
    assert.equal(f.gallery.style.cssText, rootStyle);
    assert.deepEqual([...f.gallery.querySelectorAll('*')], originalNodes);
    const afterDestroy = f.gallery.outerHTML;
    f.effect.layout(f.items);
    f.effect.transition({ incoming: first, outgoing: f.items[1], reduced: false });
    f.effect.settle(f.items);
    assert.equal(f.gallery.outerHTML, afterDestroy);
    assert.deepEqual(f.calls, []);
  } finally {
    close(f);
  }
});

test('empty layouts are safe and surplus entries remain untouched', () => {
  const f = fixture(5);
  try {
    const fifth = f.items[4].card.outerHTML;
    f.effect.layout();
    f.effect.layout([]);
    f.effect.layout(f.items);
    assert.equal(f.items[4].card.outerHTML, fifth);
    f.effect.transition(null);
    f.effect.transition({});
    f.effect.settle([]);
    f.items.forEach(entry => assert.equal(entry.card.style.length, 0));
  } finally {
    close(f);
  }
});

test('UMD registers only panels in the browser and preserves existing styles', () => {
  const existing = {};
  const window = { OrigamiEffectStyles: { existing } };
  vm.runInNewContext(javascript, { window });
  assert.equal(window.OrigamiEffectStyles.existing, existing);
  assert.equal(typeof window.OrigamiEffectStyles.panels.create, 'function');
  assert.deepEqual(Object.keys(window.OrigamiEffectStyles).sort(), ['existing', 'panels']);
  const freshWindow = {};
  vm.runInNewContext(javascript, { window: freshWindow });
  const f = fixture(1);
  try {
    const effect = freshWindow.OrigamiEffectStyles.panels.create({ window: f.dom.window, gallery: f.gallery, duration: 725 });
    effect.layout(f.items);
    assert.equal(effect.maxVisible, 4);
    effect.settle(f.items);
    effect.destroy();
  } finally {
    close(f);
  }
});

test('CSS is fully scoped, uses finite clip-only animations, and disables them for reduced motion', () => {
  const dom = new JSDOM('<!doctype html><style></style>');
  try {
    const style = dom.window.document.querySelector('style');
    style.textContent = stylesheet;
    const media = [];
    const keyframes = [];
    let selectors = 0;
    function inspect(rules) {
      for (const rule of rules) {
        if (rule.type === 1) {
          selectors += 1;
          rule.selectorText.split(',').forEach(selector => assert.ok(selector.trim().startsWith(scope + ' '), selector));
        } else if (rule.type === 4) {
          media.push(rule);
          inspect(rule.cssRules);
        } else if (rule.type === 7) {
          keyframes.push(rule);
          assert.match(rule.name, /^origami-panels-open-[xy]$/);
          for (const frame of rule.cssRules) {
            assert.equal(frame.style.length, 1);
            assert.equal(frame.style[0], 'clip-path');
          }
        } else {
          assert.fail('Unexpected CSS rule type ' + rule.type);
        }
      }
    }
    inspect(style.sheet.cssRules);
    assert.ok(selectors >= 6);
    assert.equal(keyframes.length, 2);
    assert.match(stylesheet, /inset\(0 50% 0 50%\)/);
    assert.match(stylesheet, /inset\(50% 0 50% 0\)/);
    assert.match(stylesheet, /var\(--effect-transition-duration, 1600ms\)/);
    assert.match(stylesheet, /animation-iteration-count:\s*1/);
    assert.match(stylesheet, /background-size:\s*cover/);
    assert.ok(media.some(rule => rule.conditionText === '(orientation: portrait)'));
    const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
    assert.ok(reduced);
    assert.equal(reduced.cssRules[0].style.getPropertyValue('animation'), 'none');
    assert.equal(reduced.cssRules[0].style.getPropertyValue('clip-path'), 'none');
    assert.doesNotMatch(stylesheet, /(?:blur\(|url\(|@import|transform\s*:|infinite)/i);
    assert.doesNotMatch(javascript, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
    assert.doesNotMatch(javascript, /(?:createElement|appendChild|insertAdjacentHTML|\.remove\(|backgroundImage\s*=)/);
  } finally {
    dom.window.close();
  }
});
