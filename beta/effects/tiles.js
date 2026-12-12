/* Teselas: original adaptive sliding mosaic; only preloaded engine-owned photos. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.tiles = factory();
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  var MAX_VISIBLE = 6;
  var MOTION = ['tiles-shifting', 'tiles-entering', 'tiles-leaving'];
  var EDGES = ['left', 'top', 'width', 'height'];

  function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  // A fixed slicing topology is essential: interpolating unrelated mosaics would
  // open holes. Both cells in a column share the same moving vertical edges;
  // their horizontal cut is shared too. Portrait transposes this whole tree.
  function partition(count, phase, portrait) {
    if (!count) return [];
    var columns = Math.ceil(count / 2);
    var heroColumn = columns === 3 ? [0, 2, 1][phase % 3] : phase % columns;
    var heroBottom = phase % 2 === 1;
    var widths = columns === 1 ? [1] : columns === 2 ? [0.38, 0.38] : [0.19, 0.19, 0.19];
    if (columns > 1) {
      widths[heroColumn] = columns === 2 ? 0.62 : 0.54;
      if (columns === 3) widths[(heroColumn + 1) % columns] = 0.27;
    }
    var result = [], x = 0;
    for (var column = 0; column < columns; column++) {
      var rows = Math.min(2, count - column * 2);
      var cut = column === heroColumn ? (heroBottom ? 0.28 : 0.72) : ((column + phase) % 2 ? 0.44 : 0.56);
      for (var row = 0; row < rows; row++) {
        var y = row === 0 ? 0 : cut;
        var height = rows === 1 ? 1 : row === 0 ? cut : 1 - cut;
        result.push(portrait
          ? {left: y, top: x, width: height, height: widths[column]}
          : {left: x, top: y, width: widths[column], height: height});
      }
      x += widths[column];
    }
    return result;
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList || !context.gallery.style) {
      throw new TypeError('Tiles requires a gallery element.');
    }
    var gallery = context.gallery;
    var view = context.window || gallery.ownerDocument.defaultView;
    // One bounded ownership Map, no nested Maps retaining retired snapshots.
    var records = new Map();
    var cards = [], rectangles = [], phase = 0, pending = null, destroyed = false;

    function record(element) {
      if (!records.has(element)) records.set(element, {properties: [], classes: []});
      return records.get(element);
    }

    function property(element, name, value) {
      var state = record(element);
      if (!state.properties.some(function (entry) { return entry[0] === name; })) {
        state.properties.push([name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]);
      }
      element.style.setProperty(name, value);
    }

    function className(element, name, enabled) {
      var state = record(element);
      if (!state.classes.some(function (entry) { return entry[0] === name; })) {
        state.classes.push([name, element.classList.contains(name)]);
      }
      element.classList.toggle(name, enabled);
    }

    function restore(element, state) {
      state.properties.forEach(function (entry) {
        if (entry[1]) element.style.setProperty(entry[0], entry[1], entry[2]);
        else element.style.removeProperty(entry[0]);
      });
      state.classes.forEach(function (entry) { element.classList.toggle(entry[0], entry[1]); });
    }

    function visibleItems(items) {
      return (Array.isArray(items) ? items : []).filter(function (item) {
        return item && item.card && item.card.classList && item.card.style && item.photo && item.photo.classList;
      }).slice(0, MAX_VISIBLE);
    }

    function geometry(card, prefix, rectangle) {
      EDGES.forEach(function (edge) {
        property(card, prefix + edge, String(rectangle[edge] * 100) + '%');
      });
    }

    function clearMotion(card) {
      MOTION.forEach(function (name) { className(card, name, false); });
    }

    function decorate(item) {
      className(item.card, 'tiles-card', true);
      className(item.photo, 'tiles-photo', true);
    }

    function portrait() {
      var bounds = gallery.getBoundingClientRect();
      var width = positive(bounds.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1200)));
      var height = positive(bounds.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 800)));
      return height > width;
    }

    function prune(visible) {
      var current = new Set([gallery]);
      visible.forEach(function (item) { current.add(item.card); current.add(item.photo); });
      records.forEach(function (state, element) {
        if (!current.has(element)) {
          restore(element, state);
          records.delete(element);
        }
      });
    }

    property(gallery, '--tiles-duration', positive(Number(context.duration), 1600) + 'ms');

    function layout(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      var nextCards = visible.map(function (item) { return item.card; });
      var changed = [];
      if (cards.length === nextCards.length) {
        nextCards.forEach(function (card, index) { if (card !== cards[index]) changed.push(index); });
      }
      var replacement = cards.length > 0 && changed.length === 1;
      // Advance here, not in transition: the engine skips transition entirely
      // with reduced motion. Repeated layouts/resizes must not advance the turn.
      if (replacement) {
        phase = (phase + 1) % 6;
        pending = {index: changed[0], from: rectangles, outgoing: cards[changed[0]], incoming: nextCards[changed[0]]};
      } else if (cards.length !== nextCards.length || changed.length > 1) {
        phase = 0;
        pending = null;
        prune(visible);
      }
      var next = partition(visible.length, phase, portrait());
      visible.forEach(function (item, index) {
        decorate(item);
        geometry(item.card, '--tiles-', next[index]);
        geometry(item.card, '--tiles-from-', pending && pending.from[index] ? pending.from[index] : next[index]);
      });
      cards = nextCards;
      rectangles = next;
    }

    function transition(change) {
      if (destroyed || !change || !change.incoming || !change.outgoing || change.incoming === change.outgoing) return;
      var visible = visibleItems(change.items);
      var index = visible.findIndex(function (item) { return item.card === change.incoming.card; });
      if (index < 0 || !rectangles[index]) return;
      if (change.reduced) { settle(visible); return; }
      decorate(change.outgoing);
      var outgoing = change.outgoing.card;
      var incoming = change.incoming.card;
      // The retiring cell follows exactly the incoming cell's geometry. Photos
      // slide in opposite directions inside their clipped, coincident shells.
      // No extra wrappers/clones, no opaque incoming backing hiding the old photo.
      geometry(outgoing, '--tiles-', rectangles[index]);
      geometry(outgoing, '--tiles-from-', pending && pending.from[index] ? pending.from[index] : rectangles[index]);
      var horizontal = phase % 2 === 1;
      var sign = phase % 4 < 2 ? 1 : -1;
      [incoming, outgoing].forEach(function (card) {
        clearMotion(card);
        property(card, '--tiles-travel-x', horizontal ? sign * 100 + '%' : '0%');
        property(card, '--tiles-travel-y', horizontal ? '0%' : sign * 100 + '%');
      });
      visible.forEach(function (item) { className(item.card, 'tiles-shifting', true); });
      className(outgoing, 'tiles-shifting', true);
      className(outgoing, 'tiles-leaving', true);
      className(incoming, 'tiles-entering', true);
    }

    function settle(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      visible.forEach(function (item) {
        if (!records.has(item.card)) return;
        clearMotion(item.card);
        EDGES.forEach(function (edge) {
          property(item.card, '--tiles-from-' + edge, item.card.style.getPropertyValue('--tiles-' + edge));
        });
        ['--tiles-travel-x', '--tiles-travel-y'].forEach(function (name) { property(item.card, name, '0%'); });
      });
      // Engine owns removal (including jQuery data/handlers). Restore and forget
      // retired elements here, even when they are already detached by finish().
      prune(visible);
      pending = null;
      cards = visible.map(function (item) { return item.card; });
      if (!cards.length) { rectangles = []; phase = 0; }
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(function (state, element) { restore(element, state); });
      records.clear();
      cards = [];
      rectangles = [];
      pending = null;
      destroyed = true;
    }

    return {maxVisible: MAX_VISIBLE, layout: layout, transition: transition, settle: settle, destroy: destroy};
  }

  return {create: create};
}));
