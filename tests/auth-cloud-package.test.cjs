'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { packageCloud } = require('../beta/package-cloud.cjs');

const TOOL_PATH = path.join(__dirname, '..', 'beta', 'package-cloud.cjs');
// Assert the contract independently of the implementation's private whitelist.
const ASSETS = [
  'version.js', 'jquery-1.8.3.js', 'album-queue.js', 'shiftingtiles.js',
  'gallery-layout.js', 'gallery-player.js', 'gallery-source.js',
  'shiftingtiles.less', 'less-2.5.1.min.js',
  'beta/server.cjs', 'beta/access.cjs', 'beta/cloud-config.cjs',
  'beta/diagnostics.cjs',
  'beta/blob-source.cjs', 'beta/photo-metadata.cjs', 'beta/index.html', 'beta/auth-client.js',
  'beta/auth.css', 'beta/vendor/supabase.js', 'beta/photo-viewer.js', 'beta/photo-viewer.css',
  'beta/origami-gallery.js', 'beta/origami-gallery.css',
  'beta/photo-effects.js', 'beta/photo-effects.css',
  'beta/effects/kenburns.js', 'beta/effects/kenburns.css',
  'beta/effects/panels.js', 'beta/effects/panels.css',
  'beta/effects/floating.js', 'beta/effects/floating.css',
  'beta/effects/classic.js', 'beta/effects/classic.css',
  'beta/effects/cube.js', 'beta/effects/cube.css',
  'beta/effects/scrapbook.js', 'beta/effects/scrapbook.css',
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
  'beta/effects/mobile.js', 'beta/effects/mobile.css',
  'beta/effects/wall.js', 'beta/effects/wall.css',
  'beta/effects/vintage.js', 'beta/effects/vintage.css',
  'beta/effects/tiles.js', 'beta/effects/tiles.css',
  'beta/place-resolver.cjs', 'beta/data/geonames-cities500.json.gz', 'beta/data/GEONAMES-LICENSE.txt'
];
const SHIPPED = [...ASSETS, 'package.json', 'package-lock.json'].sort();
const DEPS = {
  '@supabase/supabase-js': '2.119.2',
  '@azure/storage-blob': '12.34.0',
  '@azure/identity': '4.14.1'
};
const SECRET = 'SYNTHETIC_PRIVATE_CONFIG_DO_NOT_SHIP_0123456789';
const EXCLUDED = [
  'beta/about/acercade.md', 'scripts/build-about.cjs', 'beta/about/imagenes/private.webp',
  'beta/package-cloud.cjs', 'f1.jpeg', 'f2.jpeg', 'f3.png', 'photo.JPG',
  'photos/library/photo.jpeg', 'photos/library/gallery.json',
  'gallery.json', 'manifest.json', 'albums.json', 'data/library.json',
  'backend/server.cjs', 'tests/private-fixture.json', 'docs/cloud.md',
  '.git/config', 'node_modules/secret/index.js', '.env', 'config.local.json',
  'allowlist.json', 'beta/config.local.json', 'beta/config.local.cjs',
  'beta/authorized-users.local.json', 'beta/allowlist.json',
  'beta/vendor/extra.js', 'beta/private.png', 'beta/localcache/gallery.json',
  'localcache/photo.jpeg', 'dist/old.zip', 'README.md', 'extra.js'
];

function writeJson(target, value) { fs.writeFileSync(target, JSON.stringify(value, null, 2) + '\n'); }
function json(target) { return JSON.parse(fs.readFileSync(target, 'utf8')); }

function fixture(t, lockfileVersion = 3) {
  // /tmp itself is a symlink on macOS. Fixtures physically live in /tmp, but
  // API arguments use its real path so every absolute component is link-free.
  const tempRoot = fs.realpathSync('/tmp');
  const workDir = fs.mkdtempSync(path.join(tempRoot, 'origami-cloud-package-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const rootDir = path.join(workDir, 'repository');
  const outputDir = path.join(workDir, 'staging');
  fs.mkdirSync(rootDir);
  for (const name of [...ASSETS, ...EXCLUDED]) {
    const target = path.join(rootDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, ASSETS.includes(name)
      ? Buffer.concat([Buffer.from('fixture: ' + name + '\r\n'), Buffer.from([0, 0xc3, 0xa9, 0xff])])
      : SECRET + ': ' + name);
  }
  const sourcePackage = {
    name: 'origami-photo-gallery',
    version: '0.0.0',
    private: true,
    description: SECRET,
    scripts: { test: 'node --test tests/*.test.cjs', postinstall: 'throw-private-' + SECRET },
    engines: { node: '>=20.19.0' },
    dependencies: { ...DEPS },
    devDependencies: { esbuild: '0.28.2', jsdom: '27.0.1' },
    config: { neverShip: SECRET }
  };
  const packages = { '': { ...sourcePackage } };
  for (const [name, version] of Object.entries(DEPS)) {
    packages['node_modules/' + name] = {
      version,
      resolved: 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz',
      integrity: 'sha512-' + Buffer.from('synthetic-integrity-' + name).toString('base64'),
      dependencies: { 'fixture-shared': '^1.0.0' },
      engines: { node: '>=20.0.0' }
    };
  }
  packages['node_modules/fixture-shared'] = {
    version: '1.0.1', resolved: 'https://registry.npmjs.org/fixture-shared/-/fixture-shared-1.0.1.tgz',
    integrity: 'sha512-synthetic-shared-pin', license: 'MIT'
  };
  packages['node_modules/esbuild'] = {
    version: '0.28.2', dev: true, hasInstallScript: true,
    optionalDependencies: { '@esbuild/fixture-platform': '0.28.2' },
    integrity: 'sha512-synthetic-esbuild-pin'
  };
  packages['node_modules/@esbuild/fixture-platform'] = {
    version: '0.28.2', dev: true, optional: true, cpu: ['arm64'], os: ['darwin'],
    integrity: 'sha512-synthetic-platform-pin'
  };
  packages['node_modules/jsdom'] = {
    version: '27.0.1', dev: true, dependencies: { 'fixture-shared': '^1.0.0' },
    integrity: 'sha512-synthetic-jsdom-pin'
  };
  packages['node_modules/jsdom/node_modules/fixture-shared'] = {
    version: '1.0.2', dev: true, integrity: 'sha512-synthetic-nested-pin'
  };
  const lock = { name: sourcePackage.name, version: sourcePackage.version, lockfileVersion, requires: true, packages };
  if (lockfileVersion === 2) {
    lock.dependencies = Object.fromEntries(Object.entries(DEPS).map(([name, version]) => [name, { version }]));
    lock.dependencies.esbuild = { version: '0.28.2', dev: true };
  }
  writeJson(path.join(rootDir, 'package.json'), sourcePackage);
  writeJson(path.join(rootDir, 'package-lock.json'), lock);
  return { workDir, rootDir, outputDir };
}

function tree(root) {
  const files = [];
  const directories = [];
  function walk(directory, prefix = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix ? prefix + '/' + name : name;
      const target = path.join(root, relative);
      const stat = fs.lstatSync(target);
      assert.equal(stat.isSymbolicLink(), false, 'no symlinks in a packaged/snapshotted tree');
      if (stat.isDirectory()) { directories.push(relative); walk(target, relative); }
      else { assert.equal(stat.isFile(), true); files.push(relative); }
    }
  }
  walk(root);
  return { files: files.sort(), directories: directories.sort() };
}

function snapshot(root) {
  return Object.fromEntries(tree(root).files.map((name) => [name, fs.readFileSync(path.join(root, name)).toString('hex')]));
}
function rejectsWithoutStaging(f, pattern) {
  assert.throws(() => packageCloud(f), pattern);
  if (typeof f.outputDir === 'string' && f.outputDir.trim() && !f.outputDir.includes('\0')) {
    assert.equal(fs.existsSync(f.outputDir), false, 'validation must precede staging creation');
  }
}
function mutateJson(f, name, change) {
  const target = path.join(f.rootDir, name);
  const value = json(target);
  change(value);
  writeJson(target, value);
}

// Structural npm-ci checks, not a network install. A v2/v3 lock may retain
// extraneous dev entries while the generated root has only production deps.
function assertCiStructure(pkg, lock, sourceLock) {
  assert.deepEqual(lock.packages[''], pkg);
  assert.equal(lock.name, pkg.name);
  assert.equal(Object.hasOwn(lock, 'version'), false);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  assert.equal(Object.hasOwn(lock.packages[''], 'devDependencies'), false);
  assert.equal(Object.hasOwn(lock.packages[''], 'config'), false);
  for (const [name, value] of Object.entries(sourceLock.packages)) {
    if (name !== '') assert.deepEqual(lock.packages[name], value, 'preserve the entire pinned entry: ' + name);
  }
  assert.deepEqual(Object.keys(lock.packages).sort(), Object.keys(sourceLock.packages).sort());
  assert.equal(lock.lockfileVersion, sourceLock.lockfileVersion);
  assert.equal(lock.requires, sourceLock.requires);
  if (lock.lockfileVersion === 2) assert.deepEqual(lock.dependencies, sourceLock.dependencies);
  const reached = new Set();
  function visit(name) {
    if (reached.has(name)) return;
    reached.add(name);
    const entry = lock.packages['node_modules/' + name];
    assert.ok(entry, 'production closure must be locked: ' + name);
    assert.ok(entry.version && entry.integrity, 'version and integrity retained: ' + name);
    assert.notEqual(entry.dev, true, 'production closure cannot be dev-only: ' + name);
    assert.notEqual(entry.devOptional, true);
    assert.notEqual(entry.link, true);
    for (const dependency of Object.keys(entry.dependencies || {})) visit(dependency);
  }
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.equal(lock.packages['node_modules/' + name].version, version);
    visit(name);
  }
  assert.equal(reached.has('esbuild'), false);
  assert.equal(reached.has('jsdom'), false);
  assert.equal(lock.packages['node_modules/esbuild'].dev, true);
  assert.equal(lock.packages['node_modules/jsdom'].dev, true);
}

for (const lockVersion of [3, 2]) {
  test('packages exactly 62 files with an npm-ci-compatible root and unchanged pins (lock v' + lockVersion + ')', (t) => {
    const f = fixture(t, lockVersion);
    const before = snapshot(f.rootDir);
    const sourceLock = json(path.join(f.rootDir, 'package-lock.json'));
    const result = packageCloud(f);
    assert.equal(result.outputDir, f.outputDir);
    assert.deepEqual([...result.files].sort(), SHIPPED);
    assert.deepEqual(tree(f.outputDir), { files: SHIPPED, directories: ['beta', 'beta/about', 'beta/about/imagenes', 'beta/data', 'beta/effects', 'beta/vendor'] });
    for (const name of ASSETS) {
      assert.deepEqual(fs.readFileSync(path.join(f.outputDir, name)), fs.readFileSync(path.join(f.rootDir, name)), name);
    }
    const pkg = json(path.join(f.outputDir, 'package.json'));
    assert.deepEqual(pkg, {
      name: 'origami-auth-beta', private: true,
      scripts: { start: 'node beta/server.cjs' }, engines: { node: '>=22' }, dependencies: DEPS
    });
    assertCiStructure(pkg, json(path.join(f.outputDir, 'package-lock.json')), sourceLock);
    assert.deepEqual(snapshot(f.rootDir), before, 'all source bytes remain unchanged');
    for (const name of SHIPPED) {
      assert.equal(fs.readFileSync(path.join(f.outputDir, name)).includes(Buffer.from(SECRET)), false, 'no synthetic secret in ' + name);
    }
    for (const name of EXCLUDED) assert.equal(fs.existsSync(path.join(f.outputDir, name)), false, name);
  });
}

test('deterministic staging bytes on repeated packaging into separate NEW directories', (t) => {
  const f = fixture(t);
  packageCloud(f);
  const second = path.join(f.workDir, 'second-staging');
  packageCloud({ rootDir: f.rootDir, outputDir: second });
  assert.deepEqual(snapshot(second), snapshot(f.outputDir));
});

for (const kind of ['directory', 'file', 'symlink', 'dangling-symlink']) {
  test('rejects an existing output ' + kind + ' without deleting or overwriting it', (t) => {
    const f = fixture(t);
    const outside = path.join(f.workDir, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'sentinel'), SECRET);
    if (kind === 'directory') {
      fs.mkdirSync(f.outputDir);
      fs.writeFileSync(path.join(f.outputDir, 'sentinel'), SECRET);
    } else if (kind === 'file') fs.writeFileSync(f.outputDir, SECRET);
    else fs.symlinkSync(kind === 'symlink' ? outside : path.join(f.workDir, 'missing'), f.outputDir);
    const sourceBefore = snapshot(f.rootDir);
    assert.throws(() => packageCloud(f), /outputDir already exists/);
    if (kind === 'directory') assert.equal(fs.readFileSync(path.join(f.outputDir, 'sentinel'), 'utf8'), SECRET);
    else if (kind === 'file') assert.equal(fs.readFileSync(f.outputDir, 'utf8'), SECRET);
    else assert.equal(fs.lstatSync(f.outputDir).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), SECRET);
    assert.deepEqual(snapshot(f.rootDir), sourceBefore);
  });
}

for (const relative of ['', 'staging', 'beta/staging', 'localcache/staging']) {
  test('rejects output root/subfolder ' + JSON.stringify(relative), (t) => {
    const f = fixture(t);
    const before = snapshot(f.rootDir);
    assert.throws(() => packageCloud({ rootDir: f.rootDir, outputDir: path.join(f.rootDir, relative) }), /outside rootDir/);
    assert.deepEqual(snapshot(f.rootDir), before);
  });
}

test('canonical containment rejects filesystem case aliases of rootDir when supported', (t) => {
  const f = fixture(t);
  const alias = path.join(f.workDir, 'REPOSITORY');
  if (!fs.existsSync(alias)) { t.skip('case-sensitive filesystem'); return; }
  rejectsWithoutStaging({ ...f, outputDir: path.join(alias, 'staging') }, /outside rootDir/);
});

test('accepts an external sibling with a rootDir prefix, not a subdirectory', (t) => {
  const f = fixture(t);
  f.outputDir = path.join(f.workDir, 'repository-staging');
  packageCloud(f);
  assert.deepEqual(tree(f.outputDir).files, SHIPPED);
});

test('requires an existing output parent and never creates intermediate directories', (t) => {
  const f = fixture(t);
  f.outputDir = path.join(f.workDir, 'missing-parent', 'staging');
  rejectsWithoutStaging(f, /ENOENT/);
  assert.equal(fs.existsSync(path.dirname(f.outputDir)), false);
});

for (const outputDir of [undefined, null, '', '  ', 123, 'bad\0path']) {
  test('rejects invalid outputDir ' + JSON.stringify(outputDir), (t) => {
    const f = fixture(t);
    rejectsWithoutStaging({ ...f, outputDir }, /outputDir must be a non-empty path/);
  });
}

for (const relative of SHIPPED) {
  test('rejects an input leaf symlink: ' + relative, (t) => {
    const f = fixture(t);
    const target = path.join(f.rootDir, relative);
    const original = target + '.original';
    fs.renameSync(target, original);
    fs.symlinkSync(original, target);
    rejectsWithoutStaging(f, /symlink file rejected/);
  });
}

for (const relative of ['beta', 'beta/vendor', 'beta/data', 'beta/effects', 'beta/about', 'beta/about/imagenes']) {
  test('rejects a symlink in a source directory component: ' + relative, (t) => {
    const f = fixture(t);
    const target = path.join(f.rootDir, relative);
    const original = target + '-original';
    fs.renameSync(target, original);
    fs.symlinkSync(original, target);
    rejectsWithoutStaging(f, /symlink directory rejected/);
  });
}

test('rejects a symlink rootDir', (t) => {
  const f = fixture(t);
  const linked = path.join(f.workDir, 'linked-repository');
  fs.symlinkSync(f.rootDir, linked);
  rejectsWithoutStaging({ ...f, rootDir: linked }, /symlink directory rejected/);
});

test('rejects a symlink ancestor above rootDir', (t) => {
  const f = fixture(t);
  const linked = path.join(f.workDir, 'linked-parent');
  fs.symlinkSync(f.workDir, linked);
  rejectsWithoutStaging({ ...f, rootDir: path.join(linked, 'repository') }, /symlink directory rejected/);
});

test('rejects a symlink in the external output parent', (t) => {
  const f = fixture(t);
  const outside = path.join(f.workDir, 'outside');
  const linked = path.join(f.workDir, 'linked-outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, linked);
  rejectsWithoutStaging({ ...f, outputDir: path.join(linked, 'staging') }, /symlink directory rejected/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

for (const relative of ['version.js', 'package.json', 'package-lock.json']) {
  test('rejects a non-regular source leaf: ' + relative, (t) => {
    const f = fixture(t);
    fs.unlinkSync(path.join(f.rootDir, relative));
    fs.mkdirSync(path.join(f.rootDir, relative));
    rejectsWithoutStaging(f, /not a regular file/);
  });
}

test('requires every whitelisted runtime file before creating output', (t) => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.rootDir, 'beta', 'cloud-config.cjs'));
  rejectsWithoutStaging(f, /ENOENT/);
});

const INVALID_MANIFESTS = [
  ['missing package dependencies', 'package.json', (v) => { delete v.dependencies; }, /three pinned runtime dependencies/],
  ['runtime dependency is still dev-only', 'package.json', (v) => { delete v.dependencies['@supabase/supabase-js']; v.devDependencies['@supabase/supabase-js'] = DEPS['@supabase/supabase-js']; }, /three pinned runtime dependencies/],
  ['source version range', 'package.json', (v) => { v.dependencies['@azure/identity'] = '^4.14.1'; }, /three pinned runtime dependencies/],
  ['extra source runtime dependency', 'package.json', (v) => { v.dependencies.unexpected = '1.0.0'; }, /three pinned runtime dependencies/],
  ['wrong lock root version', 'package-lock.json', (v) => { v.packages[''].dependencies['@azure/storage-blob'] = '12.33.0'; }, /root dependencies/],
  ['extra lock root dependency', 'package-lock.json', (v) => { v.packages[''].dependencies.unexpected = '1.0.0'; }, /root dependencies/],
  ['missing lock root dependencies', 'package-lock.json', (v) => { delete v.packages[''].dependencies; }, /root dependencies/],
  ['old npm lock format', 'package-lock.json', (v) => { v.lockfileVersion = 1; }, /lockfile v2\/v3/],
  ['missing lock packages map', 'package-lock.json', (v) => { delete v.packages; }, /lockfile v2\/v3/],
  ['missing lock root entry', 'package-lock.json', (v) => { delete v.packages['']; }, /lockfile v2\/v3/],
  ['missing pinned runtime entry', 'package-lock.json', (v) => { delete v.packages['node_modules/@azure/identity']; }, /non-dev, non-link runtime entry/],
  ['wrong pinned runtime entry', 'package-lock.json', (v) => { v.packages['node_modules/@azure/identity'].version = '4.14.0'; }, /non-dev, non-link runtime entry/],
  ['dev-only runtime lock entry', 'package-lock.json', (v) => { v.packages['node_modules/@supabase/supabase-js'].dev = true; }, /non-dev, non-link runtime entry/],
  ['dev-optional runtime lock entry', 'package-lock.json', (v) => { v.packages['node_modules/@azure/identity'].devOptional = true; }, /non-dev, non-link runtime entry/],
  ['linked runtime lock entry', 'package-lock.json', (v) => { v.packages['node_modules/@azure/identity'].link = true; }, /non-dev, non-link runtime entry/]
];
for (const [label, name, change, error] of INVALID_MANIFESTS) {
  test('fails closed for ' + label, (t) => {
    const f = fixture(t);
    mutateJson(f, name, change);
    const before = snapshot(f.rootDir);
    rejectsWithoutStaging(f, error);
    assert.deepEqual(snapshot(f.rootDir), before);
  });
}

for (const name of ['package.json', 'package-lock.json']) {
  for (const content of ['{ broken JSON', '[]', 'null']) {
    test('rejects invalid manifest object ' + name + ': ' + content, (t) => {
      const f = fixture(t);
      fs.writeFileSync(path.join(f.rootDir, name), content);
      rejectsWithoutStaging(f, /invalid JSON|JSON object/);
    });
  }
}

test('safe open rejects a leaf replaced with a symlink between lstat and open', (t) => {
  const f = fixture(t);
  const target = path.join(f.rootDir, 'version.js');
  const originalOpen = fs.openSync;
  let injected = false;
  fs.openSync = function (file, ...args) {
    if (!injected && file === target) {
      injected = true;
      fs.renameSync(target, target + '.original');
      fs.symlinkSync(target + '.original', target);
    }
    return originalOpen.call(fs, file, ...args);
  };
  try { rejectsWithoutStaging(f, /ELOOP|symlink/); assert.equal(injected, true); }
  finally { fs.openSync = originalOpen; }
});

test('safe read rejects a parent replaced with a symlink during open', (t) => {
  const f = fixture(t);
  const beta = path.join(f.rootDir, 'beta');
  const target = path.join(beta, 'server.cjs');
  const originalOpen = fs.openSync;
  let injected = false;
  fs.openSync = function (file, ...args) {
    if (!injected && file === target) {
      injected = true;
      fs.renameSync(beta, beta + '-original');
      fs.symlinkSync(beta + '-original', beta);
    }
    return originalOpen.call(fs, file, ...args);
  };
  try { rejectsWithoutStaging(f, /directory changed or symlink rejected/); assert.equal(injected, true); }
  finally { fs.openSync = originalOpen; }
});

test('exclusive mkdir rejects an output created after initial validation', (t) => {
  const f = fixture(t);
  const outside = path.join(f.workDir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'sentinel'), SECRET);
  const originalMkdir = fs.mkdirSync;
  let injected = false;
  fs.mkdirSync = function (directory, ...args) {
    if (!injected && directory === f.outputDir) {
      injected = true;
      fs.symlinkSync(outside, directory);
    }
    return originalMkdir.call(fs, directory, ...args);
  };
  try { assert.throws(() => packageCloud(f), /EEXIST/); assert.equal(injected, true); }
  finally { fs.mkdirSync = originalMkdir; }
  assert.deepEqual(fs.readdirSync(outside), ['sentinel']);
  assert.equal(fs.readFileSync(path.join(outside, 'sentinel'), 'utf8'), SECRET);
});

test('write errors leave only NEW partial staging and never delete source or staging', (t) => {
  const f = fixture(t);
  const before = snapshot(f.rootDir);
  const originalWrite = fs.writeFileSync;
  fs.writeFileSync = function (file, ...args) {
    if (typeof file === 'number') throw new Error('synthetic write failure');
    return originalWrite.call(fs, file, ...args);
  };
  try { assert.throws(() => packageCloud(f), /synthetic write failure/); }
  finally { fs.writeFileSync = originalWrite; }
  assert.equal(fs.lstatSync(f.outputDir).isDirectory(), true);
  assert.deepEqual(snapshot(f.rootDir), before);
  assert.throws(() => packageCloud(f), /outputDir already exists/);
});

test('CLI uses the tool location as root, packages a mock fixture and has no npm/build side effects', (t) => {
  const f = fixture(t);
  const launcher = path.join(f.rootDir, 'beta', 'package-cloud.cjs');
  fs.writeFileSync(launcher, fs.readFileSync(TOOL_PATH));
  const before = snapshot(f.rootDir);
  const cli = spawnSync(process.execPath, [launcher, f.outputDir], {
    cwd: f.workDir, encoding: 'utf8', timeout: 10000,
    env: { ...process.env, NPM_CONFIG_OFFLINE: 'true' }
  });
  assert.equal(cli.error, undefined);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, '');
  assert.match(cli.stdout, /Cloud staging ready: .*\(62 files\)/);
  assert.deepEqual(tree(f.outputDir).files, SHIPPED);
  assert.deepEqual(snapshot(f.rootDir), before);
  assert.equal(fs.existsSync(path.join(f.outputDir, 'node_modules')), false);
  const repeat = spawnSync(process.execPath, [launcher, f.outputDir], { encoding: 'utf8', timeout: 10000 });
  assert.equal(repeat.status, 1);
  assert.match(repeat.stderr, /outputDir already exists/);
});

for (const args of [[], ['one', 'two']]) {
  test('CLI rejects wrong argument count: ' + args.length, () => {
    const cli = spawnSync(process.execPath, [TOOL_PATH, ...args], { encoding: 'utf8', timeout: 10000 });
    assert.equal(cli.error, undefined);
    assert.equal(cli.status, 1);
    assert.equal(cli.stdout, '');
    assert.match(cli.stderr, /Usage: node beta\/package-cloud.cjs OUTDIR/);
  });
}
