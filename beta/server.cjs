'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { isUuid, readAllowlist } = require('./access.cjs');
const { resolveRuntime } = require('./cloud-config.cjs');
const diagnostic = require('./diagnostics.cjs');

const DEFAULT_PORT = 8683;
const SESSION_COOKIE = 'origami_beta_session';
const BROWSER_COOKIE = 'origami_beta_browser';
const MAX_TOKEN_BYTES = 8192;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SESSIONS = 64;
const VALIDATION_CACHE_MS = 15 * 1000;
const VALIDATION_TIMEOUT_MS = 5000;
const PHOTO_NAMES = Object.freeze(['f1.jpeg', 'f2.jpeg', 'f3.jpeg', 'f5.jpeg', 'f6.jpeg', 'f7.jpeg', 'f8.jpeg', 'f10.jpeg']);
const PHOTO_PREFIX = '/photos/onedrive/spotify/';
const MANIFEST_PATH = PHOTO_PREFIX + 'gallery.json';
const ROOT_ASSETS = Object.freeze({
  '/version.js': 'version.js',
  '/jquery-1.8.3.js': 'jquery-1.8.3.js',
  '/album-queue.js': 'album-queue.js',
  '/shiftingtiles.js': 'shiftingtiles.js',
  '/gallery-layout.js': 'gallery-layout.js',
  '/gallery-player.js': 'gallery-player.js',
  '/gallery-source.js': 'gallery-source.js',
  '/shiftingtiles.less': 'shiftingtiles.less',
  '/less-2.5.1.min.js': 'less-2.5.1.min.js'
});
const BETA_ASSETS = Object.freeze({
  '/': 'index.html',
  '/auth/callback': 'index.html',
  '/acercade': 'about/acercade.html',
  '/acercade/acercade.css': 'about/acercade.css',
  '/acercade/imagenes/01-origami-portada.webp': 'about/imagenes/01-origami-portada.webp',
  '/acercade/imagenes/02-origami-arquitectura.webp': 'about/imagenes/02-origami-arquitectura.webp',
  '/acercade/imagenes/03-origami-google-sso.webp': 'about/imagenes/03-origami-google-sso.webp',
  '/acercade/imagenes/04-origami-microsoft-identidades.webp': 'about/imagenes/04-origami-microsoft-identidades.webp',
  '/acercade/imagenes/05-origami-sincronizacion.webp': 'about/imagenes/05-origami-sincronizacion.webp',
  '/acercade/imagenes/06-origami-storage-privado.webp': 'about/imagenes/06-origami-storage-privado.webp',
  '/acercade/imagenes/07-origami-metadatos.webp': 'about/imagenes/07-origami-metadatos.webp',
  '/acercade/imagenes/08-origami-geonames.webp': 'about/imagenes/08-origami-geonames.webp',
  '/acercade/imagenes/09-origami-mosaico-visor.webp': 'about/imagenes/09-origami-mosaico-visor.webp',
  '/acercade/imagenes/10-origami-entrega-diagnostico.webp': 'about/imagenes/10-origami-entrega-diagnostico.webp',
  '/auth-client.js': 'auth-client.js',
  '/auth.css': 'auth.css',
  '/photo-viewer.js': 'photo-viewer.js',
  '/photo-viewer.css': 'photo-viewer.css',
  '/origami-gallery.js': 'origami-gallery.js',
  '/origami-gallery.css': 'origami-gallery.css',
  '/photo-effects.js': 'photo-effects.js',
  '/photo-effects.css': 'photo-effects.css',
  '/effects/kenburns.js': 'effects/kenburns.js',
  '/effects/kenburns.css': 'effects/kenburns.css',
  '/effects/panels.js': 'effects/panels.js',
  '/effects/panels.css': 'effects/panels.css',
  '/effects/floating.js': 'effects/floating.js',
  '/effects/floating.css': 'effects/floating.css',
  '/effects/classic.js': 'effects/classic.js',
  '/effects/classic.css': 'effects/classic.css',
  '/effects/cube.js': 'effects/cube.js',
  '/effects/cube.css': 'effects/cube.css',
  '/effects/scrapbook.js': 'effects/scrapbook.js',
  '/effects/scrapbook.css': 'effects/scrapbook.css',
  '/effects/mobile.js': 'effects/mobile.js',
  '/effects/mobile.css': 'effects/mobile.css',
  '/effects/wall.js': 'effects/wall.js',
  '/effects/wall.css': 'effects/wall.css',
  '/effects/vintage.js': 'effects/vintage.js',
  '/effects/vintage.css': 'effects/vintage.css',
  '/effects/tiles.js': 'effects/tiles.js',
  '/effects/tiles.css': 'effects/tiles.css',
  '/vendor/supabase.js': 'vendor/supabase.js'
});

class RequestError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

function decodeJwtPayload(token) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error('Invalid JWT');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

function validConfig(input) {
  try {
    if (!input || typeof input.supabaseUrl !== 'string' || typeof input.publishableKey !== 'string') return null;
    const url = new URL(input.supabaseUrl);
    if (url.protocol !== 'https:' || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.supabase\.co$/.test(url.hostname) ||
        url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/') return null;
    const key = input.publishableKey;
    if (key.length > MAX_TOKEN_BYTES) return null;
    // Both current public keys and legacy anon keys are supported. Never accept
    // sb_secret_*, service_role JWTs, arbitrary API keys, or whitespace.
    if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) {
      const claims = decodeJwtPayload(key);
      if (claims.role !== 'anon') return null;
    }
    return { supabaseUrl: url.origin, publishableKey: key };
  } catch (_) { return null; }
}

function loadConfig(betaDir) {
  let fd;
  try {
    const file = path.join(betaDir, 'config.local.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    if (fs.fstatSync(fd).size > 64 * 1024) return null;
    return validConfig(JSON.parse(fs.readFileSync(fd, 'utf8')));
  } catch (_) { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

function realVerifier(config) {
  // The parent installs @supabase/supabase-js 2.119.2. Only the exported factory
  // accepts a test verifier; the CLI has no environment/argument auth bypass.
  const { createClient } = require('@supabase/supabase-js');
  const client = createClient(config.supabaseUrl, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS) })
    }
  });
  return (token) => client.auth.getUser(token);
}

function securityHeaders(res, secure = false) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=3600');
  // No CSP is advertised: the original LESS 2.5.1 runtime needs eval/inline
  // styles. A restrictive but incompatible policy would break the beta UI.
}

function json(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  const body = JSON.stringify(value);
  if (status >= 500) diagnostic.responseCode(value.error || 'not_configured');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

// Namespace classification only: authenticate BEFORE validating filenames,
// methods, bodies, enabled libraries, or existence (even malformed filenames).
function photoApiNamespace(raw) {
  if (typeof raw !== 'string') return false;
  let candidate = raw.split('?')[0];
  try { candidate = decodeURIComponent(candidate); } catch (_) {}
  return candidate === '/api/photos' || candidate.startsWith('/api/photos/');
}

function requestPath(raw) {
  if (typeof raw !== 'string' || raw.length > 4096 || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('#')) {
    throw new RequestError(400, 'invalid_path');
  }
  const queryAt = raw.indexOf('?');
  const rawPath = queryAt < 0 ? raw : raw.slice(0, queryAt);
  let decoded;
  try { decoded = decodeURIComponent(rawPath); }
  catch (_) { throw new RequestError(400, 'invalid_path'); }
  if (/[\x00-\x20\x7f\\%]/.test(decoded) || decoded.includes('//') || decoded.split('/').some((part) => part === '.' || part === '..')) {
    throw new RequestError(400, 'invalid_path');
  }
  if (queryAt >= 0) {
    const params = new URLSearchParams(raw.slice(queryAt + 1));
    for (const name of params.keys()) {
      if (/^(?:access_token|refresh_token|id_token|token|jwt|authorization)$/i.test(name)) throw new RequestError(400, 'token_in_url');
    }
  }
  return decoded;
}

function headerCount(req, name) {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i].toLowerCase() === name) count++;
  return count;
}

function checkRequestOrigin(req, expectedOrigin, mutation) {
  if (headerCount(req, 'origin') > 1 || headerCount(req, 'referer') > 1) throw new RequestError(403, 'origin_denied');
  const origin = req.headers.origin;
  if ((mutation && origin !== expectedOrigin) || (origin !== undefined && origin !== expectedOrigin)) throw new RequestError(403, 'origin_denied');
  const referer = req.headers.referer;
  if (referer !== undefined) {
    try {
      const url = new URL(referer);
      if (url.origin !== expectedOrigin || url.username || url.password) throw new Error('Foreign referer');
    } catch (_) { throw new RequestError(403, 'origin_denied'); }
  }
}

function readBody(req) {
  const length = req.headers['content-length'];
  if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    req.resume();
    return Promise.reject(new RequestError(413, 'body_too_large'));
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    function cleanup() {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAbort);
    }
    function onData(chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        cleanup();
        req.resume();
        reject(new RequestError(413, 'body_too_large'));
      } else chunks.push(chunk);
    }
    function onEnd() { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')); }
    function onError() { cleanup(); reject(new RequestError(400, 'invalid_body')); }
    function onAbort() { cleanup(); reject(new RequestError(400, 'invalid_body')); }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAbort);
  });
}

function cookieId(req, name = SESSION_COOKIE) {
  const matches = (req.headers.cookie || '').split(';').map((item) => item.trim()).filter((item) => item.startsWith(name + '='));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function clearCookie(res, secure = false) {
  res.setHeader('Set-Cookie', SESSION_COOKIE + '=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' + (secure ? '; Secure' : ''));
}

function publicUser(user) {
  if (!user || !isUuid(user.id)) throw new Error('Invalid verified user');
  const providers = new Set();
  const candidates = [user.app_metadata?.provider, ...(Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers : []),
    ...(Array.isArray(user.identities) ? user.identities.map((identity) => identity?.provider) : [])];
  for (const provider of candidates) if (provider === 'google' || provider === 'azure') providers.add(provider);
  return { id: user.id.toLowerCase(), email: typeof user.email === 'string' && user.email.length <= 320 ? user.email : null, providers: [...providers].sort() };
}

async function literalFile(baseDir, relative) {
  // Only callers' hard-coded filenames reach this function. Reject symlinks at
  // every component, then open the leaf with O_NOFOLLOW and read the open fd.
  const base = path.resolve(baseDir);
  let target = base;
  if (!fs.lstatSync(base).isDirectory() || fs.lstatSync(base).isSymbolicLink()) throw new Error('Unsafe base');
  for (const part of relative.split('/')) {
    target = path.join(target, part);
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Symlinks are not served');
  }
  const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Not a regular file');
    return await handle.readFile();
  } finally { await handle.close(); }
}

function contentType(relative) {
  if (relative.endsWith('.html')) return 'text/html; charset=utf-8';
  if (relative.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (relative.endsWith('.css')) return 'text/css; charset=utf-8';
  if (relative.endsWith('.webp')) return 'image/webp';
  if (relative.endsWith('.less')) return 'text/plain; charset=utf-8';
  return 'image/jpeg';
}

/**
 * Returns an unlistened native http.Server. verifyToken is a unit-test-only
 * dependency with the same result shape as supabase.auth.getUser(token).
 * port:0 resolves Host/Origin using the temporary listening port in tests.
 * No token, cache, or HTTP administration API is exported.
 */
function createServer(options = {}) {
  const runtime = options.runtime || resolveRuntime();
  const cloud = runtime.mode === 'app-service';
  const diagnostics = diagnostic.createDiagnostics({ enabled: cloud, write: options.diagnosticLog });
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..'));
  const betaDir = path.resolve(options.betaDir || path.join(rootDir, 'beta'));
  const allowlistPath = options.allowlistPath || path.join(betaDir, 'authorized-users.local.json');
  const port = options.port === undefined ? runtime.port : options.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
  if (options.origin !== undefined) {
    if (cloud) throw new Error('Cloud origin must come from validated configuration');
    const url = new URL(options.origin);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.origin !== options.origin ||
        (port !== 0 && Number(url.port) !== port)) throw new Error('Invalid local origin');
  }
  let config = Object.prototype.hasOwnProperty.call(options, 'config') ? validConfig(options.config) :
    cloud ? validConfig(runtime.config) : loadConfig(betaDir);
  let verifier = null;
  if (config) {
    try { verifier = options.verifyToken === undefined ? realVerifier(config) : options.verifyToken; }
    catch (_) { config = null; }
    if (typeof verifier !== 'function') config = null;
  }
  if (cloud && !config) throw new Error('Cloud auth configuration is invalid');
  let libraryIndexSource = options.libraryIndexSource;
  const photoSources = new Map();
  if (cloud && options.photoSource) photoSources.set('spotify', options.photoSource);
  if (cloud && options.photoSources) {
    for (const [libraryId, source] of Object.entries(options.photoSources)) photoSources.set(libraryId, source);
  }
  async function librarySelection(signal) {
    if (!cloud) return { library: 'spotify', libraries: ['spotify'] };
    const { createLibraryIndexSource, validatedLibraryIndex } = require('./blob-source.cjs');
    diagnostic.phase('library_index');
    try {
      if (!libraryIndexSource) libraryIndexSource = createLibraryIndexSource({ accountName: runtime.accountName });
      const ids = validatedLibraryIndex(await libraryIndexSource.index(signal)).libraries;
      // Removed libraries cannot accumulate old caches as configuration evolves.
      for (const id of photoSources.keys()) if (!ids.includes(id)) photoSources.delete(id);
      return { library: ids.includes('spotify') ? 'spotify' : ids[0] || null, libraries: [...ids] };
    } catch (error) { diagnostic.capture(error); throw new RequestError(503, 'libraries_unavailable'); }
  }
  function sourceFor(libraryId) {
    if (!photoSources.has(libraryId)) {
      const injected = options.photoSources && Object.prototype.hasOwnProperty.call(options.photoSources, libraryId) ? options.photoSources[libraryId] :
        libraryId === 'spotify' ? options.photoSource : undefined;
      photoSources.set(libraryId, injected || require('./blob-source.cjs').createBlobSource({ accountName: runtime.accountName, libraryId }));
    }
    return photoSources.get(libraryId);
  }
  let activePhotoRequests = 0;
  const sessions = new Map();
  const browsers = new Map();
  function browserCookie(id) {
    return BROWSER_COOKIE + '=' + id + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600' + (cloud ? '; Secure' : '');
  }
  function initializeBrowser(req, res) {
    let id = cookieId(req, BROWSER_COOKIE);
    if (!id || !browsers.has(id)) {
      while (browsers.size >= MAX_SESSIONS) browsers.delete(browsers.keys().next().value);
      id = crypto.randomBytes(32).toString('base64url');
      browsers.set(id, { epoch: 0 });
    }
    res.setHeader('Set-Cookie', browserCookie(id));
  }
  let server;
  function currentPort() { return port || server.address()?.port; }
  function currentOrigin() { return cloud ? runtime.origin : options.origin || 'http://localhost:' + currentPort(); }
  function clearSessionCookie(res) { clearCookie(res, cloud); }
  function authorized(userId) {
    try { return (cloud ? runtime.authorizedIds() : readAllowlist(allowlistPath).userIds).includes(userId); }
    catch (_) { return false; }
  }
  function purgeExpired() {
    const now = Date.now();
    for (const [id, session] of sessions) if (session.expiresAt <= now) sessions.delete(id);
  }
  async function verify(token) {
    let timer;
    try {
      const start = Date.now();
      const result = await Promise.race([
        Promise.resolve().then(() => verifier(token)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Auth unavailable')), VALIDATION_TIMEOUT_MS); timer.unref(); })
      ]);
      if (!result || result.error || !result.data?.user) throw new Error('Auth rejected');
      const user = publicUser(result.data.user);
      // JWT claims are used only AFTER the upstream getUser has succeeded.
      // They never authorize an identity or substitute for signature validation.
      const claims = decodeJwtPayload(token);
      if (!Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now() ||
          typeof claims.sub !== 'string' || claims.sub.toLowerCase() !== user.id) throw new Error('Invalid verified expiry/subject');
      return { user, expiresAt: claims.exp * 1000, verifiedAt: start };
    } catch (_) { return null; }
    finally { if (timer) clearTimeout(timer); }
  }
  async function sessionFor(req) {
    diagnostic.phase('authentication');
    purgeExpired();
    const id = cookieId(req);
    const session = id && sessions.get(id);
    if (!session) return null;
    if (Date.now() - session.verifiedAt >= VALIDATION_CACHE_MS) {
      // Coalesce requests for the same private session, but never extend a
      // failed/expired validation cache while Supabase is unavailable.
      if (!session.pending) session.pending = verify(session.token);
      const fresh = await session.pending;
      session.pending = null;
      if (!fresh || !sessions.has(id) || fresh.user.id !== session.user.id) {
        sessions.delete(id);
        return null;
      }
      Object.assign(session, fresh);
    }
    if (session.expiresAt <= Date.now() || !sessions.has(id)) { sessions.delete(id); return null; }
    return session;
  }
  async function sessionJson(session) {
    const selection = await librarySelection();
    return { authenticated: true, authorized: authorized(session.user.id), user: session.user, library: selection.library,
      ...(cloud ? { libraries: selection.libraries } : {}) };
  }

  server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => diagnostics.run(req, res, async () => {
    securityHeaders(res, cloud);
    // IncomingMessage may emit error after aborted; a disconnected client must
    // never crash the process after the body reader has cleaned its listeners.
    req.on('error', () => {});
    try {
      const expectedHosts = cloud ? [runtime.hostname] : ['localhost:' + currentPort(), '127.0.0.1:' + currentPort()];
      if (headerCount(req, 'host') !== 1 || !expectedHosts.includes(req.headers.host)) throw new RequestError(403, 'host_denied');
      let metadataSession;
      if (photoApiNamespace(req.url)) {
        metadataSession = await sessionFor(req);
        if (!metadataSession) { clearSessionCookie(res); return json(res, 401, { authenticated: false }); }
        if (!authorized(metadataSession.user.id)) return json(res, 403, { error: 'forbidden' });
      }
      const pathname = requestPath(req.url);
      const mutation = req.method === 'POST' && (pathname === '/api/session' || pathname === '/api/logout');
      // A provider's top-level OAuth redirect may carry a foreign Referer.
      // These public HTML pages grant nothing; APIs/photos remain restricted.
      const publicNavigation = req.method === 'GET' && (pathname === '/' || pathname === '/auth/callback' || pathname === '/acercade');
      if (!publicNavigation) checkRequestOrigin(req, currentOrigin(), mutation);
      if (!['GET', 'POST'].includes(req.method)) {
        res.setHeader('Allow', pathname === '/api/session' ? 'GET, POST' : pathname === '/api/logout' ? 'POST' : 'GET');
        throw new RequestError(405, 'method_not_allowed');
      }
      if ((pathname === '/api/logout' && req.method !== 'POST') || (req.method === 'POST' && !mutation)) {
        res.setHeader('Allow', pathname === '/api/logout' ? 'POST' : 'GET');
        throw new RequestError(405, 'method_not_allowed');
      }
      diagnostic.phase('body');
      const body = await readBody(req);
      if (body) {
        if (!mutation || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new RequestError(415, 'json_body_required');
        try { JSON.parse(body); } catch (_) { throw new RequestError(400, 'invalid_json'); }
      }
      if (pathname === '/api/health') return json(res, 200, { ok: true, mode: cloud ? 'app-service-auth-beta' : 'local-auth-beta' });
      if (pathname === '/api/client-config') {
        initializeBrowser(req, res);
        const selection = config && cloud ? await librarySelection() : null;
        return config ? json(res, 200, { configured: true, ...config, callbackPath: '/auth/callback',
          ...(cloud ? { mode: 'app-service', catalog: 'full', ...selection } : {}) }) : json(res, 503, { configured: false });
      }
      if (pathname === '/api/logout') {
        const id = cookieId(req);
        const browserId = cookieId(req, BROWSER_COOKIE) || sessions.get(id)?.browserId;
        const browser = browsers.get(browserId);
        if (browser) browser.epoch++;
        if (browserId) {
          for (const [key, session] of sessions) if (session.browserId === browserId) sessions.delete(key);
        }
        if (id) sessions.delete(id);
        clearSessionCookie(res);
        return json(res, 200, { authenticated: false });
      }
      if (pathname === '/api/session' && req.method === 'POST') {
        if (!config) return json(res, 503, { authenticated: false, error: 'not_configured' });
        const bearer = req.headers.authorization;
        if (headerCount(req, 'authorization') !== 1 || typeof bearer !== 'string' || !bearer.startsWith('Bearer ')) {
          return json(res, 401, { authenticated: false });
        }
        const token = bearer.slice(7);
        if (Buffer.byteLength(token) > MAX_TOKEN_BYTES || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
          return json(res, 401, { authenticated: false });
        }
        const browserId = cookieId(req, BROWSER_COOKIE);
        const browser = browsers.get(browserId);
        if (!browser) return json(res, 403, { authenticated: false, error: 'browser_session_required' });
        const epoch = browser.epoch;
        const validated = await verify(token);
        if (!validated) return json(res, 401, { authenticated: false });
        // Finish asynchronous catalogue work before issuing either cookie.
        // Logout or browser eviction during that work must still cancel login.
        const result = await sessionJson(validated);
        if (res.destroyed || browsers.get(browserId) !== browser || browser.epoch !== epoch) {
          return json(res, 409, { authenticated: false, error: 'session_cancelled' });
        }
        const maxAge = Math.floor((validated.expiresAt - Date.now()) / 1000);
        if (maxAge <= 0) return json(res, 401, { authenticated: false });
        purgeExpired();
        const oldId = cookieId(req);
        if (oldId) sessions.delete(oldId);
        while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
        const id = crypto.randomBytes(32).toString('base64url');
        const session = { ...validated, token, pending: null, browserId };
        sessions.set(id, session);
        res.setHeader('Set-Cookie', [
          SESSION_COOKIE + '=' + id + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + maxAge + (cloud ? '; Secure' : ''),
          browserCookie(browserId)
        ]);
        return json(res, 200, result);
      }
      if (pathname === '/api/session') {
        const session = await sessionFor(req);
        if (!session) { clearSessionCookie(res); return json(res, 401, { authenticated: false }); }
        return json(res, 200, await sessionJson(session));
      }
      if (pathname === '/api/photos' || pathname.startsWith('/api/photos/')) {
        // There is deliberately no local-disk metadata implementation/fallback.
        if (!cloud) throw new RequestError(404, 'not_found');
        const match = /^\/api\/photos\/([a-z0-9][a-z0-9_-]{0,47})\/([a-f0-9]{64}\.(?:jpg|jpeg|png|webp|gif|avif))\/(metadata|place)$/.exec(pathname);
        if (!match) throw new RequestError(404, 'not_found');
        diagnostic.phase('metadata');
        diagnostic.capacity(activePhotoRequests);
        if (activePhotoRequests >= 12) throw new RequestError(503, 'metadata_capacity');
        activePhotoRequests++;
        diagnostic.capacity(activePhotoRequests);
        const controller = new AbortController();
        const cancelRead = () => { if (req.aborted) diagnostic.abort('client'); controller.abort(); };
        const deadline = Date.now() + 5000;
        const timer = setTimeout(() => { diagnostic.abort('deadline'); controller.abort(); }, 5000);
        timer.unref();
        res.once('close', cancelRead);
        const photoPath = 'photos/onedrive/' + match[1] + '/' + match[2];
        let photoSource;
        async function identity() {
          const current = await sessionFor(req);
          if (!current || current !== metadataSession) { clearSessionCookie(res); throw new RequestError(401, 'session_expired'); }
          if (!authorized(current.user.id)) throw new RequestError(403, 'forbidden');
        }
        function live() {
          // A synchronous first catalogue build can postpone the abort timer.
          if (Date.now() >= deadline) { diagnostic.abort('deadline'); controller.abort(); }
          if (controller.signal.aborted || res.destroyed) throw new RequestError(503, 'metadata_unavailable');
        }
        async function membership() {
          live();
          await identity();
          live();
          const selection = await librarySelection(controller.signal);
          await identity();
          live();
          if (!selection.libraries.includes(match[1])) throw new RequestError(404, 'not_found');
          if (!photoSource) photoSource = sourceFor(match[1]);
          diagnostic.phase('manifest');
          const manifest = await photoSource.manifest(controller.signal);
          await identity();
          live();
          if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.images)) throw new RequestError(503, 'metadata_unavailable');
          if (!manifest.images.includes(photoPath)) throw new RequestError(404, 'not_found');
        }
        let abortWait;
        try {
          const work = (async () => {
            await membership();
            live();
            diagnostic.phase('metadata');
            const record = await photoSource.openMetadata(photoPath, controller.signal);
            live();
            const data = record === null ? null : require('./photo-metadata.cjs').validatePhotoMetadata(record, photoPath);
            let result = { status: data === null ? 'pending' : 'ready', data };
            if (match[3] === 'place' && data !== null) {
              if (data.location === null) result = { status: 'no-location', data: null };
              else {
                // No request coordinates, third-party APIs or metadata writes.
                // The fixed offline catalogue resolves only this authorized photo.
                const resolvePlace = options.resolvePlace || require('./place-resolver.cjs').resolvePlace;
                const cold = !options.resolvePlace && !require('./place-resolver.cjs').catalogueLoaded();
                diagnostic.phase(cold ? 'catalogue' : 'resolution');
                const started = performance.now();
                let place, succeeded = false;
                try { place = resolvePlace(data.location.latitude, data.location.longitude); succeeded = true; }
                finally { diagnostics.catalogue(cold, performance.now() - started, succeeded); }
                result = { status: place === null ? 'unavailable' : 'ready', data: place };
              }
            }
            await membership();
            // The library may have been disabled while the final manifest was
            // awaiting I/O, so check the index again after that operation too.
            const finalSelection = await librarySelection(controller.signal);
            live();
            if (!finalSelection.libraries.includes(match[1])) throw new RequestError(404, 'not_found');
            // identity is LAST, after every asynchronous catalogue/metadata read.
            // Cache hits, pending results, and records with null fields also pass.
            await identity();
            live();
            return result;
          })();
          const aborted = new Promise((_, reject) => {
            abortWait = () => reject(new RequestError(503, 'metadata_unavailable'));
            controller.signal.addEventListener('abort', abortWait, { once: true });
            if (controller.signal.aborted) abortWait();
          });
          const result = await Promise.race([work, aborted]);
          // A final synchronous session/UUID check closes the Promise.race gap.
          if (sessions.get(cookieId(req)) !== metadataSession || metadataSession.expiresAt <= Date.now()) {
            clearSessionCookie(res); throw new RequestError(401, 'session_expired');
          }
          if (!authorized(metadataSession.user.id)) throw new RequestError(403, 'forbidden');
          live();
          return json(res, 200, result);
        } catch (error) {
          // Failure responses reveal no old record and still respect logout,
          // expiry and UUID revocation while an upstream operation was pending.
          diagnostic.capture(error);
          await identity();
          if (error instanceof RequestError) throw error;
          throw new RequestError(503, 'metadata_unavailable');
        } finally {
          clearTimeout(timer);
          res.removeListener('close', cancelRead);
          if (abortWait) controller.signal.removeEventListener('abort', abortWait);
          controller.abort();
          activePhotoRequests--;
        }
      }
      // Authorize the whole photo namespace before looking up a filename. No
      // unauthorized image/manifest bytes or existence information escape.
      if (pathname.startsWith('/photos/')) {
        const session = await sessionFor(req);
        if (!session) { clearSessionCookie(res); return json(res, 401, { authenticated: false }); }
        if (!authorized(session.user.id)) return json(res, 403, { error: 'forbidden' });
        if (cloud) {
          const match = /^\/photos\/onedrive\/([a-z0-9][a-z0-9_-]{0,47})\/(gallery\.json|[a-f0-9]{64}\.(?:jpg|jpeg|png|webp|gif|avif))$/.exec(pathname);
          if (!match) throw new RequestError(404, 'not_found');
          diagnostic.phase('blob');
          diagnostic.capacity(activePhotoRequests);
          if (activePhotoRequests >= 12) throw new RequestError(503, 'photo_capacity');
          activePhotoRequests++;
          diagnostic.capacity(activePhotoRequests);
          const controller = new AbortController();
          const timer = setTimeout(() => { diagnostic.abort('deadline'); controller.abort(); }, 20000);
          timer.unref();
          const cancelRead = () => { if (req.aborted) diagnostic.abort('client'); controller.abort(); };
          res.once('close', cancelRead);
          let opened;
          async function stillAuthorized() {
            const current = await sessionFor(req);
            if (!current) throw new RequestError(401, 'session_expired');
            if (!authorized(current.user.id)) throw new RequestError(403, 'forbidden');
            const currentSelection = await librarySelection(controller.signal);
            if (!currentSelection.libraries.includes(match[1])) throw new RequestError(404, 'not_found');
            if (controller.signal.aborted || res.destroyed) throw new RequestError(503, 'photo_unavailable');
          }
          try {
            const selection = await librarySelection(controller.signal);
            if (!selection.libraries.includes(match[1])) throw new RequestError(404, 'not_found');
            const photoSource = sourceFor(match[1]);
            if (match[2] === 'gallery.json') {
              diagnostic.phase('manifest');
              const manifest = await photoSource.manifest(controller.signal);
              await stillAuthorized();
              return json(res, 200, manifest);
            }
            diagnostic.phase('blob');
            opened = await photoSource.openPhoto(pathname.slice(1), controller.signal);
            await stillAuthorized();
            const gate = new Transform({ transform(chunk, encoding, callback) {
              stillAuthorized().then(() => { diagnostic.phase('streaming'); callback(null, chunk); }, callback);
            } });
            res.writeHead(200, { 'Content-Type': opened.contentType, 'Content-Length': opened.contentLength });
            diagnostic.phase('streaming');
            await pipeline(opened.stream, gate, res, { signal: controller.signal });
            return;
          } catch (error) {
            diagnostic.capture(error);
            if (error instanceof RequestError) throw error;
            const { BlobSourceError } = require('./blob-source.cjs');
            throw new RequestError(error instanceof BlobSourceError && error.status === 404 ? 404 : 503, 'photo_unavailable');
          } finally {
            clearTimeout(timer);
            res.removeListener('close', cancelRead);
            controller.abort();
            if (opened?.stream && !opened.stream.destroyed) opened.stream.destroy();
            activePhotoRequests--;
          }
        }
        if (pathname === MANIFEST_PATH) return json(res, 200, { version: 1, images: PHOTO_NAMES.map((name) => PHOTO_PREFIX.slice(1) + name) });
        const name = PHOTO_NAMES.find((item) => pathname === PHOTO_PREFIX + item);
        if (!name) throw new RequestError(404, 'not_found');
        let bytes;
        try { bytes = await literalFile(rootDir, name); }
        catch (_) { throw new RequestError(404, 'not_found'); }
        // Logout, expiry, cache expiration and UUID revocation during disk I/O
        // also fail closed before image delivery.
        const currentSession = await sessionFor(req);
        if (!currentSession) { clearSessionCookie(res); return json(res, 401, { authenticated: false }); }
        if (!authorized(currentSession.user.id)) return json(res, 403, { error: 'forbidden' });
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': bytes.length });
        return res.end(bytes);
      }
      const inRoot = Object.prototype.hasOwnProperty.call(ROOT_ASSETS, pathname);
      const inBeta = Object.prototype.hasOwnProperty.call(BETA_ASSETS, pathname);
      if (!inRoot && !inBeta) throw new RequestError(404, 'not_found');
      const relative = inRoot ? ROOT_ASSETS[pathname] : BETA_ASSETS[pathname];
      let bytes;
      diagnostic.phase('asset');
      try { bytes = await literalFile(inRoot ? rootDir : betaDir, relative); }
      catch (_) { throw new RequestError(404, 'not_found'); }
      if (pathname === '/acercade' || pathname.startsWith('/acercade/')) {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      }
      res.writeHead(200, { 'Content-Type': contentType(relative), 'Content-Length': bytes.length });
      res.end(bytes);
    } catch (error) {
      diagnostics.failed(error, error instanceof RequestError ? error.code : 'request_failed');
      req.resume();
      json(res, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.code : 'request_failed' });
    }
  }));
  server.once('listening', diagnostics.started);
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 100;
  server.on('close', () => { sessions.clear(); browsers.clear(); });
  return server;
}

module.exports = { createServer };
if (require.main === module) {
  try {
    const runtime = resolveRuntime();
    const server = createServer({ runtime });
    server.on('error', () => {
      process.stderr.write('Could not start the Origami beta server.\n');
      process.exitCode = 1;
    });
    server.listen(runtime.port, runtime.bind, () => {
      process.stdout.write(runtime.mode === 'local' ? 'Origami local-auth-beta: http://localhost:8683 (loopback only).\n' : 'Origami app-service-auth-beta started.\n');
    });
  } catch (_) {
    // Configuration failures must not log environment values or credential errors.
    process.stderr.write('Origami beta startup rejected: check runtime configuration.\n');
    process.exitCode = 1;
  }
}
