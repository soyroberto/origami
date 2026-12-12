/* Estampas: a single physical stack of complete photographic prints.
 * Only arranges the engine's already-loaded cards; no assets or extra DOM.
 */
(function (root, factory) {
  'use strict';
  var descriptor = factory();
  if (typeof module === 'object' && module.exports) module.exports = descriptor;
  else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.vintage = descriptor;
  }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var MAX_VISIBLE = 5;
  var ANGLES = [-1.6, 2.2, -3.1, 1.1, -2.5, 3.0, -0.7];
  var MOTION = ['vintage-entering', 'vintage-receding', 'vintage-leaving'];
  var CARD_PROPERTIES = [
    'left', 'top', 'width', 'height', '--vintage-angle', '--vintage-mat',
    '--vintage-bottom', '--vintage-order', '--vintage-depth', '--vintage-pose', '--vintage-left', '--vintage-top',
    '--vintage-z', '--vintage-shadow-y', '--vintage-shadow-blur',
    '--vintage-from-left', '--vintage-from-top', '--vintage-from-pose',
    '--vintage-from-shadow-y', '--vintage-from-shadow-blur'
  ];
  var PHOTO_PROPERTIES = [
    'inset', 'background-size', 'background-position', 'background-repeat',
    '--vintage-focus', '--vintage-from-focus'
  ];

  function capture(element, properties, classes) {
    return {
      element: element,
      properties: properties.map(function (name) {
        return [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)];
      }),
      classes: classes.map(function (name) { return [name, element.classList.contains(name)]; })
    };
  }

  function restore(snapshot) {
    snapshot.properties.forEach(function (entry) {
      if (entry[1]) snapshot.element.style.setProperty(entry[0], entry[1], entry[2]);
      else snapshot.element.style.removeProperty(entry[0]);
    });
    snapshot.classes.forEach(function (entry) {
      snapshot.element.classList.toggle(entry[0], entry[1]);
    });
  }

  function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function px(value) { return value.toFixed(6) + 'px'; }
  function percent(value) { return (value * 100).toFixed(6) + '%'; }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList) {
      throw new TypeError('Vintage requires a gallery element.');
    }
    var gallery = context.gallery;
    var view = context.window || gallery.ownerDocument.defaultView;
    // One bounded Map, keyed only by cards. Snapshots use arrays, not nested Maps.
    var records = new Map();
    var rootState = capture(gallery, ['--vintage-perspective'], []);
    var serial = 0;
    var layoutSignature = '';
    var destroyed = false;

    function visibleItems(items) {
      return (Array.isArray(items) ? items : []).filter(function (item) {
        return item && item.card && item.card.style && item.card.classList &&
          item.photo && item.photo.style && item.photo.classList;
      }).slice(0, MAX_VISIBLE);
    }

    function remember(item) {
      var state = records.get(item.card);
      if (!state) {
        state = {
          card: capture(item.card, CARD_PROPERTIES, ['vintage-card'].concat(MOTION)),
          photo: capture(item.photo, PHOTO_PROPERTIES, ['vintage-photo']),
          rank: serial++,
          angle: ANGLES[(serial - 1) % ANGLES.length],
          current: null,
          previous: null
        };
        records.set(item.card, state);
      }
      return state;
    }

    function clearMotion(card) {
      MOTION.forEach(function (name) { card.classList.remove(name); });
    }

    function release(card, state) {
      restore(state.card);
      restore(state.photo);
      // Drop both snapshots and scalar geometry as soon as the engine retires a card.
      state.current = state.previous = null;
      records.delete(card);
    }

    function dimensions() {
      var rect = gallery.getBoundingClientRect();
      var width = positive(rect.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1024)));
      var height = positive(rect.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 768)));
      var shortSide = Math.min(width, height);
      var stride = shortSide * 0.018;
      var margin = shortSide * 0.085;
      var centerX = width * 0.48;
      var centerY = height * 0.52;
      return {
        width: width, height: height, stride: stride,
        centerX: centerX, centerY: centerY,
        perspective: Math.max(800, shortSide * 4),
        // Reserve a sixth, retiring position as well as the five visible prints.
        // All cards share this central envelope: deliberately NOT scattered slots.
        availableWidth: 2 * Math.min(centerX - margin, width - centerX - MAX_VISIBLE * stride - margin),
        availableHeight: 2 * Math.min(centerY - MAX_VISIBLE * stride * 0.7 - margin, height - centerY - margin)
      };
    }

    function geometry(item, state, depth, count, stage) {
      var ratio = positive(item.width, 4) / positive(item.height, 3);
      ratio = Math.min(1000, Math.max(0.001, ratio));
      var mat = Math.min(24, Math.max(6, Math.min(stage.width, stage.height) * 0.024),
        Math.min(stage.availableWidth, stage.availableHeight) * 0.09);
      var bottom = mat * 1.45;
      // Fit the entire paper, including asymmetric borders, the largest rotation
      // and perspective expansion. Depth only changes the pose, never photo crop.
      var angle = 3.2 * Math.PI / 180;
      var cosine = Math.cos(angle), sine = Math.sin(angle);
      var projection = stage.perspective / (stage.perspective - 12);
      var borderWidth = mat * 2, borderHeight = mat + bottom;
      var contentHeight = Math.max(0.000001, Math.min(
        (stage.availableWidth / projection - borderWidth * cosine - borderHeight * sine) / (ratio * cosine + sine),
        (stage.availableHeight / projection - borderWidth * sine - borderHeight * cosine) / (ratio * sine + cosine)
      ));
      var z = 2 * (count - depth + 1);
      var scale = 1 - depth * 0.026;
      return {
        left: percent((stage.centerX + depth * stage.stride) / stage.width),
        top: percent((stage.centerY - depth * stage.stride * 0.7) / stage.height),
        width: percent((contentHeight * ratio + borderWidth) / stage.width),
        height: percent((contentHeight + borderHeight) / stage.height),
        mat: px(mat), bottom: px(bottom), angle: state.angle + 'deg',
        order: String(count - depth + 1), depth: String(depth), z: px(z),
        pose: 'translate3d(-50%, -50%, ' + px(z) + ') rotateZ(' + state.angle + 'deg) scale(' + scale.toFixed(6) + ')',
        shadowY: px(Math.max(2, 8 - depth)),
        shadowBlur: px(Math.max(4, 19 - depth * 2)),
        focus: px(depth * 0.105)
      };
    }

    function apply(item, state, target) {
      var card = item.card, photo = item.photo;
      var from = state.previous || target;
      card.classList.add('vintage-card');
      photo.classList.add('vintage-photo');
      ['left', 'top', 'width', 'height'].forEach(function (name) {
        card.style.setProperty(name, target[name]);
      });
      ['angle', 'mat', 'bottom', 'order', 'depth', 'z', 'pose'].forEach(function (name) {
        card.style.setProperty('--vintage-' + name, target[name]);
      });
      card.style.setProperty('--vintage-left', target.left);
      card.style.setProperty('--vintage-top', target.top);
      card.style.setProperty('--vintage-shadow-y', target.shadowY);
      card.style.setProperty('--vintage-shadow-blur', target.shadowBlur);
      card.style.setProperty('--vintage-from-left', from.left);
      card.style.setProperty('--vintage-from-top', from.top);
      card.style.setProperty('--vintage-from-pose', from.pose);
      card.style.setProperty('--vintage-from-shadow-y', from.shadowY);
      card.style.setProperty('--vintage-from-shadow-blur', from.shadowBlur);
      photo.style.setProperty('inset', 'var(--vintage-mat) var(--vintage-mat) var(--vintage-bottom)');
      photo.style.setProperty('background-size', 'contain');
      photo.style.setProperty('background-position', 'center');
      photo.style.setProperty('background-repeat', 'no-repeat');
      photo.style.setProperty('--vintage-focus', target.focus);
      photo.style.setProperty('--vintage-from-focus', from.focus);
      state.current = target;
    }

    function layout(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      var active = new Set(visible.map(function (item) { return item.card; }));
      // A manifest reset can remove old DOM without a transition. Release those
      // detached cards here, but leave the attached outgoing card to the engine.
      records.forEach(function (state, card) {
        if (!active.has(card) && !card.isConnected) release(card, state);
      });
      if (!visible.length) { layoutSignature = ''; return; }
      visible.forEach(remember);
      visible.sort(function (a, b) { return records.get(b.card).rank - records.get(a.card).rank; });
      var stage = dimensions();
      var signature = [stage.width, stage.height].concat(visible.map(function (item) {
        return records.get(item.card).rank;
      })).join(':');
      var changed = signature !== layoutSignature;
      gallery.style.setProperty('--vintage-perspective', px(stage.perspective));
      visible.forEach(function (item, depth) {
        var state = records.get(item.card);
        if (changed) state.previous = state.current;
        apply(item, state, geometry(item, state, depth, visible.length, stage));
      });
      layoutSignature = signature;
    }

    function transition(change) {
      if (destroyed || !change || !change.incoming || !change.incoming.card) return;
      var visible = visibleItems(change.items);
      if (!visible.some(function (item) { return item.card === change.incoming.card; })) return;
      layout(visible);
      visible.forEach(function (item) { clearMotion(item.card); });
      var outgoing = change.outgoing;
      if (outgoing && outgoing.card) clearMotion(outgoing.card);
      // The engine skips transition() under reduced motion; support explicit
      // reduced calls as well, without a single transient animation class.
      if (change.reduced) return;
      visible.forEach(function (item) {
        var state = records.get(item.card);
        if (item.card !== change.incoming.card && state.previous &&
            state.previous.pose !== state.current.pose) {
          item.card.classList.add('vintage-receding');
        }
      });
      var previous = outgoing && records.get(outgoing.card);
      if (previous && outgoing.card !== change.incoming.card) {
        previous.previous = previous.current;
        apply(outgoing, previous, geometry(outgoing, previous, visible.length, visible.length, dimensions()));
        outgoing.card.classList.add('vintage-leaving');
      }
      change.incoming.card.classList.add('vintage-entering');
    }

    function settle(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      layout(visible);
      var active = new Set(visible.map(function (item) { return item.card; }));
      records.forEach(function (state, card) {
        clearMotion(card);
        if (!active.has(card)) release(card, state);
        else {
          state.previous = null;
          // Keep the next cycle's start variables in sync with the settled pose.
          var current = state.current;
          card.style.setProperty('--vintage-from-left', current.left);
          card.style.setProperty('--vintage-from-top', current.top);
          card.style.setProperty('--vintage-from-pose', current.pose);
          card.style.setProperty('--vintage-from-shadow-y', current.shadowY);
          card.style.setProperty('--vintage-from-shadow-blur', current.shadowBlur);
          state.photo.element.style.setProperty('--vintage-from-focus', current.focus);
        }
      });
      if (!visible.length) {
        records.clear();
        layoutSignature = '';
        serial = 0;
        restore(rootState);
      }
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(function (state, card) { release(card, state); });
      records.clear();
      restore(rootState);
      layoutSignature = '';
      destroyed = true;
    }

    return { maxVisible: MAX_VISIBLE, layout: layout, transition: transition, settle: settle, destroy: destroy };
  }

  return { create: create };
}));
