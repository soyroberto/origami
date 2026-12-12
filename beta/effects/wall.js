/* Origami photo wall: arranges only the engine's already-preloaded cards. */
(function (root, factory) {
  'use strict';
  var descriptor = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = descriptor;
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.wall = descriptor;
  }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var MAX_VISIBLE = 12;
  var CARD_CLASSES = ['wall-card', 'wall-entering', 'wall-leaving'];
  var GEOMETRY = ['left', 'top', 'width', 'height'];

  function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function pixels(value) { return Number(value.toFixed(5)) + 'px'; }

  function property(element, name, value) {
    if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
  }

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

  // Every row fills the plane. A short album never leaves unused grid cells.
  // At capacity this is 4 x 3 in landscape and 3 x 4 in portrait.
  function rowCounts(count, portrait) {
    var rows = count <= 3 ? (portrait ? count : 1) :
      Math.round(Math.sqrt(count * (portrait ? 4 / 3 : 3 / 4)));
    rows = Math.max(1, Math.min(count, rows));
    var counts = Array(rows).fill(Math.floor(count / rows));
    var order = counts.map(function (_, index) { return index; });
    order.sort(function (a, b) {
      return Math.abs(a - (rows - 1) / 2) - Math.abs(b - (rows - 1) / 2) || a - b;
    });
    for (var index = 0; index < count % rows; index++) counts[order[index]]++;
    return counts;
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList || !context.gallery.ownerDocument) {
      throw new TypeError('Wall requires a gallery element.');
    }
    var gallery = context.gallery;
    var view = context.window || gallery.ownerDocument.defaultView;
    var duration = positive(Number(context.duration), 1600);
    var records = new Map();
    var plane = null;
    var galleryState = null;
    var destroyed = false;

    function visibleItems(items) {
      return Array.isArray(items) ? items.filter(function (item) {
        return item && item.card && item.card.style && item.card.classList &&
          item.photo && item.photo.style && item.photo.classList;
      }).slice(0, MAX_VISIBLE) : [];
    }

    function remember(item) {
      var state = records.get(item.card);
      if (!state) {
        state = {
          card: capture(item.card, GEOMETRY, CARD_CLASSES),
          photo: capture(item.photo, [], ['wall-photo']),
          slot: -1
        };
        records.set(item.card, state);
      }
      item.card.classList.add('wall-card');
      item.photo.classList.add('wall-photo');
      return state;
    }

    function clearMotion(card) { card.classList.remove('wall-entering', 'wall-leaving'); }

    function ensurePlane() {
      if (plane) return;
      galleryState = capture(gallery, ['--wall-perspective'], ['wall-ready']);
      plane = gallery.ownerDocument.createElement('div');
      plane.className = 'wall-plane';
      plane.setAttribute('role', 'presentation');
      plane.style.setProperty('--wall-cell-duration', duration + 'ms');
      gallery.appendChild(plane);
      gallery.classList.add('wall-ready');
    }

    // The engine, not the strategy, owns card removal and jQuery data cleanup.
    // Unwrap still-attached cards; never reattach a card the engine has retired.
    function release(card, state) {
      restore(state.card);
      restore(state.photo);
      if (plane && card.parentNode === plane && plane.parentNode === gallery) {
        gallery.insertBefore(card, plane);
      }
      records.delete(card);
    }

    function removePlane() {
      if (plane) {
        if (plane.parentNode === gallery) {
          while (plane.firstChild) gallery.insertBefore(plane.firstChild, plane);
          gallery.removeChild(plane);
        }
        plane = null;
      }
      if (galleryState) restore(galleryState);
      galleryState = null;
    }

    function applyGeometry(card, rectangle) {
      GEOMETRY.forEach(function (name) { property(card, name, pixels(rectangle[name])); });
    }

    function layout(items) {
      if (destroyed) return;
      var visible = visibleItems(items);
      if (!visible.length) { settle([]); return; }
      var current = new Set(visible.map(function (item) { return item.card; }));
      // reset() can detach a whole album without invoking a transition.
      records.forEach(function (state, card) {
        if (!current.has(card) && card.parentNode !== plane && card.parentNode !== gallery) release(card, state);
      });
      ensurePlane();
      var bounds = gallery.getBoundingClientRect();
      var width = positive(bounds.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1024)));
      var height = positive(bounds.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 768)));
      // Overscan covers the complete projected viewport throughout the camera path.
      // The cross-axis allowance also protects very tall/wide embedded stages.
      var planeWidth = width * 1.52 + height * 0.04;
      var planeHeight = height * 1.52 + width * 0.04;
      var counts = rowCounts(visible.length, height > width);
      var rowHeight = planeHeight / counts.length;
      var gap = Math.min(22, Math.max(6, Math.min(width, height) * 0.018),
        planeWidth / Math.max.apply(Math, counts) * 0.12, rowHeight * 0.12);
      property(gallery, '--wall-perspective', pixels(Math.max(width, height) * 6));
      property(plane, 'width', pixels(planeWidth));
      property(plane, 'height', pixels(planeHeight));
      property(plane, 'margin-left', pixels(-planeWidth / 2));
      property(plane, 'margin-top', pixels(-planeHeight / 2));
      property(plane, '--wall-pan-left', pixels(-width * 0.07));
      property(plane, '--wall-pan-right', pixels(width * 0.07));
      property(plane, '--wall-pan-top', pixels(-height * 0.055));
      property(plane, '--wall-pan-bottom', pixels(height * 0.055));
      var rectangles = [];
      counts.forEach(function (columns, row) {
        var columnWidth = planeWidth / columns;
        for (var column = 0; column < columns; column++) {
          rectangles.push({
            left: column * columnWidth + gap / 2,
            top: row * rowHeight + gap / 2,
            width: columnWidth - gap,
            height: rowHeight - gap
          });
        }
      });
      visible.forEach(function (item, index) {
        var state = remember(item);
        state.slot = index;
        applyGeometry(item.card, rectangles[index]);
        if (item.card.parentNode !== plane) plane.appendChild(item.card);
      });
      // A direct resize during a flip keeps both faces in the same cell too.
      records.forEach(function (state, card) {
        if (!current.has(card) && card.parentNode === plane && rectangles[state.slot]) {
          applyGeometry(card, rectangles[state.slot]);
        }
      });
    }

    function transition(change) {
      if (destroyed || !change || !change.incoming || !change.incoming.card || !change.incoming.photo) return;
      var incoming = change.incoming;
      var outgoing = change.outgoing;
      remember(incoming);
      clearMotion(incoming.card);
      if (outgoing && outgoing.card && outgoing.photo) {
        remember(outgoing);
        clearMotion(outgoing.card);
      }
      if (change.reduced || !outgoing || !outgoing.card || incoming.card === outgoing.card) return;
      // layout() has already placed the new item in its predecessor's array slot.
      // Neither this call nor settle() changes the continuously animated plane.
      incoming.card.classList.add('wall-entering');
      outgoing.card.classList.add('wall-leaving');
    }

    function settle(items) {
      if (destroyed) return;
      var current = new Set(visibleItems(items).map(function (item) { return item.card; }));
      records.forEach(function (state, card) {
        if (current.has(card)) clearMotion(card);
        else release(card, state);
      });
      if (!current.size) removePlane();
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(function (state, card) { release(card, state); });
      records.clear();
      removePlane();
      destroyed = true;
    }

    return { maxVisible: MAX_VISIBLE, layout: layout, transition: transition, settle: settle, destroy: destroy };
  }

  return { create: create };
}));
