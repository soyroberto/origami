/* Sliding rectangular panels, independently implemented; no third-party code/assets. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.panels = factory();
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var MAX_VISIBLE = 4;
  var EDGES = ['left', 'top', 'width', 'height'];
  var MOTION = ['panels-moving', 'panels-entering', 'panels-leaving'];
  var TRAVEL = ['--panels-enter-x', '--panels-enter-y', '--panels-exit-x', '--panels-exit-y'];
  var CARD_PROPERTIES = EDGES.map(function (edge) { return '--panels-' + edge; })
    .concat(EDGES.map(function (edge) { return '--panels-from-' + edge; }), TRAVEL);
  // Keep a constant slicing topology. Interpolating shared edges is a complete
  // partition at EVERY point of the animation, not just its two endpoints.
  var COMPOSITIONS = [
    [0.62, 0.38, 0.67], [0.46, 0.65, 0.40],
    [0.58, 0.44, 0.73], [0.39, 0.61, 0.46],
    [0.65, 0.34, 0.59], [0.49, 0.56, 0.35],
    [0.56, 0.68, 0.52], [0.43, 0.46, 0.70]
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

  function restoreProperty(snapshot, entry) {
    if (entry[1]) snapshot.element.style.setProperty(entry[0], entry[1], entry[2]);
    else snapshot.element.style.removeProperty(entry[0]);
  }

  function restore(snapshot) {
    snapshot.properties.forEach(function (entry) { restoreProperty(snapshot, entry); });
    snapshot.classes.forEach(function (entry) { snapshot.element.classList.toggle(entry[0], entry[1]); });
  }

  function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  // Rectangles are normalized [left, top, right, bottom]. Portrait is the
  // transpose of this intentional composition, never a separate strip layout.
  function rectangles(count, phase, portrait) {
    var cuts = COMPOSITIONS[phase], x = cuts[0], a = cuts[1], b = cuts[2], result;
    if (count === 1) result = [[0, 0, 1, 1]];
    else if (count === 2) result = [[0, 0, x, 1], [x, 0, 1, 1]];
    else if (count === 3) result = [[0, 0, x, 1], [x, 0, 1, b], [x, b, 1, 1]];
    else result = [[0, 0, x, a], [x, 0, 1, b], [0, a, x, 1], [x, b, 1, 1]];
    return portrait ? result.map(function (r) { return [r[1], r[0], r[3], r[2]]; }) : result;
  }

  function percent(value, inset) {
    var percentage = Number((value * 100).toFixed(6)) + '%';
    return inset ? 'calc(' + percentage + (inset > 0 ? ' + ' : ' - ') + Math.abs(inset) + 'px)' : percentage;
  }

  function geometry(rectangle) {
    var left = rectangle[0] > 0 ? 1 : 0, top = rectangle[1] > 0 ? 1 : 0;
    var right = rectangle[2] < 1 ? 1 : 0, bottom = rectangle[3] < 1 ? 1 : 0;
    // Two one-pixel insets make a thin black seam, with no outer frame.
    return [percent(rectangle[0], left), percent(rectangle[1], top),
      percent(rectangle[2] - rectangle[0], -left - right),
      percent(rectangle[3] - rectangle[1], -top - bottom)];
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList) {
      throw new TypeError('Panels requires a gallery element.');
    }
    var gallery = context.gallery, view = context.window || gallery.ownerDocument.defaultView;
    var records = new Map();
    var stage = capture(gallery, ['--panels-duration'], []);
    var slots = [], phase = 0, transitionNumber = 0, destroyed = false;
    gallery.style.setProperty('--panels-duration', positive(Number(context.duration), 1600) + 'ms');

    function visibleItems(items) {
      return Array.isArray(items) ? items.filter(function (item) {
        return item && item.card && item.card.style && item.card.classList &&
          item.photo && item.photo.style && item.photo.classList;
      }).slice(0, MAX_VISIBLE) : [];
    }

    function remember(item, index) {
      var record = records.get(item.card);
      if (!record) {
        record = {
          card: capture(item.card, CARD_PROPERTIES, ['panels-card'].concat(MOTION)),
          photo: capture(item.photo, [], ['panels-photo']),
          slot: index, from: null, to: null
        };
        records.set(item.card, record);
      }
      record.slot = index;
      item.card.classList.add('panels-card');
      item.photo.classList.add('panels-photo');
      return record;
    }

    function apply(record, from, to) {
      record.from = from.slice();
      record.to = to.slice();
      var start = geometry(from), finish = geometry(to);
      EDGES.forEach(function (edge, index) {
        record.card.element.style.setProperty('--panels-from-' + edge, start[index]);
        record.card.element.style.setProperty('--panels-' + edge, finish[index]);
      });
    }

    function release(card, record) {
      restore(record.card);
      restore(record.photo);
      records.delete(card);
    }

    function clearMotion(record) {
      MOTION.forEach(function (name) { record.card.element.classList.remove(name); });
      record.card.properties.forEach(function (entry) {
        if (TRAVEL.indexOf(entry[0]) >= 0) restoreProperty(record.card, entry);
      });
    }

    function layout(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      if (!visible.length) { settle([]); return; }
      var current = new Set(visible.map(function (item) { return item.card; }));
      // Album resets can remove all old nodes without invoking settle first.
      records.forEach(function (record, card) {
        if (!current.has(card) && card.parentElement !== gallery) release(card, record);
      });
      var replacement = slots.length === visible.length && visible.some(function (item, index) {
        var record = records.get(item.card);
        return !record || record.slot !== index;
      });
      if (replacement) phase = (phase + 1) % COMPOSITIONS.length;
      var bounds = gallery.getBoundingClientRect();
      var width = positive(bounds.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1024)));
      var height = positive(bounds.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 768)));
      var next = rectangles(visible.length, phase, height > width);
      var previous = slots;
      visible.forEach(function (item, index) {
        var record = remember(item, index);
        // Repeated layout calls during a transition must not change its start
        // or restart its CSS animation. The engine settles before real resize.
        var from = replacement && previous[index] ? previous[index] :
          (item.card.classList.contains('panels-moving') && record.from ? record.from : next[index]);
        apply(record, from, next[index]);
      });
      slots = next;
    }

    function transition(change) {
      if (destroyed || !change) return;
      if (change.reduced) { settle(change.items || []); return; }
      if (!change.incoming || !change.outgoing || change.incoming.card === change.outgoing.card) return;
      var visible = visibleItems(change.items);
      if (!visible.some(function (item) { return item.card === change.incoming.card; })) return;
      var incoming = records.get(change.incoming.card);
      if (!incoming) { layout(visible); incoming = records.get(change.incoming.card); }
      if (!incoming) return;
      var outgoing = remember(change.outgoing, incoming.slot);
      // Both photographs have precisely the same moving viewport. They meet
      // edge-to-edge as they translate, so there is no fade, wipe, or blank hole.
      apply(outgoing, incoming.from, incoming.to);
      var direction = transitionNumber++ % 4;
      var dx = direction % 2 === 0 ? (direction === 0 ? '100%' : '-100%') : '0%';
      var dy = direction % 2 === 1 ? (direction === 1 ? '100%' : '-100%') : '0%';
      var ex = dx === '100%' ? '-100%' : dx === '-100%' ? '100%' : '0%';
      var ey = dy === '100%' ? '-100%' : dy === '-100%' ? '100%' : '0%';
      visible.forEach(function (item) {
        var record = records.get(item.card);
        if (!record) return;
        clearMotion(record);
        item.card.classList.add('panels-moving');
      });
      clearMotion(outgoing);
      outgoing.card.element.classList.add('panels-moving', 'panels-leaving');
      incoming.card.element.classList.add('panels-entering');
      [incoming, outgoing].forEach(function (record) {
        [dx, dy, ex, ey].forEach(function (value, index) {
          record.card.element.style.setProperty(TRAVEL[index], value);
        });
      });
    }

    function settle(items) {
      if (destroyed) return;
      var visible = visibleItems(items), current = new Set(visible.map(function (item) { return item.card; }));
      records.forEach(function (record, card) {
        if (!current.has(card)) release(card, record);
        else {
          clearMotion(record);
          if (record.to) apply(record, record.to, record.to);
        }
      });
      // Only scalar geometry survives a cycle; every retired card/photo is
      // restored and deleted from the sole strategy-owned Map. DOM removal
      // belongs to the shared engine (including its jQuery data cleanup).
      slots = visible.map(function (item) {
        var record = records.get(item.card);
        return record && record.to ? record.to.slice() : [0, 0, 1, 1];
      });
      if (!visible.length) { records.clear(); slots = []; phase = 0; }
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(function (record, card) { release(card, record); });
      records.clear();
      slots = [];
      restore(stage);
      destroyed = true;
    }

    return { maxVisible: MAX_VISIBLE, layout: layout, transition: transition, settle: settle, destroy: destroy };
  }

  return { create: create };
}));
