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
const commonCSS = fs.readFileSync(path.join(__dirname, '../beta/photo-effects.css'), 'utf8');
const edges = ['left', 'top', 'width', 'height'];
const motion = ['panels-moving', 'panels-entering', 'panels-leaving'];

function makeItem(f, id) {
  const card = f.w.document.createElement('div');
  const photo = f.w.document.createElement('div');
  card.className = 'effect-card host-card';
  photo.className = 'effect-photo host-photo';
  const url = 'photos/panels-' + id + '.jpg';
  photo.style.backgroundImage = 'url("' + url + '")';
  card.append(photo);
  f.gallery.append(card);
  return { id, url, width: id % 2 ? 900 : 1600, height: id % 2 ? 1600 : 900, card, photo };
}

function fixture(t, count = 4, width = 1600, height = 900) {
  const dom = new JSDOM('<!doctype html><style></style><div class="photo-effects photo-effects--panels host-gallery"></div>', {
    runScripts: 'outside-only'
  });
  const w = dom.window, gallery = w.document.querySelector('.photo-effects');
  w.document.querySelector('style').textContent = commonCSS + '\n' + stylesheet;
  const maps = [], calls = [], originals = {};
  const NativeMap = w.Map;
  w.Map = class extends NativeMap {
    constructor(...args) { super(...args); maps.push(this); }
  };
  w.eval(javascript);
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image', 'addEventListener']) {
    originals[name] = w[name];
    w[name] = () => { calls.push(name); throw new Error('Unexpected strategy side effect: ' + name); };
  }
  const dimensions = { width, height };
  gallery.getBoundingClientRect = () => ({ ...dimensions });
  Object.defineProperty(gallery, 'clientWidth', { get: () => dimensions.width });
  Object.defineProperty(gallery, 'clientHeight', { get: () => dimensions.height });
  const f = { dom, w, gallery, maps, calls, dimensions, effect: null };
  f.items = Array.from({ length: count }, (_, index) => makeItem(f, index));
  f.create = () => { f.effect = w.OrigamiEffectStyles.panels.create({ window: w, gallery, duration: 725 }); return f.effect; };
  f.create();
  t.after(() => {
    f.effect.destroy();
    for (const [name, fn] of Object.entries(originals)) w[name] = fn;
    dom.window.close();
  });
  return f;
}

function pixels(value, total) {
  if (/^-?[\d.]+%$/.test(value)) return parseFloat(value) * total / 100;
  const match = /^calc\((-?[\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(value);
  assert.ok(match, 'Expected percentage or adjusted percentage: ' + value);
  return Number(match[1]) * total / 100 + (match[2] === '+' ? 1 : -1) * Number(match[3]);
}

function rectangle(card, width, height, from = false) {
  const values = edges.map((edge, index) => pixels(card.style.getPropertyValue('--panels-' + (from ? 'from-' : '') + edge), index % 2 ? height : width));
  return { x: values[0], y: values[1], width: values[2], height: values[3] };
}

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 0.00001, `${message}: ${actual} != ${expected}`);
}

function partition(rectangles, width, height) {
  const expanded = rectangles.map(r => {
    assert.ok(r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0);
    assert.ok(r.x + r.width <= width + 0.00001 && r.y + r.height <= height + 0.00001);
    return {
      left: r.x > 0.00001 ? r.x - 1 : 0,
      top: r.y > 0.00001 ? r.y - 1 : 0,
      right: r.x + r.width < width - 0.00001 ? r.x + r.width + 1 : width,
      bottom: r.y + r.height < height - 0.00001 ? r.y + r.height + 1 : height
    };
  });
  let area = 0;
  expanded.forEach((r, index) => {
    area += (r.right - r.left) * (r.bottom - r.top);
    expanded.slice(index + 1).forEach(other => {
      const overlapX = Math.min(r.right, other.right) - Math.max(r.left, other.left);
      const overlapY = Math.min(r.bottom, other.bottom) - Math.max(r.top, other.top);
      assert.ok(overlapX <= 0.00001 || overlapY <= 0.00001, 'Panels must not overlap beyond their shared seam');
    });
  });
  near(area, width * height, 'Complete coverage including ONLY two-pixel seams');
}

function interpolate(a, b, progress) {
  return Object.fromEntries(Object.keys(a).map(key => [key, a[key] + (b[key] - a[key]) * progress]));
}

function replace(f, slot, id, reduced = false, skipTransition = false) {
  const outgoing = f.items[slot];
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('inert', '');
  outgoing.card.setAttribute('aria-hidden', 'true');
  const incoming = makeItem(f, id);
  f.items[slot] = incoming;
  f.effect.layout(f.items);
  if (!skipTransition) f.effect.transition({ outgoing, incoming, index: slot, items: f.items, reduced });
  return { outgoing, incoming };
}

function containsReference(maps, target) {
  const seen = new Set();
  function visit(value) {
    if (value === target) return true;
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (value.nodeType) return false;
    if (Array.isArray(value)) return value.some(visit);
    if (Object.prototype.toString.call(value) === '[object Map]') {
      for (const [key, entry] of value) if (visit(key) || visit(entry)) return true;
      return false;
    }
    return Object.values(value).some(visit);
  }
  return maps.some(visit);
}

test('panels v2: exact UMD contract, maximum four and no timers/listeners/requests', t => {
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.throws(() => descriptor.create({}), TypeError);
  const existing = {}, window = { OrigamiEffectStyles: { existing } };
  vm.runInNewContext(javascript, { window });
  assert.equal(window.OrigamiEffectStyles.existing, existing);
  assert.deepEqual(Object.keys(window.OrigamiEffectStyles).sort(), ['existing', 'panels']);
  const common = { module: { exports: {} } };
  vm.runInNewContext(javascript, common);
  assert.deepEqual(Object.keys(common.module.exports), ['create']);
  assert.equal(common.OrigamiEffectStyles, undefined);
  const f = fixture(t);
  assert.equal(f.effect.maxVisible, 4);
  assert.deepEqual(Object.keys(f.effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  assert.equal(f.gallery.style.getPropertyValue('--panels-duration'), '725ms');
  assert.deepEqual(f.calls, []);
});

for (let count = 1; count <= 4; count++) {
  test(`panels v2: ${count} cards tile landscape, portrait and square without stretching or adding nodes`, t => {
    const f = fixture(t, count);
    const originalNodes = [...f.gallery.querySelectorAll('*')];
    const photos = f.items.map(item => item.photo.style.backgroundImage);
    for (const [width, height] of [[1600, 900], [390, 844], [900, 900], [240, 160]]) {
      Object.assign(f.dimensions, { width, height });
      f.effect.layout(f.items);
      const rectangles = f.items.map(item => rectangle(item.card, width, height));
      partition(rectangles, width, height);
      if (count > 1) {
        const primaryExtent = height > width ? rectangles[0].height / height : rectangles[0].width / width;
        assert.ok(primaryExtent > 0.60 && primaryExtent < 0.63, 'Asymmetric primary division, not 50/50');
      }
      if (height > width && count >= 3) {
        assert.ok(rectangles.some(r => r.width < width * 0.8), 'Portrait is not a stack of full-width bands');
        near(rectangles[0].width, count === 3 ? width : width * 0.38 - 1, 'Transposed intentional composition');
      }
      if (count === 4 && width >= height) {
        assert.notEqual(rectangles[2].y, rectangles[3].y, 'Staggered joins instead of a fixed 2x2 grid');
      }
      f.effect.settle(f.items);
      f.items.forEach((item, index) => {
        assert.equal(item.photo.style.backgroundImage, photos[index]);
        assert.equal(item.card.children.length, 1);
        assert.equal(item.width, index % 2 ? 900 : 1600);
        assert.equal(item.height, index % 2 ? 1600 : 900);
        assert.equal(f.w.getComputedStyle(item.photo).backgroundSize, 'cover');
      });
    }
    assert.deepEqual([...f.gallery.querySelectorAll('*')], originalNodes);
    assert.deepEqual(f.calls, []);
  });
}

for (const count of [2, 3, 4]) {
  for (const [width, height] of [[1600, 900], [390, 844]]) {
    test(`panels v2: coordinated ${count}-card geometry covers every interpolated frame at ${width}x${height}`, t => {
      const f = fixture(t, count, width, height);
      f.effect.layout(f.items);
      f.effect.settle(f.items);
      for (let cycle = 0; cycle < 8; cycle++) {
        const before = f.items.map(item => rectangle(item.card, width, height));
        const slot = cycle % count;
        const { outgoing, incoming } = replace(f, slot, 100 + cycle);
        const starts = f.items.map(item => rectangle(item.card, width, height, true));
        const ends = f.items.map(item => rectangle(item.card, width, height));
        assert.deepEqual(starts, before, 'Every neighbour starts at its previously settled bounds');
        assert.deepEqual(rectangle(outgoing.card, width, height, true), starts[slot]);
        assert.deepEqual(rectangle(outgoing.card, width, height), ends[slot]);
        assert.equal(ends.filter((end, index) => JSON.stringify(end) !== JSON.stringify(before[index])).length, count, 'All adjacent rectangles resize/reposition, not just the replaced card');
        for (const progress of [0, 0.01, 0.12, 0.25, 0.5, 0.63, 0.75, 0.99, 1]) {
          partition(starts.map((start, index) => interpolate(start, ends[index], progress)), width, height);
        }
        for (const item of f.items) assert.ok(item.card.classList.contains('panels-moving'));
        assert.ok(incoming.card.classList.contains('panels-entering'));
        assert.ok(outgoing.card.classList.contains('panels-leaving'));
        const expected = [['100%', '0%', '-100%', '0%'], ['0%', '100%', '0%', '-100%'], ['-100%', '0%', '100%', '0%'], ['0%', '-100%', '0%', '100%']][cycle % 4];
        const variables = ['enter-x', 'enter-y', 'exit-x', 'exit-y'];
        for (const card of [incoming.card, outgoing.card]) {
          assert.deepEqual(variables.map(name => card.style.getPropertyValue('--panels-' + name)), expected);
        }
        // Equal/opposite physical travel meets at one edge for any progress.
        for (const progress of [0.1, 0.5, 0.9]) {
          const axisLength = cycle % 2 ? ends[slot].height : ends[slot].width;
          const sign = cycle % 4 < 2 ? 1 : -1;
          const incomingOrigin = sign * axisLength * (1 - progress);
          const outgoingOrigin = -sign * axisLength * progress;
          near(incomingOrigin - outgoingOrigin, sign * axisLength, 'Photo edges meet without a hole or fade');
        }
        const style = incoming.card.style.cssText;
        f.effect.layout(f.items);
        assert.equal(incoming.card.style.cssText, style, 'Repeated layout must preserve the animation start');
        f.effect.settle(f.items);
        outgoing.card.remove();
      }
    });
  }
}

test('panels v2: single visible card physically slides on both axes without changing its full-screen bounds', t => {
  const f = fixture(t, 1);
  f.effect.layout(f.items);
  for (let cycle = 0; cycle < 4; cycle++) {
    const { outgoing } = replace(f, 0, 20 + cycle);
    partition([rectangle(f.items[0].card, 1600, 900)], 1600, 900);
    assert.ok(f.items[0].card.classList.contains('panels-entering'));
    f.effect.settle(f.items);
    outgoing.card.remove();
  }
});

test('panels v2: reduced motion and the engine path that skips transition commit the new partition immediately', t => {
  const f = fixture(t, 4);
  f.effect.layout(f.items);
  for (const skipTransition of [false, true]) {
    const { outgoing } = replace(f, 1, skipTransition ? 51 : 50, true, skipTransition);
    f.effect.settle(f.items);
    for (const item of [...f.items, outgoing]) {
      for (const name of motion) assert.ok(!item.card.classList.contains(name));
    }
    partition(f.items.map(item => rectangle(item.card, 1600, 900)), 1600, 900);
    assert.ok(!containsReference(f.maps, outgoing.card));
    assert.ok(!containsReference(f.maps, outgoing.photo));
    outgoing.card.remove();
  }
  assert.deepEqual(f.calls, []);
});

test('panels v2: 200 engine-order replacements release EVERY retired reference and stay at four records/five DOM cards', t => {
  const f = fixture(t);
  f.effect.layout(f.items);
  f.effect.settle(f.items);
  assert.equal(f.maps.length, 1, 'Exactly one ownership Map to audit');
  for (let cycle = 0; cycle < 200; cycle++) {
    const { outgoing } = replace(f, cycle % 4, 1000 + cycle);
    assert.equal(f.gallery.children.length, 5);
    assert.equal(f.maps[0].size, 5);
    outgoing.card.remove(); // The shared engine removes first, then settles.
    f.effect.settle(f.items);
    assert.equal(f.gallery.children.length, 4);
    assert.equal(f.maps[0].size, 4);
    assert.ok(!containsReference(f.maps, outgoing.card), 'Retired card must not be retained');
    assert.ok(!containsReference(f.maps, outgoing.photo), 'Retired photo must not be retained');
    assert.equal(outgoing.card.style.length, 0);
    assert.ok(!outgoing.card.classList.contains('panels-card'));
    assert.ok(outgoing.card.classList.contains('effect-outgoing'));
    assert.ok(outgoing.card.hasAttribute('inert'));
    assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
    f.items.forEach(item => {
      for (const name of motion) assert.ok(!item.card.classList.contains(name));
      assert.equal(item.card.children.length, 1);
    });
  }
  f.effect.destroy();
  assert.ok(f.maps.every(map => map.size === 0));
  assert.deepEqual(f.calls, []);
});

test('panels v2: idempotent layout, album reset, empty settle, portrait resize and untouched surplus items', t => {
  const f = fixture(t, 5);
  const surplus = f.items[4].card.outerHTML;
  f.effect.layout(f.items);
  const initial = f.gallery.outerHTML;
  for (let cycle = 0; cycle < 5; cycle++) { f.effect.layout(f.items); f.effect.settle(f.items); }
  assert.equal(f.gallery.outerHTML, initial);
  assert.equal(f.items[4].card.outerHTML, surplus);
  const old = f.items.slice();
  old.forEach(item => item.card.remove());
  f.items = [makeItem(f, 80), makeItem(f, 81), makeItem(f, 82)];
  f.effect.layout(f.items);
  for (const item of old) {
    assert.ok(!containsReference(f.maps, item.card));
    assert.ok(!containsReference(f.maps, item.photo));
  }
  f.effect.settle(f.items);
  Object.assign(f.dimensions, { width: 390, height: 844 });
  f.effect.layout(f.items);
  partition(f.items.map(item => rectangle(item.card, 390, 844)), 390, 844);
  f.effect.settle([]);
  assert.ok(f.maps.every(map => map.size === 0));
  f.items.forEach(item => assert.equal(item.card.style.length, 0));
  f.effect.layout();
  f.effect.transition(null);
  f.effect.transition({});
  assert.deepEqual(f.calls, []);
});

test('panels v2: destroy restores host declarations, priorities, classes and gallery state, and is terminal', t => {
  const f = fixture(t, 2);
  f.effect.destroy();
  f.gallery.style.setProperty('--panels-duration', '42ms', 'important');
  f.gallery.style.setProperty('background-color', 'navy');
  f.gallery.style.setProperty('--effect-transition-duration', '999ms');
  f.items[0].card.style.setProperty('--panels-width', '17%', 'important');
  f.items[0].card.style.setProperty('opacity', '0.8');
  f.items[0].card.classList.add('panels-card', 'panels-moving');
  f.items[0].photo.classList.add('panels-photo');
  const original = [f.gallery, ...f.items.flatMap(item => [item.card, item.photo])].map(element => ({ element, style: element.style.cssText, classes: new Set(element.classList) }));
  f.create();
  f.effect.layout(f.items);
  const { outgoing } = replace(f, 1, 90);
  f.effect.destroy();
  f.effect.destroy();
  original.forEach(({ element, style, classes }) => {
    assert.equal(element.style.cssText, style);
    assert.deepEqual(new Set(element.classList), classes.size && element === outgoing.card ? new Set([...classes, 'effect-outgoing']) : classes);
  });
  assert.equal(f.gallery.style.getPropertyPriority('--panels-duration'), 'important');
  assert.equal(f.items[0].card.style.getPropertyPriority('--panels-width'), 'important');
  assert.ok(f.maps.every(map => map.size === 0));
  const after = f.gallery.outerHTML;
  f.effect.layout(f.items);
  f.effect.transition({ incoming: f.items[1], outgoing, items: f.items });
  f.effect.settle(f.items);
  assert.equal(f.gallery.outerHTML, after);
});

test('panels v2: scoped CSS has real coordinated geometry and photo translations, with explicit reduced-motion end states', t => {
  const f = fixture(t, 1);
  const style = f.w.document.createElement('style');
  style.textContent = stylesheet;
  f.w.document.head.append(style);
  const keyframes = new Map(), media = [];
  function inspect(rules) {
    for (const rule of rules) {
      if (rule.type === 1) {
        rule.selectorText.split(',').forEach(selector => assert.ok(selector.trim().startsWith('.photo-effects.photo-effects--panels'), selector));
      } else if (rule.type === 4) { media.push(rule); inspect(rule.cssRules); }
      else if (rule.type === 7) keyframes.set(rule.name, rule);
      else assert.fail('Unexpected CSS rule type ' + rule.type);
    }
  }
  inspect(style.sheet.cssRules);
  assert.deepEqual([...keyframes.keys()].sort(), ['origami-panels-arrive', 'origami-panels-depart', 'origami-panels-geometry']);
  for (const frame of keyframes.get('origami-panels-geometry').cssRules) {
    assert.deepEqual(Array.from({ length: frame.style.length }, (_, i) => frame.style[i]).sort(), edges.slice().sort());
  }
  for (const name of ['origami-panels-arrive', 'origami-panels-depart']) {
    for (const frame of keyframes.get(name).cssRules) {
      assert.equal(frame.style.length, 1);
      assert.match(frame.style.getPropertyValue('transform'), /^translate3d\(/);
    }
  }
  const reduced = media.find(rule => rule.conditionText === '(prefers-reduced-motion: reduce)');
  assert.ok(reduced);
  assert.equal(reduced.cssRules[0].style.getPropertyValue('animation'), 'none');
  assert.equal(reduced.cssRules[0].style.getPropertyPriority('animation'), 'important');
  assert.equal(reduced.cssRules[1].style.getPropertyValue('visibility'), 'hidden');
  assert.match(commonCSS, /prefers-reduced-motion: reduce/);
  assert.match(stylesheet, /background-size:\s*cover/);
  assert.doesNotMatch(stylesheet, /clip-path|scale\(|rotate\(|opacity:\s*0|@import|url\(|infinite/i);
  assert.doesNotMatch(javascript, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
  assert.doesNotMatch(javascript, /createElement|appendChild|insertAdjacentHTML|backgroundImage\s*=/);
});
