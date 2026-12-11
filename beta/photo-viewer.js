/* Private, single-photo viewer. Deliberately independent of mosaic playback. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrigamiPhotoViewer = api;
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var serial = 0;
  var TILE = '.single, .dual > div, .origami-photo, .effect-photo';
  var PRIVATE = /^\/?photos\/onedrive\/([a-z0-9][a-z0-9_-]{0,47})\/([a-f0-9]{64}\.(?:jpg|jpeg|png|webp|gif|avif)|f[1-9][0-9]{0,3}\.(?:jpg|jpeg|png|webp|gif|avif))$(?![\s\S])/;
  var HASH = /^[a-f0-9]{64}\./;
  var MAX_BYTES = 16384, TIMEOUT_MS = 8000;
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  function photoPath(value) {
    if (typeof value !== 'string') return null;
    var match = PRIVATE.exec(value);
    return match ? { url: '/photos/onedrive/' + match[1] + '/' + match[2],
      api: '/api/photos/' + match[1] + '/' + match[2], cloud: HASH.test(match[2]) } : null;
  }

  // Format the recorded wall clock directly: no Date, extractedAt or guessed timezone.
  function captureText(capture) {
    if (!capture || typeof capture.value !== 'string') return '';
    var forms = {
      date: /^(\d{4})-(\d{2})-(\d{2})$(?![\s\S])/,
      minute: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$(?![\s\S])/,
      second: /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?$(?![\s\S])/
    };
    if (!Object.prototype.hasOwnProperty.call(forms, capture.precision)) return '';
    var m = forms[capture.precision].exec(capture.value);
    if (!m) return '';
    var year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    var leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    var days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
        Number(m[4] || 0) > 23 || Number(m[5] || 0) > 59 || Number(m[6] || 0) > 59) return '';
    var offset = capture.utcOffsetMinutes;
    if (offset !== null && (!Number.isInteger(offset) || Math.abs(offset) > 1439)) return '';
    if (capture.precision === 'date' && offset !== null) return '';
    var text = 'Capturada el ' + day + ' de ' + MONTHS[month - 1] + ' de ' + m[1];
    if (capture.precision === 'date') return text;
    text += ' · ' + m[4] + ':' + m[5];
    if (capture.precision === 'second') text += ':' + m[6] + (m[7] ? m[7].replace('.', ',') : '');
    if (offset === null) return text + ' (hora local; zona horaria desconocida)';
    var absolute = Math.abs(offset);
    function pad(n) { return String(n).padStart(2, '0'); }
    return text + ' (UTC' + (offset < 0 ? '−' : '+') + pad(Math.floor(absolute / 60)) + ':' + pad(absolute % 60) + ')';
  }

  function coordinates(location) {
    if (!location || typeof location.latitude !== 'number' || typeof location.longitude !== 'number' ||
        !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude) ||
        Math.abs(location.latitude) > 90 || Math.abs(location.longitude) > 180) return '';
    return 'Coordenadas: ' + location.latitude.toFixed(5) + '°, ' + location.longitude.toFixed(5) + '°';
  }

  function attach(options) {
    options = options || {};
    var gallery = options.gallery && (options.gallery.nodeType ? options.gallery : options.gallery[0]);
    var win = options.window || (gallery && gallery.ownerDocument.defaultView);
    if (!win || !gallery || gallery.ownerDocument !== win.document || !win.jQuery) {
      throw new TypeError('Photo viewer requires a window, gallery and existing jQuery');
    }
    var doc = win.document, $ = win.jQuery, $gallery = $(gallery);
    var fetcher = options.fetch || (win.fetch && win.fetch.bind(win));
    var namespace = '.origamiPhotoViewer' + (++serial), titleId = 'origami-photo-title-' + serial;
    var destroyed = false, unauthorized = false, opened = false, generation = 0, origin = null;
    var requests = new Set(), originals = new Map(), background = [];
    var galleryTabindex = gallery.getAttribute('tabindex');
    if (galleryTabindex === null) gallery.setAttribute('tabindex', '-1');

    function node(tag, className, text) {
      var element = doc.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      return element;
    }
    var modal = node('div', 'origami-photo-viewer');
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', titleId);
    var title = node('h2', 'origami-photo-viewer__title', 'Fotografía completa');
    title.id = titleId;
    var closeButton = node('button', 'origami-photo-viewer__close', 'Cerrar');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', 'Cerrar fotografía');
    var stage = node('div', 'origami-photo-viewer__stage');
    var image = node('img', 'origami-photo-viewer__image');
    image.alt = 'Fotografía completa';
    image.decoding = 'async';
    stage.appendChild(image);
    var caption = node('div', 'origami-photo-viewer__caption');
    caption.setAttribute('aria-live', 'polite');
    var capture = node('p', 'origami-photo-viewer__capture');
    var place = node('p', 'origami-photo-viewer__place');
    var attribution = node('p', 'origami-photo-viewer__attribution');
    var status = node('p', 'origami-photo-viewer__status');
    status.setAttribute('role', 'status');
    [capture, place, attribution, status].forEach(function (part) { part.hidden = true; caption.appendChild(part); });
    [title, closeButton, stage, caption].forEach(function (part) { modal.appendChild(part); });
    doc.body.appendChild(modal);

    function text(element, value) {
      element.textContent = value || '';
      element.hidden = !value;
    }
    function clearCaption() { [capture, place, attribution, status].forEach(function (part) { text(part, ''); }); }
    function current(turn) { return opened && !destroyed && !unauthorized && generation === turn; }
    function abortRequests() {
      Array.from(requests).forEach(function (request) { request.cancel(); });
    }
    function restoreBackground() {
      background.forEach(function (entry) {
        if (entry.inert === null) entry.node.removeAttribute('inert');
        else entry.node.setAttribute('inert', entry.inert);
        if (entry.aria === null) entry.node.removeAttribute('aria-hidden');
        else entry.node.setAttribute('aria-hidden', entry.aria);
      });
      background = [];
    }
    function close() {
      var wasOpen = opened, previous = origin;
      opened = false; origin = null; ++generation;
      abortRequests();
      image.removeAttribute('src');
      clearCaption();
      modal.hidden = true;
      restoreBackground();
      if (wasOpen && !destroyed) {
        var target = previous && previous.isConnected && gallery.contains(previous) ? previous : gallery;
        // A still-present outgoing tile can be focused programmatically with -1.
        target.focus({ preventScroll: true });
      }
    }
    function expire(statusCode) {
      unauthorized = true;
      close();
      if (typeof options.onUnauthorized === 'function') options.onUnauthorized(statusCode);
    }

    // Includes fetch and body consumption in one bounded lifetime. Closing also
    // rejects mocks/implementations which ignore AbortSignal, not just real fetch.
    function requestJSON(url, turn) {
      if (!fetcher || !win.AbortController) return Promise.reject(new Error('Private API unavailable'));
      return new Promise(function (resolve, reject) {
        var controller = new win.AbortController(), reader = null, settled = false;
        var request = { cancel: function () { finish(new Error('Request cancelled'), null, true); } };
        var timer = win.setTimeout(function () { finish(new Error('Request timed out'), null, true); }, TIMEOUT_MS);
        requests.add(request);
        function finish(error, result, abort) {
          if (settled) return;
          settled = true;
          win.clearTimeout(timer);
          requests.delete(request);
          if (abort) {
            controller.abort();
            if (reader) Promise.resolve(reader.cancel()).catch(function () {});
          }
          if (error) reject(error); else resolve(result);
        }
        (async function () {
          var response = await fetcher(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store',
            redirect: 'error', headers: { Accept: 'application/json' }, signal: controller.signal });
          if (settled || !current(turn)) return;
          if (response.status === 401 || response.status === 403) { expire(response.status); return; }
          if (!response.ok || response.redirected) throw new Error('Private API unavailable');
          var length = response.headers && response.headers.get('content-length');
          if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Error('Response too large');
          var result;
          if (response.body && typeof response.body.getReader === 'function' && win.TextDecoder) {
            reader = response.body.getReader();
            var decoder = new win.TextDecoder('utf-8', { fatal: true }), total = 0, body = '';
            for (;;) {
              var chunk = await reader.read();
              if (settled || !current(turn)) return;
              if (chunk.done) break;
              total += chunk.value.byteLength;
              if (total > MAX_BYTES) throw new Error('Response too large');
              body += decoder.decode(chunk.value, { stream: true });
            }
            body += decoder.decode();
            result = JSON.parse(body);
          } else if (typeof response.text === 'function') {
            var bodyText = await response.text();
            if (bodyText.length > MAX_BYTES || (win.TextEncoder && new win.TextEncoder().encode(bodyText).byteLength > MAX_BYTES)) {
              throw new Error('Response too large');
            }
            result = JSON.parse(bodyText);
          } else {
            // Test/legacy fetch shims without a body stream still have a size cap.
            result = await response.json();
            var encoded = JSON.stringify(result);
            if (!encoded || encoded.length > MAX_BYTES) throw new Error('Response too large');
          }
          if (settled || !current(turn)) return;
          finish(null, result, false);
        }()).catch(function (error) { finish(error, null, true); });
      });
    }

    async function loadMetadata(photo, turn) {
      try {
        var envelope = await requestJSON(photo.api + '/metadata', turn);
        if (!current(turn)) return;
        if (envelope && envelope.status === 'pending' && envelope.data === null) {
          text(status, 'Datos de la fotografía pendientes.');
          return;
        }
        text(status, '');
        if (!envelope || envelope.status !== 'ready' || !envelope.data ||
            envelope.data.photoPath !== photo.url.slice(1)) return;
        var data = envelope.data;
        text(capture, captureText(data.capture));
        var fallback = coordinates(data.location);
        text(place, fallback);
        if (!data.location) return;
        try {
          var resolved = await requestJSON(photo.api + '/place', turn);
          if (!current(turn)) return;
          var info = resolved && resolved.status === 'ready' && resolved.data;
          if (info && typeof info.label === 'string' && info.label.trim() &&
              info.approximate === true && info.source === 'geonames-offline') {
            var label = info.label.trim().slice(0, 300);
            text(place, /^Cerca de(?:\s|$)/i.test(label) ? label : 'Cerca de ' + label);
            var link = node('a', '', 'GeoNames · CC BY 4.0');
            link.href = 'https://www.geonames.org/';
            link.rel = 'noreferrer noopener';
            link.target = '_blank';
            attribution.textContent = '';
            attribution.appendChild(link);
            attribution.hidden = false;
          }
        } catch (error) { /* Keep recorded coordinates; no invented place or public fallback. */ }
      } catch (error) {
        if (current(turn)) text(status, ''); // Metadata failure never blocks the image.
      }
    }

    function eligible(tile) {
      if (!tile || !gallery.contains(tile) || !tile.matches(TILE) || gallery.closest('[hidden]')) return null;
      if ($(tile).closest('.disappear', gallery).length || gallery.classList.contains('disappear')) return null;
      if (gallery.classList.contains('origami-transitioning') || gallery.classList.contains('effect-transitioning') || tile.closest('.effect-outgoing')) return null;
      var $tile = $(tile), marker = $tile.data('st-image-request');
      if (marker === undefined || marker === null || marker !== $tile.data('st-image-loaded-request')) return null;
      var backgroundImage = tile.style.backgroundImage || win.getComputedStyle(tile).backgroundImage;
      if (!backgroundImage || backgroundImage === 'none') return null;
      return photoPath($tile.data('st-photo-url'));
    }
    var attributes = ['role', 'tabindex', 'aria-label', 'aria-disabled', 'aria-haspopup'];
    function restoreTile(tile, values) {
      attributes.forEach(function (attribute, i) {
        if (values[i] === null) tile.removeAttribute(attribute);
        else tile.setAttribute(attribute, values[i]);
      });
    }
    function refreshTiles() {
      if (destroyed) return;
      originals.forEach(function (values, tile) {
        if (!gallery.contains(tile) || !tile.matches(TILE)) { restoreTile(tile, values); originals.delete(tile); }
      });
      gallery.querySelectorAll(TILE).forEach(function (tile) {
        if (!originals.has(tile)) originals.set(tile, attributes.map(function (attribute) { return tile.getAttribute(attribute); }));
        var ready = !!eligible(tile);
        tile.setAttribute('role', 'button');
        tile.setAttribute('tabindex', ready ? '0' : '-1');
        tile.setAttribute('aria-label', 'Ver fotografía completa');
        tile.setAttribute('aria-disabled', ready ? 'false' : 'true');
        tile.setAttribute('aria-haspopup', 'dialog');
      });
    }
    function activate(tile) {
      if (destroyed || unauthorized) return false;
      var photo = eligible(tile);
      if (!photo) return false;
      abortRequests(); ++generation;
      var turn = generation;
      origin = tile;
      clearCaption();
      if (!opened) {
        Array.from(doc.body.children).forEach(function (sibling) {
          if (sibling === modal) return;
          background.push({ node: sibling, inert: sibling.getAttribute('inert'), aria: sibling.getAttribute('aria-hidden') });
          sibling.setAttribute('inert', '');
          sibling.setAttribute('aria-hidden', 'true');
        });
      }
      opened = true;
      modal.hidden = false;
      image.src = photo.url;
      closeButton.focus({ preventScroll: true });
      if (photo.cloud) loadMetadata(photo, turn);
      return true;
    }
    function clicked(event) {
      if (event.button !== undefined && event.button !== 0) return;
      if (activate(this)) event.preventDefault();
    }
    function keyed(event) {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar' && event.which !== 13 && event.which !== 32) return;
      var repeat = event.repeat || (event.originalEvent && event.originalEvent.repeat);
      if (!repeat && activate(this)) event.preventDefault();
    }
    function modalKey(event) {
      if (!opened) return;
      if (event.key === 'Escape' || event.keyCode === 27) { event.preventDefault(); close(); return; }
      if (event.key !== 'Tab' && event.keyCode !== 9) return;
      var links = Array.from(modal.querySelectorAll('button, a[href]')).filter(function (element) { return !element.closest('[hidden]'); });
      var first = links[0], last = links[links.length - 1];
      if (event.shiftKey && (doc.activeElement === first || !modal.contains(doc.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (doc.activeElement === last || !modal.contains(doc.activeElement))) {
        event.preventDefault(); first.focus();
      }
    }
    function containFocus(event) { if (opened && !modal.contains(event.target)) closeButton.focus({ preventScroll: true }); }
    function backdrop(event) { if (event.target === modal || event.target === stage) close(); }
    function imageFailed() { if (opened) text(status, 'No se pudo mostrar la fotografía.'); }
    closeButton.addEventListener('click', close);
    modal.addEventListener('click', backdrop);
    image.addEventListener('error', imageFailed);
    doc.addEventListener('keydown', modalKey);
    doc.addEventListener('focusin', containFocus);
    $gallery.on('click' + namespace, TILE, clicked).on('keydown' + namespace, TILE, keyed);
    $gallery.on('st-image-ready' + namespace + ' st-initial-ready' + namespace +
      ' st-animate-after' + namespace + ' st-preload-cancelled' + namespace + ' st-layout-updated' + namespace, refreshTiles);
    var observer = new win.MutationObserver(refreshTiles);
    observer.observe(gallery, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    refreshTiles();

    function destroy() {
      if (destroyed) return;
      close(); destroyed = true;
      observer.disconnect();
      $gallery.off(namespace);
      doc.removeEventListener('keydown', modalKey);
      doc.removeEventListener('focusin', containFocus);
      win.removeEventListener('pagehide', destroy);
      originals.forEach(function (values, tile) { restoreTile(tile, values); });
      originals.clear();
      if (galleryTabindex === null) gallery.removeAttribute('tabindex');
      else gallery.setAttribute('tabindex', galleryTabindex);
      modal.remove();
    }
    win.addEventListener('pagehide', destroy);
    return { close: close, destroy: destroy, isOpen: function () { return opened; } };
  }

  return { attach: attach };
}));
