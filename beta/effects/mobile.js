/* Original hanging-photo mobile. Only already-preloaded engine cards are used. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.OrigamiEffectStyles = root.OrigamiEffectStyles || {};
    root.OrigamiEffectStyles.mobile = factory();
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  var MAX_VISIBLE = 5;
  var CARD_PROPERTIES = ['left', 'top', 'width', 'height', '--mobile-mat'];
  var CARD_CLASSES = ['mobile-card', 'mobile-entering', 'mobile-leaving'];
  var PHOTO_PROPERTIES = ['background-size', 'background-position', 'background-repeat'];

  function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  function px(value) { return value.toFixed(4) + 'px'; }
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
    snapshot.classes.forEach(function (entry) { snapshot.element.classList.toggle(entry[0], entry[1]); });
  }
  function leaf(index, x, y, width, height) {
    return { index: index, x: x, y: y, boxWidth: width, boxHeight: height, mass: 1 };
  }
  function branch(children, y) {
    var mass = children.reduce(function (sum, child) { return sum + child.mass; }, 0);
    return {
      children: children, mass: mass, y: y,
      // Equal nominal loads: unequal groups get inverse-length lever arms.
      x: children.reduce(function (sum, child) { return sum + child.x * child.mass; }, 0) / mass
    };
  }
  function plan(count, portrait) {
    if (count === 1) return branch([leaf(0, 0.5, 0.32, 0.70, 0.52)], 0.14);
    if (portrait && count >= 3) {
      var upper = branch([
        leaf(0, 0.20, 0.32, 0.34, 0.23), leaf(1, 0.60, 0.32, 0.34, 0.23)
      ], 0.23);
      var lower;
      if (count === 3) lower = leaf(2, 0.64, 0.67, 0.54, 0.25);
      else if (count === 4) lower = branch([
        leaf(2, 0.30, 0.70, 0.36, 0.23), leaf(3, 0.76, 0.70, 0.36, 0.23)
      ], 0.59);
      else lower = branch([
        branch([leaf(2, 0.22, 0.73, 0.25, 0.20), leaf(3, 0.52, 0.73, 0.25, 0.20)], 0.66),
        leaf(4, 0.82, 0.73, 0.25, 0.20)
      ], 0.59);
      return branch([upper, lower], 0.12);
    }
    var spacing = 0.82 / count;
    function split(start, length, depth) {
      if (length === 1) return leaf(start, 0.09 + spacing * (start + 0.5),
        0.14 + depth * 0.13, spacing * 0.86, portrait ? 0.48 : 0.36);
      var leftCount = Math.ceil(length / 2);
      return branch([split(start, leftCount, depth + 1),
        split(start + leftCount, length - leftCount, depth + 1)], 0.14 + depth * 0.13);
    }
    return split(0, count, 0);
  }

  function create(context) {
    if (!context || !context.gallery || !context.gallery.classList || !context.gallery.ownerDocument) {
      throw new TypeError('Mobile requires a gallery element.');
    }
    var gallery = context.gallery, view = context.window || gallery.ownerDocument.defaultView;
    var records = new Map();
    var root = null, slots = [], topologyCount = 0, portraitTopology = false, destroyed = false;
    var galleryState = capture(gallery, ['--mobile-perspective'], ['mobile-mounted']);

    function visible(items) {
      return Array.isArray(items) ? items.filter(function (item) {
        return item && item.card && item.card.classList && item.photo && item.photo.classList;
      }).slice(0, MAX_VISIBLE) : [];
    }
    function remember(item) {
      var record = records.get(item.card);
      if (!record) {
        record = {
          card: capture(item.card, CARD_PROPERTIES, CARD_CLASSES),
          photo: capture(item.photo, PHOTO_PROPERTIES, ['mobile-photo']),
          parent: item.card.parentNode, next: item.card.nextSibling, slot: -1, item: item
        };
        records.set(item.card, record);
      }
      return record;
    }
    function release(record) {
      var card = record.card.element;
      restore(record.card); restore(record.photo);
      // Unwrap live cards, but never resurrect a card removed by the engine.
      if (root && root.contains(card) && record.parent) {
        record.parent.insertBefore(card, record.next && record.next.parentNode === record.parent ? record.next : null);
      }
    }
    function removeRig() {
      if (root) root.remove();
      root = null; slots = []; topologyCount = 0;
    }
    function decorateNode(node, parent, depth) {
      var element = gallery.ownerDocument.createElement('div');
      element.className = node.children ? 'mobile-arm' : 'mobile-hanger';
      if (depth === 0) element.classList.add('mobile-rig');
      element.setAttribute('data-mobile-decor', '');
      element.setAttribute('role', 'presentation');
      element.style.setProperty('--mobile-period', (22 + depth * 5 + (node.index || 0) * 1.7) + 's');
      element.style.setProperty('--mobile-phase', (-depth * 4 - (node.index || 0) * 3.1) + 's');
      if (node.children) node.children.forEach(function (child) { decorateNode(child, element, depth + 1); });
      else {
        element.setAttribute('data-mobile-slot', String(node.index));
        slots[node.index] = { element: element, node: node };
      }
      node.element = element;
      parent.appendChild(element);
      return element;
    }
    function configure(node, parent, width, height) {
      var element = node.element;
      var wire = (node.y - (parent ? parent.y : 0.035)) * height;
      element.style.left = px((node.x - (parent ? parent.x : 0)) * width);
      element.style.top = px((node.y - (parent ? parent.y : 0)) * height);
      element.style.setProperty('--mobile-wire', px(wire));
      if (node.children) {
        var left = Math.min.apply(null, node.children.map(function (child) { return child.x; }));
        var right = Math.max.apply(null, node.children.map(function (child) { return child.x; }));
        element.style.setProperty('--mobile-arm-left', px((left - node.x) * width));
        element.style.setProperty('--mobile-arm-width', px((right - left) * width));
        node.children.forEach(function (child) { configure(child, node, width, height); });
      } else slots[node.index].node = node;
    }
    var tree = null;
    function rebuild(nextTree, count, portrait) {
      // A topology change cannot strand current or retiring engine cards in removed decor.
      records.forEach(function (record) {
        if (root && root.contains(record.card.element)) gallery.appendChild(record.card.element);
      });
      removeRig();
      tree = nextTree;
      root = decorateNode(tree, gallery, 0);
      topologyCount = count; portraitTopology = portrait;
    }
    function sizeCard(record, width, height) {
      var slot = slots[record.slot];
      if (!slot) return;
      var item = record.item, card = item.card, photo = item.photo;
      var boxWidth = slot.node.boxWidth * width, boxHeight = slot.node.boxHeight * height;
      var mat = Math.max(0.5, Math.min(7, Math.min(boxWidth, boxHeight) * 0.035));
      var naturalWidth = positive(item.width, 4), naturalHeight = positive(item.height, 3);
      var scale = Math.max(0, Math.min((boxWidth - mat * 2) / naturalWidth, (boxHeight - mat * 2) / naturalHeight));
      var frameWidth = naturalWidth * scale + mat * 2, frameHeight = naturalHeight * scale + mat * 2;
      card.style.left = px(-frameWidth / 2); card.style.top = '0px';
      card.style.width = px(frameWidth); card.style.height = px(frameHeight);
      card.style.setProperty('--mobile-mat', px(mat));
      card.classList.add('mobile-card'); photo.classList.add('mobile-photo');
      photo.style.setProperty('background-size', 'contain');
      photo.style.setProperty('background-position', 'center');
      photo.style.setProperty('background-repeat', 'no-repeat');
      if (card.parentNode !== slot.element) slot.element.appendChild(card);
    }
    function clearMotion(card) { card.classList.remove('mobile-entering', 'mobile-leaving'); }
    function layout(items) {
      if (destroyed) return;
      var active = visible(items);
      if (!active.length) { settle([]); return; }
      var bounds = gallery.getBoundingClientRect();
      var width = positive(bounds.width, positive(gallery.clientWidth, positive(view && view.innerWidth, 1024)));
      var height = positive(bounds.height, positive(gallery.clientHeight, positive(view && view.innerHeight, 768)));
      var portrait = width / height < 1.1;
      active.forEach(remember);
      if (!root || topologyCount !== active.length || portraitTopology !== portrait) rebuild(plan(active.length, portrait), active.length, portrait);
      configure(tree, null, width, height);
      gallery.classList.add('mobile-mounted');
      gallery.style.setProperty('--mobile-perspective', px(Math.max(700, width * 1.3)));
      active.forEach(function (item, index) { records.get(item.card).slot = index; });
      // Outgoing and incoming share the same physical hanger, including on resize.
      records.forEach(function (record) {
        if (record.card.element.parentNode && record.slot >= 0) sizeCard(record, width, height);
      });
    }
    function transition(change) {
      if (destroyed || !change || !change.incoming || !change.incoming.card) return;
      var incoming = change.incoming.card, outgoing = change.outgoing && change.outgoing.card;
      clearMotion(incoming); if (outgoing) clearMotion(outgoing);
      if (change.reduced || incoming === outgoing) return;
      if (!records.has(incoming)) return; // Engine must lay out before transition.
      incoming.classList.add('mobile-entering');
      if (outgoing && records.has(outgoing)) outgoing.classList.add('mobile-leaving');
    }
    function settle(items) {
      if (destroyed) return;
      var active = new Set(visible(items).map(function (item) { return item.card; }));
      records.forEach(function (record, card) {
        clearMotion(card);
        if (!active.has(card)) { release(record); records.delete(card); }
      });
      if (!active.size) {
        removeRig(); tree = null;
        restore(galleryState);
      }
    }
    function destroy() {
      if (destroyed) return;
      Array.from(records.values()).reverse().forEach(release);
      records.clear(); removeRig(); tree = null; restore(galleryState);
      destroyed = true;
    }
    return { maxVisible: MAX_VISIBLE, layout: layout, transition: transition, settle: settle, destroy: destroy };
  }
  return { create: create };
}));
