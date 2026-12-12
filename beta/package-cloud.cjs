'use strict';

const fs = require('node:fs');
const path = require('node:path');

// This is deliberately not a directory walk, build, installer or Azure client.
// Keep every shipped filename literal: local photos, config, allowlists and
// caches must never become deployment inputs merely by appearing in the repo.
const RUNTIME_FILES = Object.freeze([
  'version.js',
  'jquery-1.8.3.js',
  'album-queue.js',
  'shiftingtiles.js',
  'gallery-layout.js',
  'gallery-player.js',
  'gallery-source.js',
  'shiftingtiles.less',
  'less-2.5.1.min.js',
  'beta/server.cjs',
  'beta/diagnostics.cjs',
  'beta/access.cjs',
  'beta/cloud-config.cjs',
  'beta/blob-source.cjs',
  'beta/photo-metadata.cjs',
  'beta/place-resolver.cjs',
  'beta/data/geonames-cities500.json.gz',
  'beta/data/GEONAMES-LICENSE.txt',
  'beta/index.html',
  'beta/about/acercade.html',
  'beta/about/acercade.css',
  'beta/about/imagenes/01-origami-portada.webp',
  'beta/about/imagenes/02-origami-arquitectura.webp',
  'beta/about/imagenes/03-origami-google-sso.webp',
  'beta/about/imagenes/04-origami-microsoft-identidades.webp',
  'beta/about/imagenes/05-origami-sincronizacion.webp',
  'beta/about/imagenes/06-origami-storage-privado.webp',
  'beta/about/imagenes/07-origami-metadatos.webp',
  'beta/about/imagenes/08-origami-geonames.webp',
  'beta/about/imagenes/09-origami-mosaico-visor.webp',
  'beta/about/imagenes/10-origami-entrega-diagnostico.webp',
  'beta/auth-client.js',
  'beta/auth.css',
  'beta/photo-viewer.js',
  'beta/photo-viewer.css',
  'beta/origami-gallery.js',
  'beta/origami-gallery.css',
  'beta/photo-effects.js',
  'beta/photo-effects.css',
  'beta/effects/kenburns.js',
  'beta/effects/kenburns.css',
  'beta/effects/panels.js',
  'beta/effects/panels.css',
  'beta/effects/floating.js',
  'beta/effects/floating.css',
  'beta/effects/classic.js',
  'beta/effects/classic.css',
  'beta/effects/cube.js',
  'beta/effects/cube.css',
  'beta/effects/scrapbook.js',
  'beta/effects/scrapbook.css',
  'beta/effects/mobile.js',
  'beta/effects/mobile.css',
  'beta/effects/wall.js',
  'beta/effects/wall.css',
  'beta/effects/vintage.js',
  'beta/effects/vintage.css',
  'beta/effects/tiles.js',
  'beta/effects/tiles.css',
  'beta/vendor/supabase.js'
]);
const RUNTIME_DEPENDENCIES = Object.freeze({
  '@supabase/supabase-js': '2.119.2',
  '@azure/storage-blob': '12.34.0',
  '@azure/identity': '4.14.1'
});
const DEPLOY_NAME = 'origami-auth-beta';

function fail(message) { throw new Error('Cloud package: ' + message); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function sameFile(a, b) { return a.dev === b.dev && a.ino === b.ino; }

function absolutePath(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail(label + ' must be a non-empty path');
  return path.resolve(value);
}

function directoryChain(absolute) {
  const base = path.parse(absolute).root;
  const targets = [base];
  let current = base;
  for (const component of absolute.slice(base.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    targets.push(current);
  }
  return targets.map((target) => {
    const stat = fs.lstatSync(target, { bigint: true });
    if (stat.isSymbolicLink()) fail('symlink directory rejected: ' + target);
    if (!stat.isDirectory()) fail('not a directory: ' + target);
    return { target, stat };
  });
}

function verifyChain(chain) {
  for (const { target, stat } of chain) {
    const now = fs.lstatSync(target, { bigint: true });
    if (now.isSymbolicLink() || !now.isDirectory() || !sameFile(stat, now)) {
      fail('directory changed or symlink rejected: ' + target);
    }
  }
}

function regularStat(target) {
  const stat = fs.lstatSync(target, { bigint: true });
  if (stat.isSymbolicLink()) fail('symlink file rejected: ' + target);
  if (!stat.isFile()) fail('not a regular file: ' + target);
  return stat;
}

function safeRead(root, relative) {
  const target = path.join(root, relative);
  const chain = directoryChain(path.dirname(target));
  const before = regularStat(target);
  // NOFOLLOW is mandatory, not an optional security fallback. NONBLOCK avoids
  // blocking if a regular leaf is replaced with a FIFO before open.
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || !sameFile(before, opened)) fail('file changed while opening: ' + relative);
    verifyChain(chain);
    const bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd, { bigint: true });
    const leaf = regularStat(target);
    verifyChain(chain);
    if (!sameFile(opened, leaf) || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs ||
        after.ctimeNs !== opened.ctimeNs || BigInt(bytes.length) !== after.size) {
      fail('file changed while reading: ' + relative);
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

function readJson(root, relative) {
  const bytes = safeRead(root, relative);
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch (_) { fail('invalid JSON in ' + relative); }
  if (!isObject(value)) fail(relative + ' must contain a JSON object');
  return value;
}

function checkDependencies(actual, label) {
  if (!isObject(actual) || Object.keys(actual).length !== Object.keys(RUNTIME_DEPENDENCIES).length ||
      Object.entries(RUNTIME_DEPENDENCIES).some(([name, version]) =>
        !Object.prototype.hasOwnProperty.call(actual, name) || actual[name] !== version)) {
    fail(label + ' must have exactly the three pinned runtime dependencies');
  }
}

function deploymentManifests(root) {
  const sourcePackage = readJson(root, 'package.json');
  const lock = readJson(root, 'package-lock.json');
  checkDependencies(sourcePackage.dependencies, 'package.json dependencies');
  if (![2, 3].includes(lock.lockfileVersion) || !isObject(lock.packages) || !isObject(lock.packages[''])) {
    fail('package-lock.json must be an npm lockfile v2/v3 with a root packages entry');
  }
  checkDependencies(lock.packages[''].dependencies, 'package-lock.json root dependencies');
  for (const [name, version] of Object.entries(RUNTIME_DEPENDENCIES)) {
    const entry = lock.packages['node_modules/' + name];
    if (!isObject(entry) || entry.version !== version || entry.link || entry.dev || entry.devOptional) {
      fail('package-lock.json must pin a non-dev, non-link runtime entry for ' + name);
    }
  }
  const deployPackage = {
    name: DEPLOY_NAME,
    private: true,
    scripts: { start: 'node beta/server.cjs' },
    engines: { node: '>=22' },
    dependencies: { ...RUNTIME_DEPENDENCIES }
  };
  // Only the staging root metadata changes. Keeping ALL other lock entries
  // byte-equivalent as JSON values retains integrity/pins and the dev tree;
  // npm ci --omit=dev excludes the latter without regenerating the lock.
  lock.name = DEPLOY_NAME;
  delete lock.version;
  lock.packages[''] = { ...deployPackage };
  return {
    'package.json': Buffer.from(JSON.stringify(deployPackage, null, 2) + '\n'),
    'package-lock.json': Buffer.from(JSON.stringify(lock, null, 2) + '\n')
  };
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function assertAbsent(target) {
  try { fs.lstatSync(target); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  fail('outputDir already exists; nothing will be overwritten or removed');
}

function safeWrite(base, relative, bytes) {
  const target = path.join(base, relative);
  const chain = directoryChain(path.dirname(target));
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    verifyChain(chain);
    if (!opened.isFile() || !sameFile(opened, regularStat(target))) fail('unsafe output file: ' + relative);
    fs.writeFileSync(fd, bytes);
    verifyChain(chain);
    if (!sameFile(opened, regularStat(target))) fail('output file changed: ' + relative);
  } finally { fs.closeSync(fd); }
}

/**
 * Create a NEW external staging directory from literal runtime inputs only.
 * The output's parent must already exist. Every existing directory component,
 * including absolute ancestors, and every input leaf must be non-symlink.
 * On macOS pass /private/tmp/... instead of the /tmp symlink. No npm/build,
 * zip, network, environment configuration or deletion is performed. A failed
 * write can leave a partial NEW staging directory for manual inspection.
 */
function packageCloud({ rootDir = path.join(__dirname, '..'), outputDir } = {}) {
  if (fs.constants.O_NOFOLLOW === undefined || fs.constants.O_NONBLOCK === undefined) {
    fail('this platform lacks the required safe file-open flags');
  }
  const root = absolutePath(rootDir, 'rootDir');
  const output = absolutePath(outputDir, 'outputDir');
  const rootChain = directoryChain(root);
  if (inside(root, output)) fail('outputDir must be outside rootDir, not rootDir or a subdirectory');
  assertAbsent(output);
  const parentChain = directoryChain(path.dirname(output));
  // realpath can retain caller casing on macOS: directory identity, rather
  // than only string comparison, catches case aliases of the repository.
  const rootStat = rootChain[rootChain.length - 1].stat;
  if (parentChain.some(({ stat }) => sameFile(rootStat, stat))) fail('outputDir must be outside rootDir');
  const realRoot = fs.realpathSync(root);
  const realOutput = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  if (inside(realRoot, realOutput)) fail('outputDir must be outside rootDir');

  // Validate manifests and read ALL source bytes before creating any staging.
  const manifests = deploymentManifests(root);
  const files = RUNTIME_FILES.map((relative) => ({ relative, bytes: safeRead(root, relative) }));
  for (const [relative, bytes] of Object.entries(manifests)) files.push({ relative, bytes });
  verifyChain(rootChain);
  verifyChain(parentChain);
  assertAbsent(output);
  fs.mkdirSync(output, { mode: 0o700 }); // no recursive mkdir: EEXIST is fatal
  directoryChain(output);
  fs.mkdirSync(path.join(output, 'beta'), { mode: 0o700 });
  fs.mkdirSync(path.join(output, 'beta', 'vendor'), { mode: 0o700 });
  fs.mkdirSync(path.join(output, 'beta', 'data'), { mode: 0o700 });
  fs.mkdirSync(path.join(output, 'beta', 'effects'), { mode: 0o700 });
  fs.mkdirSync(path.join(output, 'beta', 'about'), { mode: 0o700 });
  fs.mkdirSync(path.join(output, 'beta', 'about', 'imagenes'), { mode: 0o700 });
  for (const { relative, bytes } of files) safeWrite(output, relative, bytes);
  return { outputDir: output, files: files.map(({ relative }) => relative) };
}

module.exports = { packageCloud };
if (require.main === module) {
  if (process.argv.length !== 3) {
    process.stderr.write('Usage: node beta/package-cloud.cjs OUTDIR\n');
    process.exitCode = 1;
  } else {
    try {
      const result = packageCloud({ outputDir: process.argv[2] });
      process.stdout.write('Cloud staging ready: ' + result.outputDir + ' (' + result.files.length + ' files)\n');
    } catch (error) {
      process.stderr.write((error && error.message ? error.message : 'Cloud package failed') + '\n');
      process.exitCode = 1;
    }
  }
}
