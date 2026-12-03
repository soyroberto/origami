'use strict';

const { isUuid } = require('./access.cjs');

function parseAuthorizedIds(value) {
  if (typeof value !== 'string' || value.length > 64 * 1024) throw new Error('Invalid authorized UUID configuration');
  const ids = JSON.parse(value);
  if (!Array.isArray(ids) || ids.length > 64 || !ids.every(isUuid)) throw new Error('Invalid authorized UUID configuration');
  return [...new Set(ids.map(id => id.toLowerCase()))];
}

function resolveRuntime(env = process.env) {
  const mode = env.ORIGAMI_MODE || 'local';
  if (mode === 'local') {
    if (env.WEBSITE_HOSTNAME) throw new Error('App Service requires explicit cloud mode');
    return { mode, port: 8683, bind: '127.0.0.1', secureCookies: false };
  }
  if (mode !== 'app-service') throw new Error('Invalid runtime mode');
  let origin;
  try { origin = new URL(env.ORIGAMI_ORIGIN); } catch (_) { throw new Error('Invalid HTTPS app origin'); }
  const azureHostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){1,2}azurewebsites\.net$/;
  const customDomain = origin.hostname === 'fx.rober.to';
  if (origin.protocol !== 'https:' || origin.origin !== env.ORIGAMI_ORIGIN || origin.username || origin.password || origin.port ||
      (!azureHostname.test(origin.hostname) && !customDomain)) throw new Error('Invalid HTTPS app origin');
  // WEBSITE_HOSTNAME stays Azure's default hostname when a custom domain is bound.
  // Never trust X-Forwarded-Host or accept arbitrary user-configured domains.
  if (env.WEBSITE_HOSTNAME && (!azureHostname.test(env.WEBSITE_HOSTNAME) ||
      (!customDomain && env.WEBSITE_HOSTNAME !== origin.hostname))) throw new Error('App hostname does not match configured origin');
  const rawPort = env.PORT || env.SERVER_PORT;
  if (typeof rawPort !== 'string' || !/^[1-9][0-9]{0,4}$/.test(rawPort) || Number(rawPort) > 65535) throw new Error('Invalid App Service port');
  if (env.ORIGAMI_STORAGE_ACCOUNT !== 'saauxfotos') throw new Error('Cloud beta requires the approved storage account');
  parseAuthorizedIds(env.ORIGAMI_AUTHORIZED_UUIDS);
  return {
    mode, port: Number(rawPort), bind: '0.0.0.0', secureCookies: true, origin: origin.origin, hostname: origin.hostname,
    accountName: env.ORIGAMI_STORAGE_ACCOUNT,
    // ORIGAMI_LIBRARIES is deliberately ignored: no duplicate list or fallback.
    config: { supabaseUrl: env.SUPABASE_URL, publishableKey: env.SUPABASE_PUBLISHABLE_KEY },
    authorizedIds: () => parseAuthorizedIds(env.ORIGAMI_AUTHORIZED_UUIDS)
  };
}

module.exports = { resolveRuntime, parseAuthorizedIds };
