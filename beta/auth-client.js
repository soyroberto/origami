/* Isolated local beta. No provider secrets or public-photo fallbacks. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.OrigamiAuthBeta = api;
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', function () { api.boot(root); });
    else api.boot(root);
  }
}(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function selectedLibrary(search, libraries, fallback) {
    var values = new URLSearchParams(search || '').getAll('library');
    if (values.length > 1) throw new Error('Ambiguous library');
    var library = values.length ? values[0] : fallback;
    if (typeof library !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$(?![\s\S])/.test(library) || libraries.indexOf(library) < 0) {
      throw new Error('Unavailable library');
    }
    return library;
  }

  function libraryUrl(library, fallback) {
    return library === fallback ? '/' : '/?library=' + encodeURIComponent(library);
  }

  var STYLE_KEY = 'origami-gallery-style';
  var STYLES = ['mosaic', 'origami', 'kenburns', 'panels', 'floating', 'classic', 'cube', 'scrapbook', 'mobile', 'wall', 'vintage', 'tiles'];
  function galleryStyle(value) { return STYLES.indexOf(value) >= 0 ? value : 'mosaic'; }
  function rememberedStyle(win) {
    try { return galleryStyle(win.localStorage.getItem(STYLE_KEY)); }
    catch (_) { return 'mosaic'; }
  }

  var MOTION_KEY = 'origami-gallery-motion';
  function galleryMotion(value) { return ['auto', 'full', 'none'].indexOf(value) >= 0 ? value : 'auto'; }
  function rememberedMotion(win) {
    try { return galleryMotion(win.localStorage.getItem(MOTION_KEY)); }
    catch (_) { return 'auto'; }
  }

  // Bound the whole operation (including JSON decoding). Abort also settles SDK
  // calls that do not themselves accept a signal; their late results are ignored.
  function withDeadline(work, settings) {
    settings = settings || {};
    var schedule = settings.schedule || setTimeout, cancel = settings.cancel || clearTimeout;
    var controller = new AbortController(), signal = settings.signal;
    return new Promise(function (resolve, reject) {
      var settled = false, timer;
      function finish(error, value) {
        if (settled) return;
        settled = true; cancel(timer);
        if (signal) signal.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      }
      function abort() {
        var error = new Error('Session operation cancelled'); error.name = 'AbortError';
        finish(error); controller.abort();
      }
      timer = schedule(function () {
        var error = new Error('Session operation timed out'); error.status = 0; error.code = 'request_timeout';
        finish(error); controller.abort();
      }, settings.timeoutMs || 12000);
      if (signal) {
        signal.addEventListener('abort', abort, {once: true});
        if (signal.aborted) { abort(); return; }
      }
      Promise.resolve().then(function () {
        if (!settled) return work(controller.signal);
      }).then(function (value) { finish(null, value); }, function (error) { finish(error); });
    });
  }

  function httpCode(value) {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : undefined;
  }
  function createRequest(win, settings) {
    return function (url, init) {
      init = init || {};
      return withDeadline(async function (signal) {
        var headers = Object.assign({'Content-Type': 'application/json'}, init.headers || {});
        var response = await win.fetch(url, Object.assign({}, init, {headers: headers, signal: signal,
          credentials: 'same-origin', cache: 'no-store'}));
        var body;
        try { body = await response.json(); }
        catch (error) { if (response.ok) throw error; }
        if (!response.ok) {
          // Never put response messages, headers or credentials in an error.
          var failure = new Error('Beta API unavailable: ' + response.status);
          failure.status = response.status;
          failure.code = httpCode(body && (body.code || body.error));
          throw failure;
        }
        return body;
      }, Object.assign({}, settings, {signal: init.signal}));
    };
  }

  function createFlow(options) {
    var client = options.client, generation = 0, timer = null, stopped = false, suspended = false;
    var blocked = false, redirecting = false, failures = 0, flight = null, logoutFlight = null;
    var logoutController = null;
    var controller = new AbortController();
    var schedule = options.schedule || setTimeout, cancel = options.cancel || clearTimeout;
    function clearTimer() { if (timer !== null) { cancel(timer); timer = null; } }
    function invalidate() { ++generation; clearTimer(); controller.abort(); controller = new AbortController(); }
    function emit(state) { if (!stopped) options.onState(state); }
    function active(turn) { return turn === generation && !stopped && !suspended && !blocked && !redirecting; }
    function operation(work, signal) {
      return withDeadline(work, {signal: signal || controller.signal, timeoutMs: options.timeoutMs,
        schedule: options.deadlineSchedule, cancel: options.deadlineCancel});
    }
    function request(url, init, signal) {
      return operation(function (requestSignal) { return options.request(url, Object.assign({}, init, {signal: requestSignal})); }, signal);
    }
    function later(delay) {
      clearTimer();
      if (!active(generation)) return;
      var turn = generation;
      timer = schedule(function () { timer = null; if (active(turn)) sync(); }, delay);
    }
    function report(error, message) {
      emit({phase: 'error', message: message || 'No se pudo verificar tu sesión o permiso. Se reintentará sin abrir la galería.',
        ...(Number.isInteger(error.status) ? {status: error.status} : {}),
        ...(httpCode(error.code) ? {code: error.code} : {})});
    }
    function recoverable(error) {
      if (error.name === 'SyntaxError') return false;
      return !error.status || error.status >= 500 || error.status === 401 || error.status === 408 ||
        error.status === 429 || (error.status === 403 && error.code === 'browser_session_required');
    }
    async function verify(turn) {
      try {
        var response = await operation(function () { return client.auth.getSession(); });
        if (!active(turn)) return;
        if (response.error) throw response.error;
        var session = response.data && response.data.session;
        if (!session || typeof session.access_token !== 'string' || !session.access_token) {
          failures = 0;
          emit({phase: 'signed-out'});
          // A stale SDK event must never silently recreate a server session.
          try { await request('/api/logout', {method: 'POST', body: '{}'}); }
          catch (_) { /* The SDK session is genuinely absent; keep signed-out. */ }
          return;
        }
        var init = {method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token}, body: '{}'};
        var result;
        try { result = await request('/api/session', init); }
        catch (error) {
          if (!active(turn)) return;
          if (error.status !== 403 || error.code !== 'browser_session_required') throw error;
          // Refresh only the auxiliary browser cookie, then reuse exactly this
          // token once. Do not change the chosen library or start OAuth.
          var config = await request('/api/client-config');
          if (!active(turn)) return;
          if (!config || config.configured !== true) throw new Error('Configuration unavailable');
          result = await request('/api/session', init);
        }
        if (!active(turn)) return;
        if (result.authenticated !== true || !result.user || typeof result.user.id !== 'string') {
          var invalid = new Error('Invalid server session'); invalid.status = 422; throw invalid;
        }
        failures = 0;
        emit({phase: result.authorized === true ? 'authorized' : 'pending', user: result.user,
          ...(Array.isArray(result.libraries) ? {libraries: result.libraries, library: result.library} : {})});
        later(30000);
      } catch (error) {
        if (!active(turn)) return;
        if (error.status === 409 && error.code === 'session_cancelled') {
          blocked = true; invalidate(); emit({phase: 'signed-out', status: error.status, code: error.code}); return;
        }
        var retryable = recoverable(error);
        report(error, retryable ? undefined : 'No se pudo verificar tu sesión o permiso. Reintenta sin abrir la galería.');
        if (retryable) later([2000, 5000, 10000, 30000][Math.min(failures++, 3)]);
      }
    }
    function sync() {
      if (stopped || suspended || blocked || redirecting) return Promise.resolve();
      // Coalesce callers. A cancelled generation must settle before a new one
      // can send /api/session, avoiding overlapping cookie rotations.
      if (flight) return flight.turn === generation ? flight.promise : flight.promise.then(sync);
      clearTimer();
      var turn = ++generation;
      var current = {turn: turn};
      flight = current;
      current.promise = verify(turn).finally(function () { if (flight === current) flight = null; });
      return current.promise;
    }
    async function signIn(provider) {
      if (provider !== 'google' && provider !== 'azure') throw new Error('Unsupported provider');
      if (stopped || suspended) return;
      var intent = generation;
      if (logoutFlight) await logoutFlight;
      if (stopped || suspended || intent !== generation) return;
      invalidate(); blocked = false; redirecting = true; failures = 0;
      var turn = generation;
      emit({phase: 'redirecting'});
      try {
        if (options.beforeSignIn) options.beforeSignIn();
        var params = {provider: provider, options: {redirectTo: options.callbackUrl, queryParams: {prompt: 'select_account'}}};
        if (provider === 'azure') params.options.scopes = 'email';
        var response = await operation(function () { return client.auth.signInWithOAuth(params); });
        if (response.error) throw response.error;
      } catch (error) {
        if (turn !== generation || stopped || blocked) return;
        redirecting = false;
        report(error, 'No se pudo iniciar el acceso. Comprueba que el proveedor OAuth y su callback estén configurados en Supabase.');
      }
    }
    function signOut() {
      if (stopped) return Promise.resolve();
      if (logoutFlight) return logoutFlight;
      blocked = true; redirecting = false; failures = 0; invalidate();
      logoutController = new AbortController();
      emit({phase: 'signing-out'});
      logoutFlight = Promise.allSettled([
        request('/api/logout', {method: 'POST', body: '{}'}, logoutController.signal),
        operation(function () { return client.auth.signOut({scope: 'local'}); }, logoutController.signal).then(function (result) { if (result.error) throw result.error; })
      ]).then(function (results) {
        if (stopped) return;
        var failure = results.find(function (result) { return result.status === 'rejected'; });
        if (failure) report(failure.reason, 'La galería se ha ocultado, pero no se pudo confirmar el cierre completo. Reintenta cerrar sesión.');
        else emit({phase: 'signed-out'});
      }).finally(function () { logoutFlight = null; logoutController = null; });
      return logoutFlight;
    }
    function authChanged(event) {
      if (stopped || suspended || blocked || event === 'INITIAL_SESSION') return;
      if (event === 'SIGNED_OUT') {
        invalidate(); redirecting = false; emit({phase: 'signed-out'});
      } else if (event === 'SIGNED_IN') redirecting = false;
      // Never await, or call another SDK method, from onAuthStateChange.
      if (!redirecting) later(0);
    }
    function suspend() {
      if (stopped || suspended) return;
      suspended = true; invalidate();
      // Keep signed-out/signing-out/logout-failed visible after BFCache restore.
      // In particular do not hide the user's ability to retry a failed logout.
      if (!blocked) emit({phase: 'suspended'});
    }
    function resume() {
      if (stopped) return Promise.resolve();
      var wasSuspended = suspended; suspended = false;
      if (wasSuspended) redirecting = false;
      if (blocked || redirecting) return Promise.resolve();
      if (wasSuspended || !flight) emit({phase: 'verifying'});
      return sync();
    }
    function stop() {
      if (stopped) return;
      stopped = true; invalidate();
      if (logoutController) logoutController.abort();
      if (options.onStop) options.onStop();
    }
    return {sync: sync, signIn: signIn, signOut: signOut, authChanged: authChanged,
      suspend: suspend, resume: resume, stop: stop};
  }

  var boots = new WeakMap();
  function boot(win) {
    if (boots.has(win)) return boots.get(win);
    var promise = bootWindow(win); boots.set(win, promise); return promise;
  }

  async function bootWindow(win) {
    var doc = win.document, status = doc.getElementById('auth-status');
    var panel = doc.getElementById('access-panel'), galleryElement = doc.getElementById('private-gallery');
    var controls = doc.getElementById('gallery-controls'), identity = doc.getElementById('auth-identity');
    var google = doc.getElementById('sign-in-google'), microsoft = doc.getElementById('sign-in-microsoft');
    var retry = doc.getElementById('check-access'), logout = doc.getElementById('sign-out');
    if (!status || !galleryElement) return;
    var librarySelect = doc.getElementById('gallery-library'), libraryIds = ['spotify'];
    var defaultLibrary = 'spotify', libraryId = 'spotify';
    var libraryStorageKey = 'origami-beta-oauth-library';
    var mounted = false;
    var styleSelect = doc.getElementById('gallery-style'), style = rememberedStyle(win);
    var motionSelect = doc.getElementById('gallery-motion'), motionLabel = doc.getElementById('gallery-motion-label');
    var motionMode = rememberedMotion(win);
    var photoViewer = null;
    function updateMotionControl() {
      var applicable = ['origami', 'tiles', 'vintage', 'panels', 'classic', 'mobile', 'wall'].indexOf(style) >= 0;
      if (motionSelect) {motionSelect.value = motionMode; motionSelect.hidden = !applicable; motionSelect.disabled = !mounted || !applicable;}
      if (motionLabel) motionLabel.hidden = !applicable;
    }
    function unmountGallery() {
      if (photoViewer) { photoViewer.destroy(); photoViewer = null; }
      if (!mounted) return;
      var gallery = win.jQuery(galleryElement);
      var source = gallery.data('shiftingtiles-source');
      var player = gallery.data('shiftingtiles-playback');
      var layout = gallery.data('shiftingtiles-layout');
      if (source) source.stop();
      if (player) player.destroy();
      if (layout) layout.destroy();
      gallery.empty().removeData('shiftingtiles-source').removeData('shiftingtiles-layout')
        .removeData('shiftingtiles-playback').removeData('st-modular-units')
        .removeClass('shiftingtiles gallery-modular gallery-balanced leave left origami-gallery origami-transitioning photo-effects effect-transitioning effect-paused');
      galleryElement.style.removeProperty('visibility');
      mounted = false;
    }
    function lockGallery() {
      unmountGallery();
      galleryElement.hidden = true;
      controls.hidden = true;
      panel.hidden = false;
      if (styleSelect) styleSelect.disabled = true;
      if (motionSelect) motionSelect.disabled = true;
    }
    function mountGallery() {
      if (mounted) return;
      var gallery = win.jQuery(galleryElement);
      var config = {libraryId: libraryId, refreshMs: 60000, aspectSelection: true,
        dynamicRows: {enabled: true, probability: 0.25, minTransitionsBetweenChanges: 3, minTileWidth: 160, minTileHeight: 100}};
      if (style === 'origami') {
        if (!win.OrigamiGallery) throw new Error('Origami renderer unavailable');
        config.createPlayback = function (target, images) {
          return win.OrigamiGallery.attach({window: win, gallery: target, images: images, motionMode: motionMode});
        };
      } else if (style !== 'mosaic') {
        if (!win.OrigamiEffects) throw new Error('Photo effect renderer unavailable');
        var effect = style;
        config.createPlayback = function (target, images) {
          return win.OrigamiEffects.attach({window: win, gallery: target, images: images, effect: effect, motionMode: motionMode});
        };
      } else win.ShiftingTilesPlayer.attach(gallery);
      // Set before starting the source so a partial mount is still disposable.
      mounted = true;
      win.ShiftingTilesPhotos.mount(gallery, [], config);
      galleryElement.setAttribute('data-gallery-style', style);
      if (styleSelect) { styleSelect.value = style; styleSelect.disabled = false; }
      updateMotionControl();
      if (win.OrigamiPhotoViewer && typeof win.OrigamiPhotoViewer.attach === 'function') {
        photoViewer = win.OrigamiPhotoViewer.attach({window: win, gallery: galleryElement,
          onUnauthorized: function () { lockGallery(); flow.sync(); }});
      }
    }
    function updateLibraries(ids, fallback) {
      if (!Array.isArray(ids) || ids.length > 20 || new Set(ids).size !== ids.length) throw new Error('Invalid libraries');
      for (var n = 0; n < ids.length; n++) selectedLibrary('', ids, ids[n]);
      if (ids.length ? ids.indexOf(fallback) < 0 : fallback !== null) throw new Error('Invalid default library');
      libraryIds = ids.slice(); defaultLibrary = fallback;
      if (!librarySelect) return;
      var labels = {spotify: 'Spotify', instagram: 'Instagram', bing: 'Bing', mx2026: 'MX2026'};
      librarySelect.textContent = '';
      for (var i = 0; i < libraryIds.length; i++) {
        var option = doc.createElement('option');
        option.value = libraryIds[i]; option.textContent = labels[libraryIds[i]] || libraryIds[i];
        librarySelect.appendChild(option);
      }
      if (libraryIds.indexOf(libraryId) >= 0) librarySelect.value = libraryId;
      else librarySelect.selectedIndex = -1;
      librarySelect.disabled = !libraryIds.length;
      librarySelect.hidden = libraryIds.length < 2 && libraryIds.indexOf(libraryId) >= 0;
    }
    function render(state) {
      var authenticated = state.phase === 'authorized' || state.phase === 'pending';
      google.hidden = microsoft.hidden = authenticated;
      google.disabled = microsoft.disabled = state.phase === 'redirecting' || state.phase === 'signing-out';
      retry.hidden = !(authenticated || state.phase === 'error');
      logout.hidden = !(authenticated || state.phase === 'error');
      identity.hidden = !state.user;
      identity.textContent = state.user ? 'Cuenta: ' + state.user.email + ' · UUID: ' + state.user.id : '';
      if (state.phase !== 'authorized') lockGallery();
      if (state.phase === 'signed-out') status.textContent = 'Elige Google o Microsoft para identificarte.';
      else if (state.phase === 'redirecting') status.textContent = 'Abriendo el proveedor de identidad…';
      else if (state.phase === 'signing-out') status.textContent = 'Cerrando sesión…';
      else if (state.phase === 'suspended') status.textContent = 'Sesión en pausa. Se comprobará el permiso al volver.';
      else if (state.phase === 'verifying') status.textContent = 'Comprobando tu sesión y permiso…';
      else if (state.phase === 'pending') status.textContent = 'Tu identidad está verificada, pero aún no tiene permiso. El propietario debe autorizar este UUID y después puedes comprobar el acceso.';
      else if (state.phase === 'error') status.textContent = state.message;
      else if (state.phase === 'authorized') {
        if (state.libraries) updateLibraries(state.libraries, state.library);
        if (libraryIds.indexOf(libraryId) < 0) {
          lockGallery(); controls.hidden = false;
          status.textContent = libraryIds.length ? 'Esta biblioteca ya no está habilitada. Elige otra biblioteca en el selector.' : 'No hay bibliotecas habilitadas. El propietario debe configurar ONEDRIVE_LIBRARIES.';
          return;
        }
        // getSession has consumed PKCE before this state. The shared gallery
        // resolves its manifest relatively, so leave /auth/callback first.
        if (win.location.pathname === '/auth/callback') win.history.replaceState(null, '', libraryUrl(libraryId, defaultLibrary));
        panel.hidden = true;
        galleryElement.hidden = false;
        controls.hidden = false;
        mountGallery();
      }
    }
    var clock = {schedule: win.setTimeout.bind(win), cancel: win.clearTimeout.bind(win)};
    var request = createRequest(win, clock), flow = null, subscription = null, disposed = false, pageAway = false;
    var bootController = new AbortController();
    var startupTimer = null, startupFailures = 0, initializing = false;
    function clearStartupTimer() { if (startupTimer !== null) { win.clearTimeout(startupTimer); startupTimer = null; } }
    function dispose() {
      if (disposed) return;
      disposed = true; clearStartupTimer(); bootController.abort();
      win.removeEventListener('pagehide', onPageHide);
      win.removeEventListener('pageshow', onPageShow);
      win.removeEventListener('online', onOnline);
      doc.removeEventListener('visibilitychange', onVisibility);
      if (subscription) subscription.unsubscribe();
      lockGallery();
    }
    function onPageHide(event) {
      pageAway = true; clearStartupTimer();
      if (event.persisted) { if (flow) flow.suspend(); lockGallery(); }
      else if (flow) flow.stop();
      else dispose();
    }
    function resumePage() {
      if (disposed || pageAway || doc.visibilityState === 'hidden') return;
      if (flow) flow.resume();
      else { clearStartupTimer(); initialize(); }
    }
    function onPageShow() {
      pageAway = false;
      resumePage();
    }
    function onVisibility() {
      if (doc.visibilityState === 'hidden') { clearStartupTimer(); if (flow) flow.suspend(); lockGallery(); }
      else resumePage();
    }
    function onOnline() { resumePage(); }
    win.addEventListener('pagehide', onPageHide);
    win.addEventListener('pageshow', onPageShow);
    win.addEventListener('online', onOnline);
    doc.addEventListener('visibilitychange', onVisibility);
    async function initialize() {
      if (initializing || disposed || pageAway || doc.visibilityState === 'hidden') return;
      initializing = true;
      var configReceived = false;
      try {
        var config = await request('/api/client-config', {signal: bootController.signal});
        configReceived = true;
        if (disposed) return;
        if (!config.configured || !win.supabase || typeof win.supabase.createClient !== 'function') throw new Error('Configuration unavailable');
        if (config.mode === 'app-service') {
          updateLibraries(config.libraries, config.library);
          var note = doc.getElementById('access-note');
          if (note) note.textContent = 'Catálogo privado de las bibliotecas autorizadas. Pulsa una foto para verla completa con su fecha y ubicación disponibles.';
        }
        var callbackLibrary = defaultLibrary;
        if (win.location.pathname === '/auth/callback') {
          try {
            var remembered = win.sessionStorage.getItem(libraryStorageKey);
            if (remembered !== null) callbackLibrary = remembered;
            win.sessionStorage.removeItem(libraryStorageKey);
          } catch (storageError) { /* The explicit URL/default remains usable without browser storage. */ }
        }
        libraryId = libraryIds.length || new URLSearchParams(win.location.search).has('library') ? selectedLibrary(win.location.search, libraryIds, callbackLibrary) : null;
        if (librarySelect) {
          updateLibraries(libraryIds, defaultLibrary);
          librarySelect.addEventListener('change', function () {
            var next = selectedLibrary('?library=' + encodeURIComponent(librarySelect.value), libraryIds, defaultLibrary);
            win.location.assign(libraryUrl(next, defaultLibrary));
          });
        }
        // Do not let Shifting Tiles' legacy Space shortcut intercept selectors.
        controls.addEventListener('keydown', function (event) { event.stopPropagation(); });
        updateMotionControl();
        if (motionSelect) motionSelect.addEventListener('change', function () {
          motionMode = galleryMotion(motionSelect.value);
          try { win.localStorage.setItem(MOTION_KEY, motionMode); } catch (_) { /* Per-session choice still works. */ }
          if (!mounted) return;
          var player = win.jQuery(galleryElement).data('shiftingtiles-playback');
          if (player && player.setMotionMode) player.setMotionMode(motionMode);
        });
        if (styleSelect) {
          styleSelect.value = style;
          styleSelect.addEventListener('change', function () {
            var nextStyle = galleryStyle(styleSelect.value);
            if (nextStyle === style) return;
            style = nextStyle;
            try { win.localStorage.setItem(STYLE_KEY, style); } catch (_) { /* Selection still works without storage. */ }
            if (!mounted) return;
            unmountGallery();
            try { mountGallery(); }
            catch (_) { lockGallery(); status.textContent = 'No se pudo iniciar este estilo. Reintenta comprobar el acceso.'; }
          });
        }
        var client = win.supabase.createClient(config.supabaseUrl, config.publishableKey, {
          auth: {flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true}
        });
        flow = createFlow({client: client, request: request, callbackUrl: win.location.origin + '/auth/callback', onState: render, onStop: dispose,
          schedule: clock.schedule, cancel: clock.cancel, deadlineSchedule: clock.schedule, deadlineCancel: clock.cancel,
          beforeSignIn: function () {
            try { win.sessionStorage.setItem(libraryStorageKey, libraryId); } catch (storageError) { /* No credential is stored here. */ }
          }});
        google.addEventListener('click', function () { flow.signIn('google'); });
        microsoft.addEventListener('click', function () { flow.signIn('azure'); });
        retry.addEventListener('click', function () { flow.sync(); });
        logout.addEventListener('click', function () { flow.signOut(); });
        doc.getElementById('gallery-sign-out').addEventListener('click', function () { flow.signOut(); });
        subscription = client.auth.onAuthStateChange(function (event) {
          flow.authChanged(event);
        }).data.subscription;
        win.OrigamiAuthBeta = win.OrigamiAuthBeta || {};
        win.OrigamiAuthBeta.flow = flow;
        if (pageAway || doc.visibilityState === 'hidden') flow.suspend();
        await flow.sync();
        // PKCE has already consumed its callback. Never leave codes in the visible URL.
        if (win.location.pathname === '/auth/callback') win.history.replaceState(null, '', libraryUrl(libraryId, defaultLibrary));
      } catch (error) {
        if (disposed) return;
        if (!configReceived && error.name !== 'SyntaxError' && error.name !== 'AbortError' &&
            (!error.status || error.status >= 500 || error.status === 408 || error.status === 429)) {
          lockGallery();
          status.textContent = 'No se pudo comprobar la configuración. Se reintentará sin abrir la galería. No se cargarán fotos.';
          if (!pageAway && doc.visibilityState !== 'hidden') startupTimer = win.setTimeout(function () {
            startupTimer = null; initialize();
          }, [2000, 5000, 10000, 30000][Math.min(startupFailures++, 3)]);
          return;
        }
        if (flow) flow.stop(); else dispose();
        lockGallery();
        status.textContent = 'La prueba aún no está configurada. Comprueba la configuración de la beta y su SDK. No se cargarán fotos.';
      } finally {
        initializing = false;
      }
    }
    await initialize();
  }
  return {createFlow: createFlow, createRequest: createRequest, boot: boot, selectedLibrary: selectedLibrary, libraryUrl: libraryUrl,
    galleryStyle: galleryStyle, rememberedStyle: rememberedStyle, galleryMotion: galleryMotion, rememberedMotion: rememberedMotion};
}));
