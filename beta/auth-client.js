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

  function createFlow(options) {
    var client = options.client, generation = 0, timer = null, stopped = false;
    var schedule = options.schedule || setTimeout, cancel = options.cancel || clearTimeout;
    function clearTimer() { if (timer !== null) { cancel(timer); timer = null; } }
    function emit(state) { if (!stopped) options.onState(state); }
    async function sync() {
      if (stopped) return;
      clearTimer();
      var turn = ++generation;
      try {
        var response = await client.auth.getSession();
        if (turn !== generation || stopped) return;
        if (response.error) throw response.error;
        var session = response.data && response.data.session;
        if (!session || typeof session.access_token !== 'string' || !session.access_token) {
          emit({phase: 'signed-out'});
          await options.request('/api/logout', {method: 'POST', body: '{}'});
          return;
        }
        var result = await options.request('/api/session', {
          method: 'POST', headers: {Authorization: 'Bearer ' + session.access_token}, body: '{}'
        });
        if (turn !== generation || stopped) return;
        if (result.authenticated !== true || !result.user || typeof result.user.id !== 'string') {
          throw new Error('Invalid server session');
        }
        emit({phase: result.authorized === true ? 'authorized' : 'pending', user: result.user,
          ...(Array.isArray(result.libraries) ? {libraries: result.libraries, library: result.library} : {})});
        timer = schedule(function () { timer = null; sync(); }, 30000);
      } catch (error) {
        if (turn === generation && !stopped) emit({phase: 'error', message: 'No se pudo verificar tu sesión o permiso. Reintenta sin abrir la galería.'});
      }
    }
    async function signIn(provider) {
      if (provider !== 'google' && provider !== 'azure') throw new Error('Unsupported provider');
      clearTimer(); ++generation;
      emit({phase: 'redirecting'});
      try {
        if (options.beforeSignIn) options.beforeSignIn();
        var params = {provider: provider, options: {redirectTo: options.callbackUrl, queryParams: {prompt: 'select_account'}}};
        if (provider === 'azure') params.options.scopes = 'email';
        var response = await client.auth.signInWithOAuth(params);
        if (response.error) throw response.error;
      } catch (error) {
        emit({phase: 'error', message: 'No se pudo iniciar el acceso. Comprueba que el proveedor OAuth y su callback estén configurados en Supabase.'});
      }
    }
    async function signOut() {
      clearTimer(); ++generation;
      emit({phase: 'signing-out'});
      var results = await Promise.allSettled([
        options.request('/api/logout', {method: 'POST', body: '{}'}),
        client.auth.signOut({scope: 'local'}).then(function (result) { if (result.error) throw result.error; })
      ]);
      if (results.some(function (result) { return result.status === 'rejected'; })) {
        emit({phase: 'error', message: 'La galería se ha ocultado, pero no se pudo confirmar el cierre completo. Reintenta cerrar sesión.'});
      } else emit({phase: 'signed-out'});
    }
    return {sync: sync, signIn: signIn, signOut: signOut, stop: function () { stopped = true; ++generation; clearTimer(); }};
  }

  async function boot(win) {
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
    async function request(url, init) {
      init = init || {};
      var headers = Object.assign({'Content-Type': 'application/json'}, init.headers || {});
      var response = await win.fetch(url, Object.assign({}, init, {headers: headers, credentials: 'same-origin', cache: 'no-store'}));
      if (!response.ok) throw new Error('Beta API unavailable: ' + response.status);
      return response.json();
    }
    try {
      var config = await request('/api/client-config');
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
      var flow = createFlow({client: client, request: request, callbackUrl: win.location.origin + '/auth/callback', onState: render,
        beforeSignIn: function () {
          try { win.sessionStorage.setItem(libraryStorageKey, libraryId); } catch (storageError) { /* No credential is stored here. */ }
        }});
      google.addEventListener('click', function () { flow.signIn('google'); });
      microsoft.addEventListener('click', function () { flow.signIn('azure'); });
      retry.addEventListener('click', function () { flow.sync(); });
      logout.addEventListener('click', function () { flow.signOut(); });
      doc.getElementById('gallery-sign-out').addEventListener('click', function () { flow.signOut(); });
      var subscription = client.auth.onAuthStateChange(function (event) {
        if (event === 'SIGNED_OUT') lockGallery();
        if (event !== 'INITIAL_SESSION') win.setTimeout(function () { flow.sync(); }, 0);
      }).data.subscription;
      await flow.sync();
      // PKCE has already consumed its callback. Never leave codes in the visible URL.
      if (win.location.pathname === '/auth/callback') win.history.replaceState(null, '', libraryUrl(libraryId, defaultLibrary));
      win.addEventListener('pagehide', function () { flow.stop(); subscription.unsubscribe(); lockGallery(); }, {once: true});
      win.OrigamiAuthBeta.flow = flow;
    } catch (error) {
      lockGallery();
      status.textContent = 'La prueba aún no está configurada. Comprueba la configuración de la beta y su SDK. No se cargarán fotos.';
    }
  }
  return {createFlow: createFlow, boot: boot, selectedLibrary: selectedLibrary, libraryUrl: libraryUrl,
    galleryStyle: galleryStyle, rememberedStyle: rememberedStyle, galleryMotion: galleryMotion, rememberedMotion: rememberedMotion};
}));
