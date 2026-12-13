/* Original browser implementation inspired by folding photo screensavers.
 * No Apple code/assets. The authenticated manifest source remains the only loader.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrigamiGallery = api;
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var serial = 0;

  function attach(options) {
    options = options || {};
    var gallery = options.gallery && (options.gallery.nodeType ? options.gallery : options.gallery[0]);
    var win = options.window || (gallery && gallery.ownerDocument.defaultView);
    if (!win || !gallery || !win.jQuery || !win.ShiftingTilesAlbumQueue) throw new TypeError('Origami requires the gallery, window and album queue');
    var $ = win.jQuery, $gallery = $(gallery), doc = win.document;
    if ($gallery.data('shiftingtiles-playback')) throw new Error('Gallery playback already mounted');
    var namespace = '.origamiFolds' + (++serial);
    var queue = win.ShiftingTilesAlbumQueue.create(options.images || []);
    var members = new Set(options.images || []), leaves = [], sequence = 0, step = 0;
    var hold = null, deadline = null, finishTimer = null, pending = null, active = null;
    var destroyed = false, generation = 0, observer = null;
    var interval = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : 6000;
    var duration = Number(options.transitionMs) > 0 ? Number(options.transitionMs) : 1600;
    var loadTimeout = Number(options.loadTimeoutMs) > 0 ? Number(options.loadTimeoutMs) : 12000;
    var motion = win.matchMedia ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var motionMode = normalizeMotionMode(options.motionMode), reducedMotion = !!(motion && motion.matches);
    var fadeDuration = Math.min(duration, 400), stageWidth = null, stageHeight = null, rootAxis = 'x';
    $gallery.addClass('origami-gallery');
    gallery.style.setProperty('--origami-duration', duration + 'ms');
    gallery.style.setProperty('--origami-fade-duration', fadeDuration + 'ms');
    syncMotionClasses();

    function node(className) { var el = doc.createElement('div'); el.className = className; return el; }
    function paused() { return doc.hidden || !!gallery.closest('[hidden], [inert]'); }
    function normalizeMotionMode(value) { return value === 'full' || value === 'none' ? value : 'auto'; }
    function effectiveMotion() { return motionMode === 'auto' ? (reducedMotion ? 'fade' : 'full') : motionMode; }
    function syncMotionClasses() {
      $gallery.removeClass('effect-motion-full effect-motion-none effect-reduced-fade');
      if (motionMode === 'full') $gallery.addClass('effect-motion-full');
      else if (motionMode === 'none') $gallery.addClass('effect-motion-none');
      else if (reducedMotion) $gallery.addClass('effect-reduced-fade');
    }
    function setMotionMode(value) {
      if (destroyed) return controller;
      var next = normalizeMotionMode(value);
      if (next === motionMode) return controller;
      finish();
      motionMode = next;
      syncMotionClasses();
      return controller;
    }
    function motionChanged() {
      if (destroyed) return;
      var next = !!(motion && motion.matches);
      if (next === reducedMotion) return;
      if (motionMode === 'auto') finish();
      reducedMotion = next;
      syncMotionClasses();
    }
    function clear(name) {
      if (name === 'hold' && hold !== null) { win.clearTimeout(hold); hold = null; }
      if (name === 'deadline' && deadline !== null) { win.clearTimeout(deadline); deadline = null; }
      if (name === 'finish' && finishTimer !== null) { win.clearTimeout(finishTimer); finishTimer = null; }
    }
    function schedule() {
      clear('hold');
      if (!destroyed && !paused() && !pending && !active && queue.stats().albumSize > 0) {
        hold = win.setTimeout(function () { hold = null; frame(); }, interval);
      }
    }
    function visibleURLs() { return leaves.map(function (leaf) { return leaf.url; }); }
    function reserve(count) {
      var cycle = queue.stats().cycle, values = queue.reserve(count, visibleURLs());
      if (cycle !== queue.stats().cycle) $gallery.trigger('st-galleryrestart');
      return values;
    }
    function disposeImages(transaction) {
      transaction.slots.forEach(function (slot) {
        if (!slot.image) return;
        slot.image.onload = slot.image.onerror = null;
        // Clear the underlying request too, not merely its callbacks.
        slot.image.src = '';
        slot.image = null;
      });
    }
    function cancelPending(failedUrl) {
      if (!pending) return;
      var transaction = pending; pending = null;
      clear('deadline');
      transaction.slots.forEach(function (slot) {
        if (slot.url === failedUrl) queue.fail(slot.url); else queue.release(slot.url);
      });
      disposeImages(transaction);
      $gallery.trigger('st-preload-cancelled');
    }
    function rect(x, y, width, height) { return { x: x, y: y, width: width, height: height }; }
    function split(area, axis, ratio) {
      return axis === 'x' ? [rect(area.x, area.y, area.width * ratio, area.height), rect(area.x + area.width * ratio, area.y, area.width * (1 - ratio), area.height)] :
        [rect(area.x, area.y, area.width, area.height * ratio), rect(area.x, area.y + area.height * ratio, area.width, area.height * (1 - ratio))];
    }
    function opposite(axis) { return axis === 'x' ? 'y' : 'x'; }
    function geometry() {
      var whole = rect(0, 0, 100, 100), halves = split(whole, rootAxis, 0.5), axis = opposite(rootAxis);
      var left = split(halves[0], axis, 0.5), right = split(halves[1], axis, 0.5);
      return { whole: whole, halves: halves, left: left, right: right };
    }
    // A bounded fold/unfold cycle: 1 → 2 → 3 → 4 → 3 → 2 → 1.
    // On portrait screens the first fold is horizontal, not a skinny desktop grid.
    function plan() {
      var g = geometry();
      if (!leaves.length) return { remove: [], areas: [g.whole], axis: rootAxis, next: step };
      var states = [
        { remove: [0], areas: g.halves, axis: rootAxis },
        { remove: [0], areas: g.left, axis: opposite(rootAxis) },
        { remove: [2], areas: g.right, axis: opposite(rootAxis) },
        { remove: [0, 1], areas: [g.halves[0]], axis: opposite(rootAxis) },
        { remove: [1, 2], areas: [g.halves[1]], axis: opposite(rootAxis) },
        { remove: [0, 1], areas: [g.whole], axis: rootAxis }
      ];
      var result = states[step];
      return { remove: result.remove.slice(), areas: result.areas.slice(), axis: result.axis, next: (step + 1) % states.length };
    }
    function position(el, area) {
      el.style.left = area.x + '%'; el.style.top = area.y + '%';
      el.style.width = area.width + '%'; el.style.height = area.height + '%';
    }
    function photo(slot, area) {
      var pane = node('origami-pane'), image = node('origami-photo');
      var marker = {};
      position(pane, area);
      image.style.backgroundImage = 'url(' + JSON.stringify(slot.url) + ')';
      $(image).data('st-photo-url', slot.url).data('st-natural-width', slot.width).data('st-natural-height', slot.height)
        .data('st-image-request', marker).data('st-image-loaded-request', marker);
      pane.appendChild(image);
      return { id: ++sequence, url: slot.url, width: slot.width, height: slot.height, area: area, pane: pane, image: image };
    }
    function finish() {
      if (!active) return;
      clear('finish');
      active.overlays.forEach(function (el) { el.remove(); });
      active = null;
      $gallery.removeClass('origami-transitioning');
      $gallery.trigger('st-animate-after');
      schedule();
    }
    function foldingOverlay(leaf, axis, reverse) {
      var overlay = node('origami-fold origami-fold--' + axis + (reverse ? ' origami-fold--reverse' : ''));
      overlay.setAttribute('aria-hidden', 'true');
      overlay.setAttribute('inert', '');
      position(overlay, leaf.area);
      // The two faces use the SAME cover projection. The image is never
      // independently fitted into each half (which would duplicate/stretch it).
      var bounds = leaf.image.getBoundingClientRect();
      var width = bounds.width || Math.max(1, gallery.clientWidth * leaf.area.width / 100 - 4);
      var height = bounds.height || Math.max(1, gallery.clientHeight * leaf.area.height / 100 - 4);
      var scale = Math.max(width / leaf.width, height / leaf.height);
      var imageWidth = leaf.width * scale, imageHeight = leaf.height * scale;
      for (var i = 0; i < 2; i++) {
        var face = node('origami-fold__face origami-fold__face--' + i);
        var surface = node('origami-fold__surface');
        surface.style.backgroundImage = leaf.image.style.backgroundImage;
        surface.style.backgroundSize = imageWidth + 'px ' + imageHeight + 'px';
        surface.style.backgroundPosition = ((width - imageWidth) / 2 - (axis === 'x' ? i * width / 2 : 0)) + 'px ' +
          ((height - imageHeight) / 2 - (axis === 'y' ? i * height / 2 : 0)) + 'px';
        face.appendChild(surface); overlay.appendChild(face);
      }
      return overlay;
    }
    function fadingOverlay(leaf) {
      var overlay = node('origami-fade'), image = node('origami-fade__photo');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.setAttribute('inert', '');
      position(overlay, leaf.area);
      image.style.backgroundImage = leaf.image.style.backgroundImage;
      overlay.appendChild(image);
      return overlay;
    }
    function activate(transaction) {
      if (destroyed || pending !== transaction || transaction.turn !== generation) return;
      if (paused()) { cancelPending(); return; }
      var action = transaction.action, old = leaves.slice();
      var outgoing = action.remove.map(function (index) { return old[index]; });
      var additions = transaction.slots.map(function (slot, i) { return photo(slot, action.areas[i]); });
      var overlays = [], effect = effectiveMotion();
      if (old.length && effect !== 'none') {
        outgoing.forEach(function (leaf, i) {
          overlays.push(effect === 'fade' ? fadingOverlay(leaf) : foldingOverlay(leaf, action.axis, i % 2));
        });
      }
      var insertAt = action.remove.length ? Math.min.apply(Math, action.remove) : 0;
      leaves = old.filter(function (_, index) { return action.remove.indexOf(index) < 0; });
      leaves.splice.apply(leaves, [insertAt, 0].concat(additions));
      // Make new tiles ineligible before inserting them. Viewer mutations run
      // asynchronously, so none can open until the folding overlay is gone.
      if (overlays.length) $gallery.addClass('origami-transitioning');
      additions.forEach(function (leaf) { gallery.appendChild(leaf.pane); });
      overlays.forEach(function (overlay) { gallery.appendChild(overlay); });
      outgoing.forEach(function (leaf) { $(leaf.pane).remove(); });
      transaction.slots.forEach(function (slot) { queue.commit(slot.url); });
      pending = null; clear('deadline'); disposeImages(transaction);
      stageWidth = gallery.clientWidth; stageHeight = gallery.clientHeight;
      step = action.next;
      if (old.length) $gallery.trigger('st-animate-before');
      $gallery.css('visibility', '');
      additions.forEach(function (leaf) { $(leaf.image).trigger('st-image-ready'); });
      if (!old.length) $gallery.trigger('st-initial-ready');
      if (overlays.length) {
        active = { overlays: overlays, urls: outgoing.map(function (leaf) { return leaf.url; }) };
        var animation = active;
        // A layout read starts every face (or flat fade) from its initial state together.
        void gallery.offsetWidth;
        overlays.forEach(function (overlay) { overlay.classList.add(effect === 'fade' ? 'origami-fade--closing' : 'origami-fold--closing'); });
        $gallery.trigger('st-animate');
        // Bounded fallback covers animation cancellation/disabled animations.
        finishTimer = win.setTimeout(function () { if (active === animation) finish(); }, (effect === 'fade' ? fadeDuration : duration) + 180);
      } else {
        if (old.length) $gallery.trigger('st-animate-after');
        schedule();
      }
    }
    function load(action, urls) {
      clear('hold');
      var transaction = { turn: generation, action: action, slots: urls.map(function (url) { return { url: url, image: null, loaded: false }; }) };
      pending = transaction;
      deadline = win.setTimeout(function () {
        if (pending !== transaction) return;
        // Timeout is transient, not proof the photo is permanently broken.
        cancelPending(); schedule();
      }, loadTimeout);
      transaction.slots.forEach(function (slot) {
        if (pending !== transaction) return;
        var image = slot.image = new win.Image();
        image.decoding = 'async';
        image.onload = function () {
          if (pending !== transaction || transaction.turn !== generation || destroyed) return;
          if (!(image.naturalWidth > 0 && image.naturalHeight > 0)) { cancelPending(slot.url); schedule(); return; }
          slot.width = image.naturalWidth; slot.height = image.naturalHeight; slot.loaded = true;
          image.onload = image.onerror = null;
          if (transaction.slots.every(function (candidate) { return candidate.loaded; })) activate(transaction);
        };
        image.onerror = function () {
          if (pending !== transaction || destroyed) return;
          cancelPending(slot.url); schedule();
        };
        image.src = slot.url;
      });
    }
    function frame() {
      if (destroyed || paused() || pending || active || !queue.stats().albumSize) return false;
      if (!leaves.length || (leaves.length === 1 && step === 0)) rootAxis = gallery.clientWidth >= gallery.clientHeight ? 'x' : 'y';
      var action = plan(), urls = reserve(action.areas.length);
      if (!urls.length && leaves.length) {
        // Odd tails/small albums replace one photo instead of starving the last
        // unseen URL behind an impossible two-photo split. Keep topology/step.
        var index = sequence % leaves.length;
        action = { remove: [index], areas: [leaves[index].area], axis: opposite(rootAxis), next: step };
        urls = reserve(1);
      }
      if (!urls.length) { schedule(); return false; }
      load(action, urls);
      return true;
    }
    function reset(nextImages) {
      ++generation; clear('hold'); cancelPending(); finish(); clear('hold');
      leaves.forEach(function (leaf) { $(leaf.pane).remove(); }); leaves = []; step = 0;
      queue = win.ShiftingTilesAlbumQueue.create(nextImages);
      $gallery.css('visibility', 'hidden');
    }
    function update(_event, images) {
      images = Array.isArray(images) ? images : [];
      members = new Set(images);
      if (active && active.urls.some(function (url) { return !members.has(url); })) finish();
      var foreign = leaves.some(function (leaf) { return !members.has(leaf.url); });
      if (foreign || !images.length) reset(images);
      else {
        queue.setImages(images);
        if (pending && pending.slots.some(function (slot) { return !members.has(slot.url); })) cancelPending();
      }
      if (!leaves.length) frame();
      schedule();
    }
    function visibility() {
      if (paused()) { clear('hold'); cancelPending(); finish(); clear('hold'); }
      else { if (!leaves.length) frame(); schedule(); }
    }
    function resized() {
      // Stable panes use percentages. End an in-flight pixel-projected overlay
      // immediately on rotation/resize rather than leave a misaligned fold.
      var width = gallery.clientWidth, height = gallery.clientHeight;
      if (width === stageWidth && height === stageHeight) return;
      stageWidth = width; stageHeight = height;
      finish();
    }
    function end(event) {
      if (!active || !event.originalEvent) return;
      var target = event.target, name = event.originalEvent.animationName || '';
      var foldEnd = target.classList.contains('origami-fold__face--1') && /^origami-fold-/.test(name);
      var fadeEnd = target.classList.contains('origami-fade') && name === 'origami-reduced-fade';
      if ((foldEnd || fadeEnd) && active.overlays.some(function (overlay) { return overlay === target || overlay.contains(target); })) finish();
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true; ++generation;
      clear('hold'); cancelPending(); finish(); clear('finish');
      $gallery.off(namespace); $(doc).off(namespace);
      win.removeEventListener('resize', resized);
      if (motion) {
        if (motion.removeEventListener) motion.removeEventListener('change', motionChanged);
        else if (motion.removeListener) motion.removeListener(motionChanged);
      }
      if (observer) observer.disconnect();
      leaves.forEach(function (leaf) { $(leaf.pane).remove(); }); leaves = [];
      $gallery.removeClass('origami-gallery origami-transitioning effect-motion-full effect-motion-none effect-reduced-fade').removeData('shiftingtiles-playback');
      gallery.style.removeProperty('--origami-duration');
      gallery.style.removeProperty('--origami-fade-duration');
    }
    var controller = { frame: frame, destroy: destroy, setMotionMode: setMotionMode, stats: function () {
      var state = queue.stats();
      state.visibleURLs = visibleURLs(); state.loading = !!pending; state.animating = !!active;
      state.style = 'origami'; state.photoCount = leaves.length; state.step = step;
      state.paused = paused(); state.motionMode = motionMode; state.effectiveMotion = effectiveMotion();
      return state;
    } };
    $gallery.data('shiftingtiles-playback', controller);
    $gallery.on('st-photos-update' + namespace, update).on('animationend' + namespace, end);
    $(doc).on('visibilitychange' + namespace, visibility);
    win.addEventListener('resize', resized);
    if (motion) {
      if (motion.addEventListener) motion.addEventListener('change', motionChanged);
      else if (motion.addListener) motion.addListener(motionChanged);
    }
    if (win.MutationObserver) {
      observer = new win.MutationObserver(visibility);
      for (var ancestor = gallery; ancestor; ancestor = ancestor.parentElement) {
        observer.observe(ancestor, { attributes: true, attributeFilter: ['hidden', 'inert'] });
      }
    }
    $gallery.css('visibility', 'hidden');
    frame();
    return controller;
  }
  return { attach: attach };
}));
