(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.floating = factory();
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var CARD_CLASSES = ['floating-card', 'floating-entering', 'floating-leaving'];
  var PHOTO_PROPERTIES = ['background-size', 'background-position', 'background-repeat'];
  var CARD_PROPERTIES = [
    '--floating-x', '--floating-y', '--floating-slot-w', '--floating-slot-h',
    '--floating-mobile-x', '--floating-mobile-y',
    '--floating-mobile-w', '--floating-mobile-h', '--floating-aspect',
    '--floating-period', '--floating-delay', '--floating-tilt',
    '--floating-drift-x', '--floating-drift-y', '--floating-depth', '--floating-layer'
  ];
  var ARRANGEMENTS = {
    1: [
      ['50%', '50%', '76vw', '76dvh', '50%', '50%', '84vw', '76dvh']
    ],
    2: [
      ['27%', '45%', '40vw', '68dvh', '46%', '27%', '78vw', '37dvh'],
      ['73%', '55%', '40vw', '68dvh', '54%', '73%', '78vw', '37dvh']
    ],
    3: [
      ['19%', '44%', '28vw', '66dvh', '46%', '19%', '76vw', '25dvh'],
      ['50%', '56%', '28vw', '66dvh', '54%', '50%', '76vw', '25dvh'],
      ['81%', '44%', '28vw', '66dvh', '46%', '81%', '76vw', '25dvh']
    ]
  };
  var MOTION = [
    ['39s', '-8s', '-1.2deg', '7px', '-9px', '0.975', '2'],
    ['47s', '-23s', '0.9deg', '-8px', '8px', '0.99', '3'],
    ['43s', '-15s', '-0.6deg', '6px', '9px', '0.965', '1']
  ];

  function rememberStyle(element, properties) {
    return properties.map(function (property) {
      return [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)];
    });
  }

  function restoreStyle(element, snapshot) {
    snapshot.forEach(function (entry) {
      if (entry[1]) element.style.setProperty(entry[0], entry[1], entry[2]);
      else element.style.removeProperty(entry[0]);
    });
  }

  function aspect(item) {
    var width = Number(item.width);
    var height = Number(item.height);
    var ratio = width / height;
    return width > 0 && height > 0 && Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3;
  }

  function create(context) {
    if (!context || !context.gallery) throw new TypeError('Floating requires a gallery element.');
    var records = new Map();
    var destroyed = false;

    function remember(item) {
      if (!item || !item.card || !item.photo) return null;
      var record = records.get(item.card);
      if (!record) {
        record = {
          card: item.card,
          photo: item.photo,
          cardStyle: rememberStyle(item.card, CARD_PROPERTIES),
          photoStyle: rememberStyle(item.photo, PHOTO_PROPERTIES),
          classes: CARD_CLASSES.map(function (name) { return item.card.classList.contains(name); })
        };
        records.set(item.card, record);
      }
      return record;
    }

    function restore(record) {
      restoreStyle(record.card, record.cardStyle);
      restoreStyle(record.photo, record.photoStyle);
      CARD_CLASSES.forEach(function (name, index) {
        record.card.classList.toggle(name, record.classes[index]);
      });
    }

    function layout(items) {
      if (destroyed) return;
      var visible = (Array.isArray(items) ? items : []).filter(function (item) {
        return item && item.card && item.photo;
      }).slice(0, 3);
      var arrangement = ARRANGEMENTS[visible.length];
      visible.forEach(function (item, index) {
        remember(item);
        item.card.classList.add('floating-card');
        var values = arrangement[index].concat([String(aspect(item))], MOTION[index]);
        CARD_PROPERTIES.forEach(function (property, position) {
          item.card.style.setProperty(property, values[position]);
        });
        item.photo.style.setProperty('background-size', 'contain');
        item.photo.style.setProperty('background-position', 'center');
        item.photo.style.setProperty('background-repeat', 'no-repeat');
      });
    }

    function transition(change) {
      if (destroyed || !change) return;
      var incoming = remember(change.incoming);
      var outgoing = remember(change.outgoing);
      if (incoming) {
        incoming.card.classList.remove('floating-leaving', 'floating-entering');
        if (!change.reduced) incoming.card.classList.add('floating-entering');
      }
      if (outgoing) {
        outgoing.card.classList.remove('floating-entering', 'floating-leaving');
        if (!change.reduced) outgoing.card.classList.add('floating-leaving');
      }
    }

    function settle(items) {
      if (destroyed) return;
      var current = new Set((Array.isArray(items) ? items : []).map(function (item) {
        return item && item.card;
      }));
      records.forEach(function (record, card) {
        if (!current.has(card)) {
          // Release retired cards so an indefinitely running album does not retain them.
          restore(record);
          records.delete(card);
        } else {
          card.classList.remove('floating-entering', 'floating-leaving');
        }
      });
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(restore);
      records.clear();
      destroyed = true;
    }

    return { maxVisible: 3, layout: layout, transition: transition, settle: settle, destroy: destroy };
  }

  return { create: create };
}));
