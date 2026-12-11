'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const descriptor = require('../beta/effects/classic.js');
const source = fs.readFileSync(path.join(__dirname, '../beta/effects/classic.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../beta/effects/classic.css'), 'utf8');

function fixture(t) {
    const dom = new JSDOM('<!doctype html><div class="photo-effects photo-effects--classic"></div>');
    t.after(() => dom.window.close());
    const { document } = dom.window;
    const gallery = document.querySelector('.photo-effects');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    function item(id, width = 1600, height = 900) {
        const card = document.createElement('div');
        const photo = document.createElement('div');
        card.className = 'effect-card';
        photo.className = 'effect-photo';
        const url = `https://example.invalid/${id}.jpg`;
        photo.style.backgroundImage = `url("${url}")`;
        card.append(photo);
        gallery.append(card);
        return { id, url, width, height, card, photo };
    }
    const context = { window: dom.window, gallery, duration: 1200 };
    return { dom, document, gallery, style, item, context };
}

function assertSettled(item) {
    assert.equal(item.card.classList.contains('effect-classic-entering'), false);
    assert.equal(item.card.classList.contains('effect-classic-leaving'), false);
}

test('exports the exact lifecycle and a single visible photo', (t) => {
    const f = fixture(t);
    const effect = descriptor.create(f.context);
    assert.equal(typeof descriptor.create, 'function');
    assert.deepEqual(Object.keys(effect).sort(), ['destroy', 'layout', 'maxVisible', 'settle', 'transition']);
    assert.equal(Number.isInteger(effect.maxVisible), true);
    assert.ok(effect.maxVisible >= 1 && effect.maxVisible <= 4);
    assert.equal(effect.maxVisible, 1);
    assert.throws(() => descriptor.create({}), TypeError);
    effect.layout([]);
    effect.settle([]);
    effect.destroy();
});

test('keeps portrait, landscape and matching-ratio photos complete and static', (t) => {
    const f = fixture(t);
    const effect = descriptor.create(f.context);
    for (const [id, width, height] of [['portrait', 900, 1600], ['landscape', 1600, 900], ['square', 1000, 1000]]) {
        const item = f.item(id, width, height);
        const image = item.photo.style.backgroundImage;
        effect.layout([item]);
        effect.settle([item]);
        const cardStyle = f.dom.window.getComputedStyle(item.card);
        const photoStyle = f.dom.window.getComputedStyle(item.photo);
        assert.equal(cardStyle.position, 'absolute');
        assert.equal(cardStyle.inset, '0');
        assert.equal(cardStyle.width, '100%');
        assert.equal(cardStyle.height, '100%');
        assert.equal(cardStyle.overflow, 'hidden');
        assert.equal(cardStyle.borderRadius, '0');
        assert.equal(cardStyle.transform, 'none');
        assert.equal(photoStyle.backgroundSize, 'contain');
        assert.match(photoStyle.backgroundPosition, /^center(?: center)?$/);
        assert.equal(photoStyle.backgroundRepeat, 'no-repeat');
        assert.equal(photoStyle.transform, 'none');
        assert.equal(photoStyle.filter, 'none');
        assert.equal(item.photo.style.backgroundImage, image);
        assert.equal(item.card.children.length, 1);
        assert.equal(item.photo.children.length, 0);
        item.card.remove();
    }
    effect.destroy();
});

test('crossfades the incoming composition over an unchanged opaque outgoing photo', (t) => {
    const f = fixture(t);
    const effect = descriptor.create(f.context);
    const outgoing = f.item('out', 1600, 900);
    effect.layout([outgoing]);
    effect.settle([outgoing]);
    outgoing.card.classList.add('effect-outgoing');
    outgoing.card.setAttribute('aria-hidden', 'true');
    outgoing.card.setAttribute('inert', '');
    const incoming = f.item('in', 900, 1600);
    f.gallery.classList.add('effect-transitioning');
    const outgoingStyle = outgoing.card.getAttribute('style');
    const count = f.gallery.querySelectorAll('*').length;
    effect.layout([incoming]);
    effect.transition({ outgoing, incoming, index: 0, items: [incoming], reduced: false });
    assert.ok(incoming.card.classList.contains('effect-classic-entering'));
    assert.ok(outgoing.card.classList.contains('effect-classic-leaving'));
    const incomingStyle = f.dom.window.getComputedStyle(incoming.card);
    const oldStyle = f.dom.window.getComputedStyle(outgoing.card);
    assert.equal(incomingStyle.zIndex, '2');
    assert.equal(oldStyle.zIndex, '1');
    assert.equal(oldStyle.opacity, '1');
    assert.equal(oldStyle.backgroundColor, 'rgb(8, 10, 11)');
    assert.equal(outgoing.card.getAttribute('style'), outgoingStyle);
    assert.equal(f.gallery.querySelectorAll('*').length, count);
    effect.settle([incoming]);
    assertSettled(incoming);
    assertSettled(outgoing);
    assert.ok(incoming.card.classList.contains('effect-classic-card'));
    assert.equal(outgoing.card.classList.contains('effect-classic-card'), false);
    assert.ok(outgoing.card.classList.contains('effect-outgoing'));
    assert.equal(outgoing.card.getAttribute('aria-hidden'), 'true');
    assert.ok(outgoing.card.hasAttribute('inert'));
    assert.ok(outgoing.card.isConnected);
    assert.ok(incoming.card.isConnected);
    effect.destroy();
});

test('layout, settle and destroy are idempotent and preserve pre-existing DOM state', (t) => {
    const f = fixture(t);
    const item = f.item('single');
    item.card.classList.add('unrelated-card', 'effect-classic-card');
    item.photo.classList.add('unrelated-photo');
    item.card.style.setProperty('--unrelated', 'kept');
    const foreign = f.document.createElement('aside');
    foreign.textContent = 'Unrelated content';
    f.gallery.append(foreign);
    const original = f.gallery.innerHTML;
    const rootClass = f.gallery.className;
    const effect = descriptor.create(f.context);
    effect.layout([item]);
    const laidOut = f.gallery.innerHTML;
    for (let i = 0; i < 5; i += 1) {
        effect.layout([item]);
        effect.settle([item]);
    }
    assert.equal(f.gallery.innerHTML, laidOut);
    effect.destroy();
    effect.destroy();
    effect.layout([item]);
    effect.settle([item]);
    effect.transition({ outgoing: item, incoming: item, items: [item] });
    assert.equal(f.gallery.innerHTML, original);
    assert.equal(f.gallery.className, rootClass);
    assert.ok(foreign.isConnected);
});

test('reduced motion settles without adding animation classes', (t) => {
    const f = fixture(t);
    const effect = descriptor.create(f.context);
    const outgoing = f.item('old');
    const incoming = f.item('new');
    effect.layout([outgoing]);
    effect.layout([incoming]);
    effect.transition({ outgoing, incoming, items: [incoming], index: 0, reduced: true });
    assertSettled(outgoing);
    assertSettled(incoming);
    assert.ok(incoming.card.classList.contains('effect-classic-card'));
    effect.destroy();
});

test('CSS is fully scoped, uses a finite fade, and disables it for reduced motion', (t) => {
    const f = fixture(t);
    const rules = Array.from(f.style.sheet.cssRules);
    function checkScoped(list) {
        for (const rule of list) {
            if (rule.type === 1) {
                for (const selector of rule.selectorText.split(',')) {
                    assert.ok(selector.trim().startsWith('.photo-effects.photo-effects--classic'));
                }
            } else if (rule.type === 4) {
                checkScoped(Array.from(rule.cssRules));
            } else {
                assert.equal(rule.type, 7, 'Only namespaced keyframes are allowed outside scoped rules');
                assert.equal(rule.name, 'origami-classic-crossfade');
            }
        }
    }
    checkScoped(rules);
    const enter = rules.find((rule) => rule.selectorText && rule.selectorText.endsWith('.effect-classic-entering'));
    assert.match(enter.style.animation, /origami-classic-crossfade var\(--effect-transition-duration, 1600ms\)/);
    const reduced = rules.find((rule) => rule.conditionText === '(prefers-reduced-motion: reduce)');
    assert.ok(reduced);
    assert.equal(reduced.cssRules[0].style.animation, 'none');
    assert.equal(reduced.cssRules[0].style.opacity, '1');
    assert.doesNotMatch(css, /\binfinite\b|::(?:before|after)|\burl\s*\(|\bperspective\s*:|\b(?:rotate|translate|scale)[XYZ]?\s*\(/i);
});

test('browser UMD preserves the registry and lifecycle causes no external side effects', (t) => {
    const f = fixture(t);
    const forbidden = () => { throw new Error('Unexpected timer, image, network, storage or global listener'); };
    const browserWindow = {
        OrigamiEffectStyles: { existing: { marker: true } },
        setTimeout: forbidden,
        setInterval: forbidden,
        requestAnimationFrame: forbidden,
        fetch: forbidden,
        Image: forbidden,
        XMLHttpRequest: forbidden,
        addEventListener: forbidden,
        localStorage: new Proxy({}, { get: forbidden }),
        sessionStorage: new Proxy({}, { get: forbidden })
    };
    const sandbox = {
        window: browserWindow,
        setTimeout: forbidden,
        setInterval: forbidden,
        requestAnimationFrame: forbidden,
        fetch: forbidden,
        Image: forbidden,
        XMLHttpRequest: forbidden,
        addEventListener: forbidden
    };
    vm.runInNewContext(source, sandbox, { filename: 'classic.js' });
    assert.equal(browserWindow.OrigamiEffectStyles.existing.marker, true);
    assert.equal(typeof browserWindow.OrigamiEffectStyles.classic.create, 'function');
    const effect = browserWindow.OrigamiEffectStyles.classic.create({ ...f.context, window: browserWindow });
    const first = f.item('a');
    const next = f.item('b');
    const before = [first.photo.style.backgroundImage, next.photo.style.backgroundImage];
    const count = f.gallery.querySelectorAll('*').length;
    effect.layout([first]);
    effect.settle([first]);
    effect.layout([next]);
    effect.transition({ outgoing: first, incoming: next, items: [next], index: 0, reduced: false });
    effect.settle([next]);
    effect.destroy();
    assert.equal(f.gallery.querySelectorAll('*').length, count);
    assert.deepEqual([first.photo.style.backgroundImage, next.photo.style.backgroundImage], before);
    assert.doesNotMatch(source, /\b(?:setTimeout|setInterval|requestAnimationFrame|fetch|XMLHttpRequest|Image|addEventListener|localStorage|sessionStorage)\b/);
});
