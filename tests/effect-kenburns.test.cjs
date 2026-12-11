'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/kenburns.js');

const css = fs.readFileSync(path.join(__dirname, '../beta/effects/kenburns.css'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../beta/effects/kenburns.js'), 'utf8');
const ROOT = '.photo-effects.photo-effects--kenburns';
const ENTERING = 'effect-kenburns-entering';
const LEAVING = 'effect-kenburns-leaving';

function fixture(t) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--kenburns"></div>');
  t.after(() => dom.window.close());
  const gallery = dom.window.document.querySelector('div');
  const effect = descriptor.create({ window: dom.window, gallery, duration: 1600 });
  t.after(() => effect.destroy());

  function item(id, width = 1600, height = 900) {
    const card = dom.window.document.createElement('div');
    const photo = dom.window.document.createElement('div');
    card.className = 'effect-card';
    photo.className = 'effect-photo';
    const url = 'https://example.invalid/' + encodeURIComponent(id) + '.jpg';
    photo.style.backgroundImage = 'url("' + url + '")';
    card.appendChild(photo);
    gallery.appendChild(card);
    return { id, url, width, height, card, photo };
  }

  return { dom, gallery, effect, item };
}

function motion(item) {
  return ['--kenburns-from', '--kenburns-to', '--kenburns-duration']
    .map((name) => item.photo.style.getPropertyValue(name));
}

test('exports the exact lifecycle with a single full-viewport photo', (t) => {
  const { effect, item, gallery } = fixture(t);
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.deepEqual(Object.keys(effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  assert.equal(effect.maxVisible, 1);
  assert.ok(Number.isInteger(effect.maxVisible) && effect.maxVisible >= 1 && effect.maxVisible <= 4);
  const current = item('only-photo');
  effect.layout([current]);
  assert.equal(current.card.style.left, '0px');
  assert.equal(current.card.style.top, '0px');
  assert.equal(current.card.style.width, '100%');
  assert.equal(current.card.style.height, '100%');
  assert.equal(gallery.children.length, 1);
  assert.equal(current.card.children.length, 1);
  assert.throws(() => descriptor.create(), /gallery element/);
});

test('layout is idempotent and preserves metadata, backgrounds and foreign styles', (t) => {
  const { effect, item, gallery } = fixture(t);
  const current = item('portrait', 900, 1600);
  current.card.dataset.viewerId = 'retained';
  current.photo.style.setProperty('--foreign-property', 'retained');
  const background = current.photo.style.backgroundImage;
  const rootBefore = gallery.outerHTML.split('><')[0];
  effect.layout([current]);
  const first = current.card.outerHTML;
  for (let repeat = 0; repeat < 8; repeat += 1) effect.layout([current]);
  assert.equal(current.card.outerHTML, first);
  assert.equal(current.photo.style.backgroundImage, background);
  assert.equal(current.card.dataset.viewerId, 'retained');
  assert.equal(current.photo.style.getPropertyValue('--foreign-property'), 'retained');
  assert.equal(gallery.outerHTML.split('><')[0], rootBefore);
  assert.equal(gallery.querySelectorAll('.effect-photo').length, 1);
});

test('stable IDs select bounded 18–24 second motion in alternating directions', (t) => {
  const { effect, item } = fixture(t);
  const directions = new Set();
  const scales = new Set();
  const durations = new Set();
  for (let id = 0; id < 20; id += 1) {
    const current = item(String(id));
    effect.layout([current]);
    const [from, to, duration] = motion(current);
    const milliseconds = Number.parseInt(duration, 10);
    assert.ok(milliseconds >= 18000 && milliseconds <= 24000);
    assert.notEqual(from, to);
    assert.match(from, /^translate3d\(-?1\.2%, -?0\.8%, 0\) scale\(1\.(?:04|10)\)$/);
    assert.match(to, /^translate3d\(-?1\.2%, -?0\.8%, 0\) scale\(1\.(?:04|10)\)$/);
    directions.add(from.match(/^translate3d\(([^,]+)/)[1]);
    scales.add(from.match(/scale\(([^)]+)/)[1]);
    durations.add(duration);
    const equivalent = item(String(id), 900, 1600);
    effect.layout([equivalent]);
    assert.deepEqual(motion(current), motion(equivalent));
    effect.settle([equivalent]);
  }
  assert.equal(directions.size, 2);
  assert.equal(scales.size, 2);
  assert.equal(durations.size, 7);
});

test('portrait, landscape and unknown dimensions use cover without distorting geometry', (t) => {
  const { effect, item } = fixture(t);
  for (const [width, height] of [[900, 1600], [2400, 800], [1, 1], [0, 0], [undefined, undefined]]) {
    const current = item('dimensions', width, height);
    effect.layout([current]);
    assert.equal(current.card.style.width, '100%');
    assert.equal(current.card.style.height, '100%');
    assert.ok(motion(current).every((value) => !/NaN|Infinity/.test(value)));
    effect.settle([current]);
  }
  assert.match(css, /background-size:\s*cover/);
  assert.match(css, /background-position:\s*center/);
});

test('transition crossfades independent cards without restarting outgoing motion or removing nodes', (t) => {
  const { effect, item, gallery } = fixture(t);
  const outgoing = item('outgoing');
  effect.layout([outgoing]);
  effect.settle([outgoing]);
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  outgoing.card.setAttribute('inert', '');
  const oldGeometry = outgoing.card.style.cssText;
  const oldMotion = motion(outgoing);
  const incoming = item('incoming');
  effect.layout([incoming]);
  const nodes = Array.from(gallery.querySelectorAll('*'));
  effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: false });
  assert.ok(outgoing.card.classList.contains(LEAVING));
  assert.ok(incoming.card.classList.contains(ENTERING));
  assert.equal(outgoing.card.style.cssText, oldGeometry);
  assert.deepEqual(motion(outgoing), oldMotion);
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.ok(outgoing.card.hasAttribute('inert'));
  assert.deepEqual(Array.from(gallery.querySelectorAll('*')), nodes);
  effect.settle([incoming]);
  assert.ok(!incoming.card.classList.contains(ENTERING));
  assert.ok(!incoming.card.classList.contains(LEAVING));
  assert.equal(incoming.card.style.width, '100%');
  assert.equal(gallery.children.length, 2);
  assert.ok(outgoing.card.classList.contains('effect-outgoing'));
});

test('reduced transitions, empty lifecycles and missing changes are safe', (t) => {
  const { effect, item } = fixture(t);
  effect.layout([]);
  effect.settle([]);
  effect.transition();
  const outgoing = item('old');
  const incoming = item('new');
  effect.layout([incoming]);
  effect.transition({ outgoing, incoming, reduced: true });
  assert.ok(!outgoing.card.classList.contains(LEAVING));
  assert.ok(!incoming.card.classList.contains(ENTERING));
  effect.transition({ outgoing: null, incoming });
  assert.ok(incoming.card.classList.contains(ENTERING));
  effect.settle([incoming]);
});

test('destroy restores only owned styles/classes and is safely repeatable', (t) => {
  const { effect, item, gallery } = fixture(t);
  const current = item('restore');
  current.card.style.setProperty('width', '57%', 'important');
  current.card.style.setProperty('--foreign', 'before');
  current.photo.style.setProperty('--kenburns-duration', '19000ms');
  current.card.classList.add('foreign-class');
  const photoBefore = current.photo.style.cssText;
  effect.layout([current]);
  effect.transition({ incoming: current });
  current.card.style.setProperty('--foreign', 'after');
  gallery.style.setProperty('--foreign-root', 'keep');
  effect.destroy();
  assert.equal(current.card.style.width, '57%');
  assert.equal(current.card.style.getPropertyPriority('width'), 'important');
  assert.equal(current.card.style.top, '');
  assert.equal(current.card.style.getPropertyValue('--foreign'), 'after');
  assert.equal(current.photo.style.cssText, photoBefore);
  assert.ok(current.card.classList.contains('foreign-class'));
  assert.ok(!current.card.classList.contains(ENTERING));
  assert.equal(gallery.style.getPropertyValue('--foreign-root'), 'keep');
  const after = gallery.outerHTML;
  effect.destroy();
  effect.layout([current]);
  effect.transition({ incoming: current });
  effect.settle([current]);
  assert.equal(gallery.outerHTML, after);
});

test('settle releases retired cards so destroy cannot later mutate them', (t) => {
  const { effect, item } = fixture(t);
  const old = item('retired');
  const current = item('current');
  effect.layout([old]);
  effect.layout([current]);
  effect.transition({ outgoing: old, incoming: current });
  effect.settle([current]);
  assert.equal(old.card.style.width, '');
  assert.equal(old.photo.style.getPropertyValue('--kenburns-from'), '');
  old.card.style.width = '23%';
  effect.destroy();
  assert.equal(old.card.style.width, '23%');
});

test('UMD registers without replacing other styles and lifecycle never uses forbidden APIs', (t) => {
  const { item, gallery } = fixture(t);
  const calls = [];
  const previous = { create() {} };
  const browser = { OrigamiEffectStyles: { previous } };
  const sandbox = { window: browser };
  const forbidden = [
    'setTimeout', 'setInterval', 'requestAnimationFrame', 'fetch', 'Image',
    'XMLHttpRequest', 'WebSocket', 'addEventListener', 'localStorage', 'sessionStorage'
  ];
  for (const target of [browser, sandbox]) {
    for (const name of forbidden) {
      Object.defineProperty(target, name, {
        get() { calls.push(name); throw new Error('Forbidden API: ' + name); }
      });
    }
  }
  vm.runInNewContext(source, sandbox, { filename: 'kenburns.js' });
  assert.equal(browser.OrigamiEffectStyles.previous, previous);
  const plugin = browser.OrigamiEffectStyles.kenburns;
  assert.equal(typeof plugin.create, 'function');
  const instance = plugin.create({ window: browser, gallery, duration: 1600 });
  const outgoing = item('sandbox-old');
  const incoming = item('sandbox-new');
  const nodes = Array.from(gallery.querySelectorAll('*'));
  instance.layout([outgoing]);
  instance.layout([incoming]);
  instance.transition({ outgoing, incoming, items: [incoming], index: 0, reduced: false });
  instance.settle([incoming]);
  instance.destroy();
  assert.deepEqual(calls, []);
  assert.deepEqual(Array.from(gallery.querySelectorAll('*')), nodes);
});

test('CSS is fully scoped, undecorated, and disables all motion under reduced-motion', (t) => {
  const { dom } = fixture(t);
  const style = dom.window.document.createElement('style');
  style.textContent = css;
  dom.window.document.head.appendChild(style);
  const rules = Array.from(style.sheet.cssRules);
  const scoped = (rule) => {
    if (rule.type === dom.window.CSSRule.STYLE_RULE) {
      for (const selector of rule.selectorText.split(',')) {
        assert.ok(selector.trim().startsWith(ROOT), selector);
      }
    } else if (rule.type === dom.window.CSSRule.MEDIA_RULE) {
      Array.from(rule.cssRules).forEach(scoped);
    } else {
      assert.equal(rule.type, dom.window.CSSRule.KEYFRAMES_RULE);
      assert.match(rule.name, /^origami-kenburns-/);
    }
  };
  rules.forEach(scoped);
  const card = rules.find((rule) => rule.selectorText === ROOT + ' .effect-card');
  assert.equal(card.style.getPropertyValue('box-shadow'), 'none');
  assert.equal(card.style.getPropertyValue('border'), '0');
  assert.equal(card.style.getPropertyValue('padding'), '0');
  assert.equal(card.style.getPropertyValue('overflow'), 'hidden');
  const photo = rules.find((rule) => rule.selectorText === ROOT + ' .effect-photo');
  assert.match(photo.style.getPropertyValue('animation'), /infinite alternate/);
  assert.match(photo.style.getPropertyValue('animation'), /ease-in-out/);
  const entering = rules.find((rule) => rule.selectorText?.endsWith('.effect-kenburns-entering'));
  assert.match(entering.style.getPropertyValue('animation'), /--effect-transition-duration, 1600ms/);
  assert.equal(entering.style.getPropertyValue('z-index'), '2');
  const reduced = rules.find((rule) => rule.conditionText === '(prefers-reduced-motion: reduce)');
  assert.ok(reduced);
  const reducedPhoto = Array.from(reduced.cssRules).find((rule) => rule.selectorText.endsWith('.effect-photo'));
  assert.equal(reducedPhoto.style.getPropertyValue('animation'), 'none');
  assert.equal(reducedPhoto.style.getPropertyValue('transform'), 'none');
  for (const rule of reduced.cssRules) assert.equal(rule.style.getPropertyValue('animation'), 'none');
  assert.doesNotMatch(css, /::(?:before|after)|url\(|@import/);
});
