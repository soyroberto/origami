(function (root, factory) {
  'use strict';

  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.kenburns = factory();
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var ENTERING = 'effect-kenburns-entering';
  var LEAVING = 'effect-kenburns-leaving';

  function seedFor(id) {
    var text = String(id == null ? '' : id);
    var seed = 2166136261;
    for (var index = 0; index < text.length; index += 1) {
      seed = Math.imul(seed ^ text.charCodeAt(index), 16777619) >>> 0;
    }
    return seed;
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.style) {
      throw new TypeError('Ken Burns requires a gallery element.');
    }

    // Remember only properties owned by this instance, never entire style attributes.
    var owned = new Map();
    var destroyed = false;

    function remember(element) {
      var record = owned.get(element);
      if (!record) {
        record = { styles: new Map(), classes: new Map() };
        owned.set(element, record);
      }
      return record;
    }

    function style(element, property, value) {
      var record = remember(element);
      if (!record.styles.has(property)) {
        record.styles.set(property, {
          value: element.style.getPropertyValue(property),
          priority: element.style.getPropertyPriority(property)
        });
      }
      if (element.style.getPropertyValue(property) !== value) {
        element.style.setProperty(property, value);
      }
    }

    function toggle(element, name, enabled) {
      var record = remember(element);
      if (!record.classes.has(name)) {
        record.classes.set(name, element.classList.contains(name));
      }
      element.classList.toggle(name, enabled);
    }

    function restore(element, record) {
      record.styles.forEach(function (original, property) {
        if (original.value) {
          element.style.setProperty(property, original.value, original.priority);
        } else {
          element.style.removeProperty(property);
        }
      });
      record.classes.forEach(function (present, name) {
        element.classList.toggle(name, present);
      });
      owned.delete(element);
    }

    function valid(item) {
      return item && item.card && item.card.style && item.photo && item.photo.style;
    }

    function layout(items) {
      if (destroyed) return;
      (items || []).forEach(function (item) {
        if (!valid(item)) return;
        var seed = seedFor(item.id);
        var horizontal = (seed & 1) ? 1 : -1;
        var vertical = (seed & 2) ? 1 : -1;
        var zoomOut = (seed & 4) !== 0;
        var fromScale = zoomOut ? '1.10' : '1.04';
        var toScale = zoomOut ? '1.04' : '1.10';
        var from = 'translate3d(' + (horizontal * -1.2) + '%, ' +
          (vertical * -0.8) + '%, 0) scale(' + fromScale + ')';
        var to = 'translate3d(' + (horizontal * 1.2) + '%, ' +
          (vertical * 0.8) + '%, 0) scale(' + toScale + ')';

        style(item.card, 'left', '0px');
        style(item.card, 'top', '0px');
        style(item.card, 'width', '100%');
        style(item.card, 'height', '100%');
        style(item.photo, '--kenburns-from', from);
        style(item.photo, '--kenburns-to', to);
        style(item.photo, '--kenburns-duration', (18000 + (seed % 7) * 1000) + 'ms');
      });
    }

    function transition(change) {
      if (destroyed || !change || change.reduced) return;
      // Card opacity and photo motion animate separately; outgoing keeps its pose.
      if (valid(change.outgoing)) {
        toggle(change.outgoing.card, ENTERING, false);
        toggle(change.outgoing.card, LEAVING, true);
      }
      if (valid(change.incoming)) {
        toggle(change.incoming.card, LEAVING, false);
        toggle(change.incoming.card, ENTERING, true);
      }
    }

    function settle(items) {
      if (destroyed) return;
      var current = new Set();
      (items || []).forEach(function (item) {
        if (!valid(item)) return;
        current.add(item.card);
        current.add(item.photo);
        toggle(item.card, ENTERING, false);
        toggle(item.card, LEAVING, false);
      });
      // Release retired cards each cycle instead of retaining an entire album.
      owned.forEach(function (record, element) {
        if (!current.has(element)) restore(element, record);
      });
    }

    function destroy() {
      if (destroyed) return;
      owned.forEach(function (record, element) {
        restore(element, record);
      });
      destroyed = true;
    }

    return {
      maxVisible: 1,
      layout: layout,
      transition: transition,
      settle: settle,
      destroy: destroy
    };
  }

  return { create: create };
}));
