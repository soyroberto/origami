'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { JSDOM } = require('jsdom');
const { renderAbout, build } = require('../scripts/build-about.cjs');
const { createServer } = require('../beta/server.cjs');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'beta/about/acercade.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'beta/about/acercade.md'), 'utf8');
const names = [
  '01-origami-portada', '02-origami-arquitectura', '03-origami-google-sso',
  '04-origami-microsoft-identidades', '05-origami-sincronizacion',
  '06-origami-storage-privado', '07-origami-metadatos', '08-origami-geonames',
  '09-origami-mosaico-visor', '10-origami-entrega-diagnostico'
];
function document(t) { const dom = new JSDOM(html); t.after(() => dom.window.close()); return dom.window.document; }
test('about HTML is deterministically rendered from the complete versioned Markdown', () => {
  assert.equal(build({ check: true }), html);
  assert.equal(renderAbout(source), html);
  assert.ok(Buffer.byteLength(source) > 60000);
  for (const label of ['Google', 'Supabase', 'Entra ID', 'Microsoft Graph', 'MSAL', 'OneDrive', 'GeoNames', 'HEIC', 'ONEDRIVE_LIBRARIES', 'Managed Identity', 'GitHub', 'Azure Monitor']) assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /\[\[|a464d085|\/Users\/|\/home\/roberto|sb_publishable_[a-zA-Z0-9]|sb_secret_|eyJ[a-zA-Z0-9]{20}/);
});
test('all ten figures retain intrinsic dimensions, accessible text and full-size links', t => {
  const doc = document(t), figures = [...doc.querySelectorAll('figure')];
  assert.equal(figures.length, 10);
  assert.equal(doc.querySelectorAll('img').length, 10);
  figures.forEach((figure, idx) => {
    const img = figure.querySelector('img');
    assert.equal(img.getAttribute('src'), '/acercade/imagenes/' + names[idx] + '.webp');
    assert.ok(img.alt.length > 40);
    assert.equal(img.getAttribute('width'), idx === 0 ? '2560' : '1632');
    assert.equal(img.getAttribute('height'), idx === 0 ? '1440' : '2176');
    assert.equal(img.getAttribute('loading'), idx === 0 ? 'eager' : 'lazy');
    assert.equal(figure.querySelector('a').getAttribute('href'), img.getAttribute('src'));
    assert.match(figure.querySelector('figcaption').textContent, new RegExp('Figura ' + (idx + 1) + '\\.'));
    const bytes = fs.readFileSync(path.join(root, 'beta/about/imagenes', names[idx] + '.webp'));
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF'); assert.equal(bytes.subarray(8, 12).toString(), 'WEBP');
  });
});
test('article has no auth/gallery scripts, remote resource dependencies, forms or trackers', t => {
  const doc = document(t);
  assert.equal(doc.querySelectorAll('script, iframe, object, embed, video, audio, form').length, 0);
  assert.deepEqual([...doc.querySelectorAll('link')].map(e => e.getAttribute('href')), ['/acercade/acercade.css']);
  assert.equal(doc.querySelector('meta[name="robots"]').content, 'noindex, nofollow, noarchive');
  for (const file of ['beta/index.html', 'beta/auth-client.js', 'index.html']) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /acercade/i, file);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'beta/about/acercade.css'), 'utf8'), /@import|url\(/i);
});
test('accessible article structure, keyboard table scrolling and valid internal navigation', t => {
  const doc = document(t);
  assert.equal(doc.documentElement.lang, 'es');
  assert.equal(doc.querySelectorAll('main').length, 1); assert.equal(doc.querySelectorAll('h1').length, 1);
  const ids = [...doc.querySelectorAll('[id]')].map(e => e.id); assert.equal(new Set(ids).size, ids.length);
  for (const a of doc.querySelectorAll('a[href^="#"]')) assert.ok(doc.getElementById(a.getAttribute('href').slice(1)), a.outerHTML);
  assert.equal(doc.querySelectorAll('nav li').length, doc.querySelectorAll('h2').length);
  for (const table of doc.querySelectorAll('table')) { assert.equal(table.parentElement.getAttribute('tabindex'), '0'); assert.equal(table.parentElement.getAttribute('role'), 'region'); }
  assert.match(doc.querySelector('article').textContent, /Mosaico sigue siendo la opción predeterminada/);
  assert.match(doc.querySelector('article').textContent, /Login Microsoft del visitante: preparado, no activado/);
  assert.match(doc.querySelector('article').textContent, /Cualquier persona que conozca la URL/);
});
test('renderer fails closed on missing, duplicated or unknown figures and escapes raw HTML', () => {
  assert.throws(() => renderAbout(source.replace('[[01-origami-portada.png]]', '')), /all ten/);
  assert.throws(() => renderAbout(source.replace('[[01-origami-portada.png]]', '[[unknown.png]]')), /Unexpected/);
  assert.throws(() => renderAbout(source.replace('[[02-origami-arquitectura.png]]', '[[01-origami-portada.png]]')), /repeated/);
  assert.ok(renderAbout(source + '\n<script>alert(1)</script>\n').includes('&lt;script&gt;'));
});
async function serverFixture(t, override = {}) {
  let authCalls = 0;
  const server = createServer({ rootDir: root, port: 0, config: null, verifyToken: () => { authCalls++; throw new Error('Must not call Auth'); }, ...override });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const port = server.address().port;
  const request = (url, options = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method: options.method || 'GET', headers: { Host: 'localhost:' + port, Connection: 'close', ...options.headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) })); res.on('error', reject);
    }); req.on('error', reject); req.end();
  });
  return { request, port, calls: () => authCalls };
}
test('direct anonymous route and its twelve literal assets work without accessing auth, photos or catalog', async t => {
  const f = await serverFixture(t);
  const page = await f.request('/acercade', { headers: { Referer: 'https://outside.example/known-url' } });
  assert.equal(page.status, 200); assert.equal(page.bytes.toString(), html);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['x-robots-tag'], 'noindex, nofollow, noarchive');
  assert.match(page.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(page.headers['cache-control'], 'no-store'); assert.equal(page.headers['set-cookie'], undefined);
  const css = await f.request('/acercade/acercade.css'); assert.equal(css.status, 200); assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
  for (const name of names) {
    const response = await f.request('/acercade/imagenes/' + name + '.webp');
    assert.equal(response.status, 200); assert.equal(response.headers['content-type'], 'image/webp');
    assert.equal(response.headers['x-robots-tag'], page.headers['x-robots-tag']);
    assert.deepEqual(response.bytes, fs.readFileSync(path.join(root, 'beta/about/imagenes', name + '.webp')));
  }
  assert.equal(f.calls(), 0);
  assert.equal((await f.request('/api/session')).status, 401);
  assert.equal((await f.request('/photos/onedrive/spotify/gallery.json')).status, 401);
  assert.equal((await f.request('/api/photos/spotify/invalid/metadata')).status, 401);
});
test('about routing does not introduce generic static serving, aliases, POST/HEAD or host/origin bypass', async t => {
  const f = await serverFixture(t);
  for (const target of ['/acercade/', '/acercade.html', '/acercade/acercade.md', '/acercade/imagenes', '/acercade/imagenes/private.webp', '/beta/about/acercade.html', '/scripts/build-about.cjs', '/beta/config.local.json', '/beta/data/geonames-cities500.json.gz']) assert.equal((await f.request(target)).status, 404, target);
  for (const method of ['HEAD', 'POST', 'PUT']) assert.equal((await f.request('/acercade', { method })).status, 405);
  assert.equal((await f.request('/acercade', { headers: { Host: 'attacker.example' } })).status, 403);
  assert.equal((await f.request('/acercade/acercade.css', { headers: { Origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await f.request('/api/session', { headers: { Referer: 'https://attacker.example/' } })).status, 403);
});
test('about image serving rejects symbolic links in the image leaf and its directory', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'origami-about-links-')); t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const betaDir = path.join(temp, 'beta'); fs.mkdirSync(path.join(betaDir, 'about/imagenes'), { recursive: true });
  const fixture = await serverFixture(t, { betaDir });
  const name = names[0] + '.webp';
  fs.symlinkSync(path.join(root, 'beta/about/imagenes', name), path.join(betaDir, 'about/imagenes', name));
  assert.equal((await fixture.request('/acercade/imagenes/' + name)).status, 404);
  fs.unlinkSync(path.join(betaDir, 'about/imagenes', name)); fs.rmdirSync(path.join(betaDir, 'about/imagenes'));
  fs.symlinkSync(path.join(root, 'beta/about/imagenes'), path.join(betaDir, 'about/imagenes'));
  assert.equal((await fixture.request('/acercade/imagenes/' + name)).status, 404);
});
