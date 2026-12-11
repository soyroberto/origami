'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const contexts = new AsyncLocalStorage();
const PHASES = new Set(['request', 'authentication', 'body', 'library_index', 'manifest', 'blob', 'metadata', 'catalogue', 'resolution', 'streaming', 'asset']);
const REASONS = new Set(['timeout', 'authorization', 'not_found', 'network', 'cancelled', 'invalid_data', 'unavailable', 'unexpected']);
const CODES = new Set(['metadata_capacity', 'photo_capacity', 'metadata_unavailable', 'photo_unavailable', 'libraries_unavailable', 'request_failed', 'not_configured']);
let releaseId;
function codeReleaseId() {
  if (!releaseId) {
    const hash = crypto.createHash('sha256');
    for (const name of ['server.cjs', 'blob-source.cjs', 'diagnostics.cjs', 'place-resolver.cjs']) hash.update(fs.readFileSync(path.join(__dirname, name)));
    releaseId = hash.digest('hex').slice(0, 20);
  }
  return releaseId;
}
function upstreamReason(error) {
  if (REASONS.has(error?.upstreamReason)) return error.upstreamReason;
  const code = error?.code, name = error?.name, status = error?.statusCode;
  if (status === 401 || status === 403 || ['AuthenticationFailed', 'AuthorizationFailure', 'AuthorizationPermissionMismatch'].includes(code) || ['CredentialUnavailableError', 'AuthenticationRequiredError'].includes(name)) return 'authorization';
  if (status === 404 || ['BlobNotFound', 'ContainerNotFound', 'ResourceNotFound', 'BLOB_NOT_FOUND'].includes(code)) return 'not_found';
  if (['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'REQUEST_SEND_TIMEOUT'].includes(code) || name === 'TimeoutError') return 'timeout';
  if (name === 'AbortError' || code === 'ABORT_ERR') return 'cancelled';
  if (['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'REQUEST_SEND_ERROR'].includes(code)) return 'network';
  if (['PLACE_INVALID_CATALOGUE', 'PLACE_INVALID_COORDINATES', 'METADATA_INVALID'].includes(code) || name === 'SyntaxError') return 'invalid_data';
  if (code === 'BLOB_UNAVAILABLE' || code === 'PLACE_CATALOGUE_UNAVAILABLE') return 'unavailable';
  return 'unexpected';
}
function routeTemplate(raw) {
  const route = typeof raw === 'string' ? raw.split('?')[0] : '';
  if (/^\/api\/photos\//.test(route)) return route.endsWith('/place') ? '/api/photos/:library/:photo/place' : '/api/photos/:library/:photo/metadata';
  if (/^\/photos\//.test(route)) return route.endsWith('/gallery.json') ? '/photos/onedrive/:library/gallery.json' : '/photos/onedrive/:library/:photo';
  if (['/api/health', '/api/client-config', '/api/session', '/api/logout', '/', '/auth/callback'].includes(route)) return route;
  return '/:asset-or-unknown';
}
function phase(value) { const context = contexts.getStore(); if (context && PHASES.has(value)) context.phase = value; }
function capacity(value) { const context = contexts.getStore(); if (context && Number.isInteger(value) && value >= 0) context.activePhotoRequests = Math.min(value, 1000); }
function abort(origin) { const context = contexts.getStore(); if (context && context.abortOrigin === 'none' && ['deadline', 'client'].includes(origin)) context.abortOrigin = origin; }
function responseCode(value) { const context = contexts.getStore(); if (context && CODES.has(value)) context.errorCode = value; }
function capture(error) {
  const context = contexts.getStore();
  if (context && !context.errorPhase) { context.errorPhase = context.phase; context.upstreamReason = upstreamReason(error); }
}
function createDiagnostics({ write = line => process.stdout.write(line + '\n'), enabled = true } = {}) {
  const instanceId = crypto.randomUUID();
  function emit(event, context = {}, extra = {}) {
    if (!enabled) return;
    const value = { event, timeUtc: new Date().toISOString(), releaseId: codeReleaseId(), instanceId };
    if (context.requestId) Object.assign(value, {
      requestId: context.requestId, routeTemplate: context.routeTemplate, method: context.method,
      phase: context.errorPhase || context.phase, elapsedMs: Math.round(performance.now() - context.started),
      activePhotoRequests: context.activePhotoRequests, abortOrigin: context.abortOrigin,
      upstreamReason: context.abortOrigin === 'deadline' ? 'timeout' : context.upstreamReason || 'unavailable'
    });
    Object.assign(value, extra);
    // Only our own small records reach the writer; sink failures never affect HTTP.
    try { write(JSON.stringify(value)); } catch { /* Do not recurse into logging. */ }
  }
  function run(req, res, action) {
    const context = { requestId: crypto.randomUUID(), routeTemplate: routeTemplate(req.url),
      method: ['GET', 'POST', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'].includes(req.method) ? req.method : 'OTHER',
      started: performance.now(), phase: 'request', activePhotoRequests: 0, abortOrigin: 'none', logged: false };
    res.setHeader('X-Origami-Request-Id', context.requestId);
    function complete() {
      if (context.logged) return;
      const completeResponse = res.writableFinished;
      if (completeResponse && res.statusCode < 500) return;
      if (!completeResponse && !res.destroyed) return;
      context.logged = true;
      const status = res.headersSent ? res.statusCode : null;
      emit(status >= 500 && status <= 599 ? 'http_5xx' : status === 200 ? 'stream_aborted' : 'request_aborted', context,
        { status, errorCode: CODES.has(context.errorCode) ? context.errorCode : 'request_failed' });
    }
    res.once('finish', complete);
    req.once('aborted', () => { if (context.abortOrigin === 'none') context.abortOrigin = 'client'; });
    res.once('close', () => { if (!res.writableFinished) { if (context.abortOrigin === 'none') context.abortOrigin = 'connection_closed'; setImmediate(complete); } });
    return contexts.run(context, action);
  }
  function failed(error, code) { capture(error); const context = contexts.getStore(); if (context) context.errorCode = CODES.has(code) ? code : 'request_failed'; }
  function catalogue(cold, elapsedMs, succeeded) {
    if (cold) emit('catalogue_load', contexts.getStore(), { cold: true, loadMs: Math.round(elapsedMs), succeeded: succeeded === true });
  }
  return { run, failed, catalogue, started: () => emit('server_started') };
}
module.exports = { createDiagnostics, phase, capacity, abort, capture, responseCode, upstreamReason, codeReleaseId };
