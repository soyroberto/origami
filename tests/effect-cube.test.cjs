'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/cube.js');

const jsPath = path.join(__dirname, '../beta/effects/cube.js');
const cssPath = path.join(__dirname, '../beta/effects/cube.css');
const source = fs.readFileSync(jsPath, 'utf8');
const css = fs.readFileSync(cssPath, 'utf8');
const CARD = 'effect-cube-card';
const PHOTO = 'effect-cube-photo';
const ENTER = 'effect-cube-entering';
const LEAVE = 'effect-cube-leaving';

function fixture(t, width = 1200) {
  const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--cube"></div>');
  t.after(() => dom.window.close());
  const gallery = dom.window.document.querySelector('div');
  let measuredWidth = width;
  Object.defineProperty(gallery, 'clientWidth', { get: () => measuredWidth });
  function item(id, portrait = false) {
    const card = dom.window.document.createElement('div');
    const photo = dom.window.document.createElement('div');
    card.className = 'effect-card';
    photo.className = 'effect-photo';
    const url = `https://invalid.example/cube-${id}.jpg`;
    photo.style.backgroundImage = `url("${url}")`;
    card.appendChild(photo);
    gallery.appendChild(card);
    return { id, url, width: portrait ? 800 : 1600, height: portrait ? 1400 : 900, card, photo };
  }
  return {
    dom,
    gallery,
    item,
    resize: (value) => { measuredWidth = value; },
    effect: () => descriptor.create({ window: dom.window, gallery, duration: 600 })
  };
}

function declarations(sheet, selector) {
  const rule = Array.from(sheet.cssRules).find((entry) => entry.selectorText === selector);
  assert.ok(rule, `Missing CSS selector: ${selector}`);
  return rule.style;
}

function styleSheet(f) {
  const style = f.dom.window.document.createElement('style');
  style.textContent = css;
  f.dom.window.document.head.appendChild(style);
  return style.sheet;
}

test('cube exposes the exact lifecycle and one fullscreen face', (t) => {
  const f = fixture(t);
  const first = f.item(0);
  const effect = f.effect();
  assert.deepEqual(Object.keys(descriptor), ['create']);
  assert.deepEqual(Object.keys(effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
  assert.equal(effect.maxVisible, 1);
  assert.ok(Number.isInteger(effect.maxVisible) && effect.maxVisible >= 1 && effect.maxVisible <= 4);
  effect.layout([first]);
  assert.ok(first.card.classList.contains(CARD));
  assert.ok(first.photo.classList.contains(PHOTO));
  assert.equal(f.gallery.style.getPropertyValue('--cube-depth'), '600px');

  const sheet = styleSheet(f);
  const root = declarations(sheet, '.photo-effects.photo-effects--cube');
  const card = declarations(sheet, '.photo-effects.photo-effects--cube .effect-cube-card');
  const photo = declarations(sheet, '.photo-effects.photo-effects--cube .effect-cube-photo');
  assert.equal(root.getPropertyValue('overflow'), 'hidden');
  assert.match(root.getPropertyValue('perspective'), /--cube-depth/);
  assert.equal(root.getPropertyValue('perspective-origin'), '50% 50%');
  assert.equal(card.getPropertyValue('position'), 'absolute');
  assert.equal(card.getPropertyValue('inset'), '0');
  assert.equal(card.getPropertyValue('width'), '100%');
  assert.equal(card.getPropertyValue('height'), '100%');
  assert.match(card.getPropertyValue('transform-origin'), /--cube-depth.*-1/);
  assert.equal(card.getPropertyValue('backface-visibility'), 'hidden');
  assert.equal(photo.getPropertyValue('background-size'), 'cover');
  assert.equal(photo.getPropertyValue('background-position'), 'center');
  effect.destroy();
});

test('layout is idempotent, resizes the pivot, and preserves horizontal and vertical photos', (t) => {
  const f = fixture(t);
  const landscape = f.item(0);
  const portrait = f.item(1, true);
  const effect = f.effect();
  const nodes = f.gallery.querySelectorAll('*').length;
  const backgrounds = [landscape.photo.style.backgroundImage, portrait.photo.style.backgroundImage];
  effect.layout([landscape]);
  const once = landscape.card.outerHTML;
  for (let index = 0; index < 12; index += 1) effect.layout([landscape]);
  assert.equal(landscape.card.outerHTML, once);
  f.resize(390);
  effect.layout([portrait]);
  assert.equal(f.gallery.style.getPropertyValue('--cube-depth'), '195px');
  assert.equal(f.gallery.querySelectorAll('*').length, nodes);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 2);
  assert.deepEqual([landscape.photo.style.backgroundImage, portrait.photo.style.backgroundImage], backgrounds);
  assert.equal(portrait.width, 800);
  assert.equal(portrait.height, 1400);
  effect.destroy();
});

test('transition rotates adjacent faces in opposite start/end poses, not a crossfade', (t) => {
  const f = fixture(t);
  const outgoing = f.item(0);
  const incoming = f.item(1, true);
  outgoing.card.classList.add('effect-outgoing');
  outgoing.card.setAttribute('aria-hidden', 'true');
  outgoing.card.setAttribute('inert', '');
  f.gallery.classList.add('effect-transitioning');
  const effect = f.effect();
  effect.layout([outgoing]);
  effect.layout([incoming]);
  const nodes = f.gallery.querySelectorAll('*').length;
  effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: false });
  assert.ok(outgoing.card.classList.contains(LEAVE));
  assert.ok(incoming.card.classList.contains(ENTER));
  assert.equal(outgoing.card.style.getPropertyValue('--cube-direction'), '-1');
  assert.equal(incoming.card.style.getPropertyValue('--cube-direction'), '-1');
  assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
  assert.ok(outgoing.card.hasAttribute('inert'));
  assert.ok(outgoing.card.classList.contains('effect-outgoing'));
  assert.equal(f.gallery.querySelectorAll('*').length, nodes);

  const sheet = styleSheet(f);
  const enter = Array.from(sheet.cssRules).find((rule) => rule.name === 'origami-cube-enter');
  const leave = Array.from(sheet.cssRules).find((rule) => rule.name === 'origami-cube-leave');
  assert.match(enter.cssText, /rotateY\(calc\(var\(--cube-direction, 1\) \* 90deg\)\)/);
  assert.match(leave.cssText, /rotateY\(calc\(var\(--cube-direction, 1\) \* -90deg\)\)/);
  assert.doesNotMatch(enter.cssText + leave.cssText, /opacity/);
  assert.match(css, /var\(--effect-transition-duration, 1600ms\)/);

  effect.settle([incoming]);
  assert.ok(!incoming.card.classList.contains(ENTER));
  assert.ok(!incoming.card.classList.contains(LEAVE));
  assert.equal(incoming.card.style.getPropertyValue('--cube-direction'), '');
  assert.ok(incoming.card.classList.contains(CARD));
  assert.ok(!outgoing.card.classList.contains(CARD));
  assert.ok(!outgoing.card.classList.contains(LEAVE));
  assert.ok(f.gallery.contains(outgoing.card));
  assert.ok(f.gallery.classList.contains('effect-transitioning'));
  const settled = f.gallery.innerHTML;
  effect.settle([incoming]);
  assert.equal(f.gallery.innerHTML, settled);
  effect.destroy();
});

test('direction alternates by numeric ID and remains deterministic for string IDs', (t) => {
  const f = fixture(t);
  const effect = f.effect();
  let outgoing = f.item(0);
  effect.layout([outgoing]);
  const directions = [];
  for (const id of [1, 2, 3, 4, 'photo-a', 'photo-b', 'photo-a']) {
    const incoming = f.item(id);
    effect.layout([incoming]);
    effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: false });
    const direction = incoming.card.style.getPropertyValue('--cube-direction');
    assert.equal(outgoing.card.style.getPropertyValue('--cube-direction'), direction);
    directions.push(direction);
    effect.settle([incoming]);
    outgoing.card.remove();
    outgoing = incoming;
  }
  assert.deepEqual(directions.slice(0, 4), ['-1', '1', '-1', '1']);
  assert.equal(directions[4], directions[6]);
  assert.notEqual(directions[4], directions[5]);
  assert.equal(f.gallery.querySelectorAll('.effect-photo').length, 1);
  effect.destroy();
});

test('reduced motion bypasses rotations in the API and CSS', (t) => {
  const f = fixture(t);
  const outgoing = f.item(0);
  const incoming = f.item(1);
  const effect = f.effect();
  effect.layout([outgoing]);
  effect.layout([incoming]);
  effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: true });
  assert.equal(f.gallery.querySelectorAll(`.${ENTER}, .${LEAVE}`).length, 0);
  assert.equal(incoming.card.style.getPropertyValue('--cube-direction'), '');
  const sheet = styleSheet(f);
  const media = Array.from(sheet.cssRules).find((rule) => rule.conditionText === '(prefers-reduced-motion: reduce)');
  assert.ok(media);
  assert.match(media.cssText, /animation: none !important/);
  assert.match(media.cssText, /transform: none/);
  assert.match(media.cssText, /visibility: hidden/);
  effect.settle([incoming]);
  effect.destroy();
});

test('destroy restores only plugin-owned changes, including pre-existing values and priorities', (t) => {
  const f = fixture(t);
  const first = f.item(0);
  const second = f.item(1);
  f.gallery.style.setProperty('--cube-depth', '9px', 'important');
  f.gallery.style.setProperty('--unrelated', 'retained');
  first.card.style.setProperty('--cube-direction', '7', 'important');
  first.card.classList.add(CARD, 'unrelated-card');
  first.photo.classList.add(PHOTO);
  const rootBefore = f.gallery.getAttribute('style');
  const firstBefore = first.card.outerHTML;
  const secondBefore = second.card.outerHTML;
  const effect = f.effect();
  effect.layout([first]);
  effect.layout([second]);
  effect.transition({ outgoing: first, incoming: second, items: [second] });
  effect.destroy();
  assert.equal(f.gallery.getAttribute('style'), rootBefore);
  assert.equal(first.card.outerHTML, firstBefore);
  assert.equal(second.card.outerHTML.replace(/ style=""/g, ''), secondBefore);
  assert.equal(first.card.style.getPropertyPriority('--cube-direction'), 'important');
  const afterDestroy = f.gallery.outerHTML;
  effect.destroy();
  effect.layout([first]);
  effect.transition({ outgoing: first, incoming: second, items: [second] });
  effect.settle([second]);
  assert.equal(f.gallery.outerHTML, afterDestroy);
});

test('empty lists and a single-item lifecycle do not remove engine DOM or attributes', (t) => {
  const f = fixture(t);
  const first = f.item(0);
  const effect = f.effect();
  effect.layout([]);
  effect.settle([]);
  effect.layout([first]);
  effect.settle([first]);
  effect.transition({ outgoing: first, incoming: first, items: [first] });
  assert.equal(f.gallery.querySelectorAll(`.${ENTER}, .${LEAVE}`).length, 0);
  effect.transition({ incoming: first, items: [first] });
  effect.transition(null);
  effect.destroy();
  assert.equal(f.gallery.children.length, 1);
  assert.equal(first.card.children.length, 1);
  assert.equal(first.card.className, 'effect-card');
  assert.equal(first.photo.className, 'effect-photo');
});

test('zero-width roots use a safe fallback and subpixel resize remains finite', (t) => {
  const f = fixture(t, 0);
  const first = f.item(0);
  const effect = f.effect();
  effect.layout([first]);
  assert.equal(f.gallery.style.getPropertyValue('--cube-depth'), `${f.dom.window.innerWidth / 2}px`);
  f.resize(375.5);
  effect.layout([first]);
  assert.equal(f.gallery.style.getPropertyValue('--cube-depth'), '187.75px');
  effect.destroy();
});

test('all selectors are cube-scoped and keyframes cannot collide with other effects', (t) => {
  const f = fixture(t);
  const sheet = styleSheet(f);
  function visit(rules) {
    for (const rule of rules) {
      if (rule.type === 1) {
        for (const selector of rule.selectorText.split(',')) {
          assert.ok(selector.trim().startsWith('.photo-effects.photo-effects--cube'), selector);
        }
      } else if (rule.type === 7) {
        assert.match(rule.name, /^origami-cube-/);
      } else if (rule.cssRules) {
        visit(rule.cssRules);
      }
    }
  }
  visit(sheet.cssRules);
  assert.doesNotMatch(css, /url\s*\(|@import|background-image\s*:/i);
});

test('lifecycle creates no nodes, image copies, network calls, timers or global listeners', (t) => {
  const f = fixture(t);
  const outgoing = f.item(0);
  const incoming = f.item(1);
  const originalHTML = f.gallery.innerHTML;
  const fail = () => { throw new Error('Forbidden side effect'); };
  for (const name of ['fetch', 'XMLHttpRequest', 'Image', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'addEventListener']) {
    Object.defineProperty(f.dom.window, name, { configurable: true, value: fail });
  }
  f.dom.window.document.createElement = fail;
  outgoing.card.cloneNode = fail;
  outgoing.photo.cloneNode = fail;
  incoming.card.cloneNode = fail;
  incoming.photo.cloneNode = fail;
  const backgrounds = [outgoing.photo.style.backgroundImage, incoming.photo.style.backgroundImage];
  const effect = f.effect();
  effect.layout([outgoing]);
  effect.layout([incoming]);
  effect.transition({ outgoing, incoming, index: 0, items: [incoming] });
  effect.settle([incoming]);
  effect.destroy();
  assert.deepEqual([outgoing.photo.style.backgroundImage, incoming.photo.style.backgroundImage], backgrounds);
  assert.equal(f.gallery.querySelectorAll('*').length, 4);
  assert.equal(f.gallery.innerHTML.replace(/ style=""/g, ''), originalHTML);
  assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage|cloneNode|createElement)\b/);
});

test('browser UMD registers cube without replacing other registered styles', (t) => {
  const f = fixture(t);
  const retained = { create: () => null };
  const browserWindow = { OrigamiEffectStyles: { retained } };
  vm.runInNewContext(source, { window: browserWindow });
  assert.equal(browserWindow.OrigamiEffectStyles.retained, retained);
  assert.equal(typeof browserWindow.OrigamiEffectStyles.cube.create, 'function');
  const effect = browserWindow.OrigamiEffectStyles.cube.create({ window: f.dom.window, gallery: f.gallery, duration: 600 });
  assert.equal(effect.maxVisible, 1);
  const first = f.item(0);
  effect.layout([first]);
  effect.settle([first]);
  effect.destroy();
  const emptyWindow = {};
  vm.runInNewContext(source, { window: emptyWindow });
  assert.equal(typeof emptyWindow.OrigamiEffectStyles.cube.create, 'function');
});
