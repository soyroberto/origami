/* Shared lifecycle for optional photo effects. No auth/network configuration.
 * Strategies only arrange already-authorized, preloaded photos.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrigamiEffects = api;
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var serial = 0;
  var EFFECTS = ['kenburns', 'panels', 'floating', 'classic', 'cube', 'scrapbook', 'mobile', 'wall', 'vintage', 'tiles'];
  function attach(options) {
    options = options || {};
    var gallery = options.gallery && (options.gallery.nodeType ? options.gallery : options.gallery[0]);
    var win = options.window || (gallery && gallery.ownerDocument.defaultView), effect = options.effect;
    if (!win || !gallery || !win.jQuery || !win.ShiftingTilesAlbumQueue || EFFECTS.indexOf(effect) < 0) {
      throw new TypeError('Photo effects require a gallery and supported effect');
    }
    var $ = win.jQuery, $gallery = $(gallery), doc = win.document;
    if ($gallery.data('shiftingtiles-playback')) throw new Error('Gallery playback already mounted');
    var descriptor = options.descriptor || (win.OrigamiEffectStyles && win.OrigamiEffectStyles[effect]);
    if (!descriptor || typeof descriptor.create !== 'function') throw new Error('Photo effect strategy unavailable');
    var duration = Number(options.transitionMs) > 0 ? Number(options.transitionMs) : 1600;
    var interval = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : effect === 'kenburns' ? 16000 : 7000;
    var timeoutMs = Number(options.loadTimeoutMs) > 0 ? Number(options.loadTimeoutMs) : 12000;
    var strategy = descriptor.create({window: win, gallery: gallery, duration: duration});
    if (!strategy || !Number.isInteger(strategy.maxVisible) || strategy.maxVisible < 1 || strategy.maxVisible > 16 ||
        typeof strategy.layout !== 'function' || typeof strategy.transition !== 'function' || typeof strategy.settle !== 'function' || typeof strategy.destroy !== 'function') {
      throw new TypeError('Invalid photo effect strategy');
    }
    var namespace = '.photoEffects' + (++serial), queue = win.ShiftingTilesAlbumQueue.create(options.images || []);
    var items = [], pending = null, active = null, generation = 0, sequence = 0, cursor = 0;
    var hold = null, deadline = null, finishTimer = null, destroyed = false, observer = null;
    var motion = win.matchMedia ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var selectableMotion = ['tiles', 'vintage', 'panels', 'classic', 'mobile', 'wall'].indexOf(effect) >= 0;
    var motionMode = selectableMotion && ['auto', 'full', 'none'].indexOf(options.motionMode) >= 0 ? options.motionMode : 'auto';
    var motionState = null, lastSize = null;
    var fadeDuration = Math.min(duration, 400);
    $gallery.addClass('photo-effects photo-effects--' + effect);
    gallery.style.setProperty('--effect-transition-duration', duration + 'ms');
    gallery.style.setProperty('--effect-fade-duration', fadeDuration + 'ms');
    function effectiveMotion() {
      if (motionMode === 'none') return 'none';
      if (motionMode === 'full' || !motion || !motion.matches) return 'full';
      return selectableMotion ? 'fade' : 'none';
    }
    function syncMotion() {
      motionState = effectiveMotion();
      $gallery.toggleClass('effect-motion-full', selectableMotion && motionMode === 'full')
        .toggleClass('effect-motion-none', motionState === 'none')
        .toggleClass('effect-reduced-fade', motionState === 'fade');
    }
    function motionChanged() {
      if (destroyed || motionState === effectiveMotion()) return;
      finish(); syncMotion(); schedule();
    }
    function setMotionMode(value) {
      if (destroyed || !selectableMotion) return;
      var next = ['auto', 'full', 'none'].indexOf(value) >= 0 ? value : 'auto';
      if (next === motionMode) return;
      finish(); motionMode = next; syncMotion(); schedule();
    }
    function stageSize() {
      var bounds = gallery.getBoundingClientRect();
      return {width: bounds.width, height: bounds.height};
    }
    function paused() { return doc.hidden || !!gallery.closest('[hidden], [inert]'); }
    function clearTimers(which) {
      if (which === 'hold' && hold !== null) {win.clearTimeout(hold); hold = null;}
      if (which === 'deadline' && deadline !== null) {win.clearTimeout(deadline); deadline = null;}
      if (which === 'finish' && finishTimer !== null) {win.clearTimeout(finishTimer); finishTimer = null;}
    }
    function schedule() {
      clearTimers('hold');
      if (!destroyed && !paused() && !pending && !active && queue.stats().albumSize) {
        hold = win.setTimeout(function () {hold = null; frame();}, interval);
      }
    }
    function visible() { return items.map(function (item) {return item.url;}); }
    function capacity() { return Math.min(strategy.maxVisible, Math.max(1, queue.stats().albumSize - 1)); }
    function reserve(count) {
      var cycle = queue.stats().cycle, urls = queue.reserve(count, visible());
      if (cycle !== queue.stats().cycle) $gallery.trigger('st-galleryrestart');
      return urls;
    }
    function dispose(transaction) {
      transaction.slots.forEach(function (slot) {
        if (!slot.image) return;
        slot.image.onload = slot.image.onerror = null;
        slot.image.src = ''; slot.image = null;
      });
    }
    function cancel(failedUrl) {
      if (!pending) return;
      var transaction = pending; pending = null; clearTimers('deadline');
      transaction.slots.forEach(function (slot) {
        if (slot.url === failedUrl) queue.fail(slot.url); else queue.release(slot.url);
      });
      dispose(transaction); $gallery.trigger('st-preload-cancelled');
    }
    function createItem(slot) {
      var card = doc.createElement('div'), photo = doc.createElement('div'), marker = {};
      card.className = 'effect-card'; photo.className = 'effect-photo';
      photo.style.backgroundImage = 'url(' + JSON.stringify(slot.url) + ')';
      $(photo).data('st-photo-url', slot.url).data('st-natural-width', slot.width).data('st-natural-height', slot.height)
        .data('st-image-request', marker).data('st-image-loaded-request', marker);
      card.appendChild(photo);
      return {id: ++sequence, url: slot.url, width: slot.width, height: slot.height, card: card, photo: photo};
    }
    function finish() {
      if (!active) return;
      clearTimers('finish');
      active.incoming.card.classList.remove('effect-incoming');
      $(active.outgoing.card).remove(); active = null;
      strategy.settle(items);
      $gallery.removeClass('effect-transitioning');
      $gallery.trigger('st-animate-after'); schedule();
    }
    function activate(transaction) {
      if (destroyed || pending !== transaction || transaction.turn !== generation) return;
      if (paused()) {cancel(); return;}
      var initial = !items.length, outgoing = initial ? null : items[transaction.index];
      var additions = transaction.slots.map(createItem);
      if (initial) items = additions;
      else items[transaction.index] = additions[0];
      if (outgoing) {
        outgoing.card.classList.add('effect-outgoing');
        outgoing.card.setAttribute('inert', ''); outgoing.card.setAttribute('aria-hidden', 'true');
        $gallery.addClass('effect-transitioning');
      }
      additions.forEach(function (item) {gallery.appendChild(item.card);});
      strategy.layout(items);
      lastSize = stageSize();
      transaction.slots.forEach(function (slot) {queue.commit(slot.url);});
      pending = null; clearTimers('deadline'); dispose(transaction);
      $gallery.css('visibility', '');
      additions.forEach(function (item) {$(item.photo).trigger('st-image-ready');});
      if (initial) {$gallery.trigger('st-initial-ready'); strategy.settle(items); schedule(); return;}
      active = {outgoing: outgoing, incoming: additions[0]};
      $gallery.trigger('st-animate-before');
      syncMotion();
      if (motionState === 'none') finish();
      else {
        if (motionState === 'fade') additions[0].card.classList.add('effect-incoming');
        else strategy.transition({outgoing: outgoing, incoming: additions[0], index: transaction.index, items: items, reduced: false});
        $gallery.trigger('st-animate');
        finishTimer = win.setTimeout(finish, (motionState === 'fade' ? fadeDuration : duration) + 100);
      }
    }
    function load(urls, index) {
      clearTimers('hold');
      var transaction = {turn: generation, index: index, slots: urls.map(function (url) {return {url: url, image: null, loaded: false};}), next: 0, loading: 0};
      pending = transaction;
      deadline = win.setTimeout(function () {if (pending === transaction) {cancel(); schedule();}}, timeoutMs);
      function start(slot) {
        var image = slot.image = new win.Image(); transaction.loading++;
        image.decoding = 'async';
        image.onload = function () {
          if (destroyed || pending !== transaction || transaction.turn !== generation) return;
          if (paused()) {cancel(); return;}
          if (!(image.naturalWidth > 0 && image.naturalHeight > 0)) {cancel(slot.url); schedule(); return;}
          image.onload = image.onerror = null; slot.loaded = true;
          slot.width = image.naturalWidth; slot.height = image.naturalHeight; transaction.loading--;
          if (transaction.slots.every(function (candidate) {return candidate.loaded;})) activate(transaction);
          else pump();
        };
        image.onerror = function () {if (pending === transaction && !destroyed) {cancel(slot.url); schedule();}};
        image.src = slot.url;
      }
      function pump() {
        while (pending === transaction && transaction.loading < 2 && transaction.next < transaction.slots.length) start(transaction.slots[transaction.next++]);
      }
      pump();
    }
    function frame() {
      if (destroyed || paused() || pending || active || !queue.stats().albumSize) return false;
      var count = items.length ? 1 : capacity(), urls = reserve(count);
      // A partially broken small album must not starve behind a four-slot fill.
      while (!urls.length && !items.length && count > 1) urls = reserve(--count);
      if (!urls.length) {schedule(); return false;}
      var index = items.length ? cursor++ % items.length : 0;
      load(urls, index); return true;
    }
    function reset(images) {
      ++generation; clearTimers('hold'); cancel(); finish(); clearTimers('hold');
      items.forEach(function (item) {$(item.card).remove();}); items = []; cursor = 0;
      strategy.settle(items);
      queue = win.ShiftingTilesAlbumQueue.create(images); $gallery.css('visibility', 'hidden');
    }
    function update(_event, images) {
      images = Array.isArray(images) ? images : [];
      var members = new Set(images);
      if (active && !members.has(active.outgoing.url)) finish();
      if (items.some(function (item) {return !members.has(item.url);}) || !images.length) reset(images);
      else {
        queue.setImages(images);
        if (pending && pending.slots.some(function (slot) {return !members.has(slot.url);})) cancel();
      }
      if (!items.length) frame(); schedule();
    }
    function visibility() {
      $gallery.toggleClass('effect-paused', paused());
      if (paused()) {clearTimers('hold'); cancel(); finish(); clearTimers('hold');}
      else {if (!items.length) frame(); schedule();}
    }
    function resized() {
      var next = stageSize();
      if (lastSize && next.width === lastSize.width && next.height === lastSize.height) return;
      lastSize = next;
      finish(); strategy.layout(items); $gallery.trigger('st-layout-updated');
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true; ++generation; clearTimers('hold'); cancel(); finish();
      if (observer) observer.disconnect();
      $gallery.off(namespace); $(doc).off(namespace); win.removeEventListener('resize', resized);
      if (motion && motion.removeEventListener) motion.removeEventListener('change', motionChanged);
      else if (motion && motion.removeListener) motion.removeListener(motionChanged);
      strategy.destroy(); items.forEach(function (item) {$(item.card).remove();}); items = [];
      $gallery.removeClass('photo-effects photo-effects--' + effect + ' effect-paused effect-transitioning effect-motion-full effect-motion-none effect-reduced-fade').removeData('shiftingtiles-playback');
      gallery.style.removeProperty('--effect-transition-duration');
      gallery.style.removeProperty('--effect-fade-duration');
    }
    var controller = {frame: frame, destroy: destroy, setMotionMode: setMotionMode, stats: function () {
      var state = queue.stats(); state.visibleURLs = visible(); state.photoCount = items.length;
      state.style = effect; state.loading = !!pending; state.animating = !!active; state.paused = paused();
      state.motionMode = motionMode; state.effectiveMotion = effectiveMotion();
      state.pendingLoads = pending ? pending.loading : 0;
      return state;
    }};
    $gallery.data('shiftingtiles-playback', controller);
    $gallery.on('st-photos-update' + namespace, update); $(doc).on('visibilitychange' + namespace, visibility);
    win.addEventListener('resize', resized);
    if (motion && motion.addEventListener) motion.addEventListener('change', motionChanged);
    else if (motion && motion.addListener) motion.addListener(motionChanged);
    syncMotion();
    if (win.MutationObserver) {
      observer = new win.MutationObserver(visibility);
      for (var ancestor = gallery; ancestor; ancestor = ancestor.parentElement) observer.observe(ancestor, {attributes: true, attributeFilter: ['hidden', 'inert']});
    }
    $gallery.css('visibility', 'hidden'); visibility();
    return controller;
  }
  return {attach: attach};
}));
