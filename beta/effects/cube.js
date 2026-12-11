(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.cube = factory();
  }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var CARD_CLASS = 'effect-cube-card';
  var PHOTO_CLASS = 'effect-cube-photo';
  var ENTER_CLASS = 'effect-cube-entering';
  var LEAVE_CLASS = 'effect-cube-leaving';
  var DIRECTION = '--cube-direction';
  var DEPTH = '--cube-depth';

  function readProperty(element, property) {
    return {
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property)
    };
  }

  function restoreProperty(element, property, saved) {
    if (saved.value) {
      element.style.setProperty(property, saved.value, saved.priority);
    } else {
      element.style.removeProperty(property);
    }
  }

  function rememberClasses(element, names) {
    return names.map(function (name) {
      return { name: name, present: element.classList.contains(name) };
    });
  }

  function restoreClasses(element, saved) {
    saved.forEach(function (entry) {
      element.classList.toggle(entry.name, entry.present);
    });
  }

  // Numeric IDs alternate exactly; other IDs get a stable, lightweight parity.
  function directionFor(id) {
    if (typeof id === 'number' && Number.isSafeInteger(id)) {
      return Math.abs(id % 2) === 0 ? 1 : -1;
    }
    var text = String(id == null ? '' : id);
    var hash = 0;
    for (var i = 0; i < text.length; i += 1) {
      hash = ((hash * 31) + text.charCodeAt(i)) | 0;
    }
    return (hash & 1) === 0 ? 1 : -1;
  }

  function create(context) {
    var gallery = context.gallery;
    var hostWindow = context.window;
    var originalDepth = readProperty(gallery, DEPTH);
    var records = new Map();
    var destroyed = false;
    var depthChanged = false;

    function remember(item) {
      if (!item || !item.card || !item.photo) return null;
      var record = records.get(item.card);
      if (!record) {
        record = {
          card: item.card,
          photo: item.photo,
          cardClasses: rememberClasses(item.card, [CARD_CLASS, ENTER_CLASS, LEAVE_CLASS]),
          photoClasses: rememberClasses(item.photo, [PHOTO_CLASS]),
          direction: readProperty(item.card, DIRECTION)
        };
        records.set(item.card, record);
      }
      record.card.classList.add(CARD_CLASS);
      record.photo.classList.add(PHOTO_CLASS);
      return record;
    }

    function clearMotion(record) {
      record.card.classList.remove(ENTER_CLASS, LEAVE_CLASS);
      restoreProperty(record.card, DIRECTION, record.direction);
    }

    function restore(record) {
      restoreClasses(record.card, record.cardClasses);
      restoreClasses(record.photo, record.photoClasses);
      restoreProperty(record.card, DIRECTION, record.direction);
    }

    function updateDepth() {
      // The shared pivot is half a face-width behind the image plane.
      // Measure only on layout; the host owns resize and transition timing.
      var width = gallery.clientWidth || gallery.getBoundingClientRect().width;
      if (!(width > 0) && hostWindow) width = hostWindow.innerWidth;
      if (Number.isFinite(width) && width > 0) {
        gallery.style.setProperty(DEPTH, (width / 2) + 'px');
        depthChanged = true;
      }
    }

    function layout(items) {
      if (destroyed) return;
      updateDepth();
      (items || []).forEach(remember);
    }

    function settle(items) {
      if (destroyed) return;
      var current = new Set();
      (items || []).forEach(function (item) {
        var record = remember(item);
        if (!record) return;
        current.add(record.card);
        clearMotion(record);
      });
      // Release outgoing cards before the host removes them, avoiding retained DOM.
      records.forEach(function (record, card) {
        if (!current.has(card)) {
          restore(record);
          records.delete(card);
        }
      });
    }

    function transition(change) {
      if (destroyed || !change) return;
      if (change.reduced) {
        settle(change.items || (change.incoming ? [change.incoming] : []));
        return;
      }
      var outgoing = remember(change.outgoing);
      var incoming = remember(change.incoming);
      if (!outgoing || !incoming || outgoing.card === incoming.card) return;

      clearMotion(outgoing);
      clearMotion(incoming);
      var direction = String(directionFor(change.incoming.id));
      outgoing.card.style.setProperty(DIRECTION, direction);
      incoming.card.style.setProperty(DIRECTION, direction);
      // Sibling faces share one perspective and pivot, and rotate in lockstep.
      // CSS animations begin when these classes are added; no timers are needed.
      outgoing.card.classList.add(LEAVE_CLASS);
      incoming.card.classList.add(ENTER_CLASS);
    }

    function destroy() {
      if (destroyed) return;
      records.forEach(restore);
      records.clear();
      if (depthChanged) restoreProperty(gallery, DEPTH, originalDepth);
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
