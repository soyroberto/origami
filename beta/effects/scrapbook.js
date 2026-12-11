(function (root, factory) {
  'use strict';
  var descriptor = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = descriptor;
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.scrapbook = descriptor;
  }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var CARD_PROPERTIES = [
    'left', 'top', 'width', 'height', '--scrapbook-angle',
    '--scrapbook-mat', '--scrapbook-order'
  ];
  var PHOTO_PROPERTIES = ['inset', 'background-size', 'background-position', 'background-repeat'];
  var CARD_CLASSES = ['scrapbook-card', 'scrapbook-entering', 'scrapbook-leaving'];

  function capture(element, properties, classes) {
    return {
      element: element,
      styles: properties.map(function (name) {
        return [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)];
      }),
      classes: classes.map(function (name) { return [name, element.classList.contains(name)]; })
    };
  }

  function restore(snapshot) {
    snapshot.styles.forEach(function (entry) {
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

  function percent(value) {
    return (value * 100).toFixed(5) + '%';
  }

  // Each slot includes the rotated frame's bounds, not just its unrotated photo.
  function slotsFor(count, width, height) {
    if (count === 1) return [[0.5, 0.5, 0.82, 0.82, -2]];
    if (count === 2) {
      return width / height >= 1.1
        ? [[0.265, 0.46, 0.43, 0.78, -3], [0.735, 0.54, 0.43, 0.78, 2.5]]
        : [[0.47, 0.26, 0.84, 0.40, -2.5], [0.53, 0.74, 0.84, 0.40, 2.5]];
    }
    return width / height >= 1.2
      ? [[0.18, 0.43, 0.29, 0.70, -3], [0.5, 0.57, 0.29, 0.70, 2.5], [0.82, 0.45, 0.29, 0.70, -2]]
      : [[0.265, 0.27, 0.43, 0.40, -3], [0.735, 0.27, 0.43, 0.40, 2.5], [0.5, 0.745, 0.74, 0.39, -2]];
  }

  return {
    create: function (context) {
      var gallery = context.gallery;
      var view = context.window;
      var records = new Map();
      var destroyed = false;

      function remember(item) {
        if (!item || !item.card || !item.photo) return null;
        var record = records.get(item.card);
        if (!record) {
          record = {
            card: capture(item.card, CARD_PROPERTIES, CARD_CLASSES),
            photo: capture(item.photo, PHOTO_PROPERTIES, ['scrapbook-photo'])
          };
          records.set(item.card, record);
        }
        return record;
      }

      function clearMotion(card) {
        card.classList.remove('scrapbook-entering', 'scrapbook-leaving');
      }

      return {
        maxVisible: 3,
        layout: function (items) {
          if (destroyed) return;
          var visible = (items || []).slice(0, 3);
          var rect = gallery.getBoundingClientRect();
          var width = positive(rect.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1024)));
          var height = positive(rect.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 768)));
          var slots = slotsFor(visible.length, width, height);

          visible.forEach(function (item, index) {
            if (!remember(item)) return;
            var slot = slots[index];
            var radians = Math.abs(slot[4]) * Math.PI / 180;
            var cosine = Math.cos(radians);
            var sine = Math.sin(radians);
            var slotWidth = width * slot[2];
            var slotHeight = height * slot[3];
            var mat = Math.min(24, Math.max(8, Math.min(width, height) * 0.019), Math.min(slotWidth, slotHeight) * 0.08);
            var photoWidth = positive(item.width, 4);
            var photoHeight = positive(item.height, 3);
            var ratio = photoWidth / photoHeight;
            // Cap only pathological metadata; ordinary panorama/portrait ratios remain intact.
            ratio = Math.min(1000, Math.max(0.001, ratio));
            var borderBounds = 2 * mat * (cosine + sine);
            var contentHeight = Math.max(0, Math.min(
              (slotWidth - borderBounds) / (ratio * cosine + sine),
              (slotHeight - borderBounds) / (ratio * sine + cosine)
            ));
            var frameWidth = contentHeight * ratio + 2 * mat;
            var frameHeight = contentHeight + 2 * mat;

            item.card.classList.add('scrapbook-card');
            item.card.style.setProperty('left', percent(slot[0]));
            item.card.style.setProperty('top', percent(slot[1]));
            item.card.style.setProperty('width', percent(frameWidth / width));
            item.card.style.setProperty('height', percent(frameHeight / height));
            item.card.style.setProperty('--scrapbook-angle', slot[4] + 'deg');
            item.card.style.setProperty('--scrapbook-mat', mat.toFixed(3) + 'px');
            item.card.style.setProperty('--scrapbook-order', String(index + 1));
            item.photo.classList.add('scrapbook-photo');
            item.photo.style.setProperty('inset', 'var(--scrapbook-mat)');
            item.photo.style.setProperty('background-size', 'contain');
            item.photo.style.setProperty('background-position', 'center');
            item.photo.style.setProperty('background-repeat', 'no-repeat');
          });
        },
        transition: function (change) {
          if (destroyed || !change) return;
          var incoming = change.incoming;
          var outgoing = change.outgoing;
          if (incoming && remember(incoming)) clearMotion(incoming.card);
          if (outgoing && remember(outgoing)) clearMotion(outgoing.card);
          if (change.reduced) return;
          if (incoming && incoming.card) incoming.card.classList.add('scrapbook-entering');
          if (outgoing && outgoing.card) outgoing.card.classList.add('scrapbook-leaving');
        },
        settle: function (items) {
          if (destroyed) return;
          var current = new Set((items || []).map(function (item) { return item.card; }));
          records.forEach(function (record, card) {
            clearMotion(card);
            if (!current.has(card)) {
              restore(record.card);
              restore(record.photo);
              records.delete(card);
            }
          });
        },
        destroy: function () {
          if (destroyed) return;
          records.forEach(function (record) {
            restore(record.card);
            restore(record.photo);
          });
          records.clear();
          destroyed = true;
        }
      };
    }
  };
}));
