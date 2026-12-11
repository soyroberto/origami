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
  var MOTION_CLASSES = ['panels-entering', 'panels-leaving', 'panels-open-x', 'panels-open-y'];

  // An internal edge contributes half of the four-pixel separator.
  function position(index, divisions) {
    return index === 0 ? '0%' : 'calc(' + (index * 100 / divisions) + '% + 2px)';
  }

  function extent(index, divisions) {
    var inset = (index > 0 ? 2 : 0) + (index < divisions - 1 ? 2 : 0);
    return inset === 0 ? '100%' : 'calc(' + (100 / divisions) + '% - ' + inset + 'px)';
  }

  function rectangle(column, row, columns, rows) {
    return {
      left: position(column, columns),
      top: position(row, rows),
      width: extent(column, columns),
      height: extent(row, rows)
    };
  }

  function landscapeRectangle(index, count) {
    if (count === 1) return rectangle(0, 0, 1, 1);
    if (count === 2) return rectangle(index, 0, 2, 1);
    if (count === 3) {
      return index === 0 ? rectangle(0, 0, 2, 1) : rectangle(1, index - 1, 2, 2);
    }
    return rectangle(index % 2, Math.floor(index / 2), 2, 2);
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList) {
      throw new TypeError('Panels requires a gallery element.');
    }

    var records = new Map();
    var transitionNumber = 0;
    var destroyed = false;

    // Restore only declarations and classes owned by this instance.
    function record(element) {
      if (!records.has(element)) {
        records.set(element, { properties: new Map(), classes: new Map() });
      }
      return records.get(element);
    }

    function property(element, name, value) {
      var state = record(element);
      if (!state.properties.has(name)) {
        state.properties.set(name, {
          value: element.style.getPropertyValue(name),
          priority: element.style.getPropertyPriority(name)
        });
      }
      element.style.setProperty(name, value);
    }

    function className(element, name, enabled) {
      var state = record(element);
      if (!state.classes.has(name)) state.classes.set(name, element.classList.contains(name));
      element.classList.toggle(name, enabled);
    }

    function clearMotion(card) {
      if (!card) return;
      MOTION_CLASSES.forEach(function (name) { className(card, name, false); });
    }

    function applyRectangle(card, prefix, geometry) {
      Object.keys(geometry).forEach(function (name) {
        property(card, prefix + name, geometry[name]);
      });
    }

    function restore(element, state) {
      state.properties.forEach(function (previous, name) {
        if (previous.value) element.style.setProperty(name, previous.value, previous.priority);
        else element.style.removeProperty(name);
      });
      state.classes.forEach(function (present, name) {
        element.classList.toggle(name, present);
      });
    }

    function visibleItems(items) {
      return Array.isArray(items) ? items.filter(function (item) {
        return item && item.card && item.card.style && item.card.classList;
      }).slice(0, MAX_VISIBLE) : [];
    }

    function layout(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      visible.forEach(function (item, index) {
        className(item.card, 'panels-card', true);
        if (item.photo && item.photo.classList) className(item.photo, 'panels-photo', true);
        applyRectangle(item.card, '--panels-', landscapeRectangle(index, visible.length));
        // Portrait uses full-width bands instead of narrow, heavily cropped columns.
        applyRectangle(item.card, '--panels-portrait-', rectangle(0, index, 1, visible.length));
      });
    }

    function transition(change) {
      if (destroyed || !change || !change.incoming || !change.incoming.card) return;
      var incoming = change.incoming.card;
      var outgoing = change.outgoing && change.outgoing.card;
      clearMotion(incoming);
      clearMotion(outgoing);
      if (change.reduced) return;

      // Only the new panel is clipped; the outgoing photograph stays still beneath it.
      if (outgoing) className(outgoing, 'panels-leaving', true);
      className(incoming, 'panels-entering', true);
      className(incoming, transitionNumber % 2 === 0 ? 'panels-open-x' : 'panels-open-y', true);
      transitionNumber += 1;
    }

    function settle(items) {
      if (destroyed) return;
      var active = new Set();
      visibleItems(items).forEach(function (item) {
        active.add(item.card);
        if (item.photo) active.add(item.photo);
        clearMotion(item.card);
      });
      records.forEach(function (state, element) {
        if (!active.has(element)) {
          restore(element, state);
          records.delete(element);
        }
      });
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(function (state, element) { restore(element, state); });
      records.clear();
      destroyed = true;
    }

    return {
      maxVisible: MAX_VISIBLE,
      layout: layout,
      transition: transition,
      settle: settle,
      destroy: destroy
    };
  }

  return { create: create };
}));
