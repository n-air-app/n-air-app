'use strict';

// Offline synthetic fixtures only. Never invoke full setup, network or CMake.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const common = require('./obs-bridge-setup-common.cjs');
const setup = require('./setup-obs-bridge.cjs');
const official = require('../official/setup-obs-official.cjs');
const deploy = require('../plugins/common/plugin-deploy-common.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-setup 日本語 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, bytes) => {
    const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file;
  };
  return { root, put };
}
function zip(names, { directory = false, deflate = false, descriptor = false, attributes = 0 } = {}) {
  const locals = []; const centrals = []; let offset = 0;
  for (const name of names) {
    const filename = Buffer.from(name); const content = directory ? Buffer.alloc(0) : Buffer.from('x');
    const compressed = deflate ? zlib.deflateRawSync(content) : content;
    const crc = directory ? 0 : 0x8cdc1683; const flags = 0x800 | (descriptor ? 8 : 0);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(flags, 6); local.writeUInt16LE(deflate ? 8 : 0, 8);
    if (!descriptor) { local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(content.length, 22); }
    local.writeUInt16LE(filename.length, 26);
    const trailer = descriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (descriptor) { trailer.writeUInt32LE(0x08074b50); trailer.writeUInt32LE(crc, 4); trailer.writeUInt32LE(compressed.length, 8); trailer.writeUInt32LE(content.length, 12); }
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(flags, 8); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(attributes, 38); central.writeUInt32LE(offset, 42);
    const entry = Buffer.concat([local, filename, compressed, trailer]); offset += entry.length;
    locals.push(entry); centrals.push(central, filename);
  }
  const central = Buffer.concat(centrals); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

test('safe paths reject traversal, ADS, reserved names and component overlaps', () => {
  assert.equal(common.relative('data\\locale\\ja.ini'), 'data/locale/ja.ini');
  for (const name of ['', '../a', '/a', 'a//b', 'a:stream', 'NUL.dll', 'a./b', 'a\u0000b', 'a/../b']) assert.throws(() => common.relative(name));
  assert.throws(() => common.separate('inputs', path.join('inputs', 'runtime')), /overlap/);
  assert.throws(() => common.run('powershell.exe', []), /forbidden/);
  assert.throws(() => common.run('pwsh.exe', []), /forbidden/);
});

test('cmd batch invocation preserves quotes in paths with spaces', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const batch = f.put('VS Tools/VsDevCmd.bat', '@echo off\r\nset NAIR_SETUP_CMD_TEST=%~1\r\n');
  const output = common.run(process.env.ComSpec || 'cmd.exe',
    ['/d', '/s', '/c', `call "${batch}" x64 >nul && set NAIR_SETUP_CMD_TEST`],
    { windowsVerbatimArguments: true });
  assert.match(output, /NAIR_SETUP_CMD_TEST=x64/);
});

test('ZIP metadata rejects unsafe names, duplicates, links, local mismatch and descriptors', () => {
  assert.equal(common.zipEntries(zip(['mkl.dll']), true)[0].name, 'mkl.dll');
  assert.equal(common.zipEntries(zip(['empty/'], { directory: true, deflate: true }))[0].length, 0);
  assert.equal(common.zipEntries(zip(['mkl.dll'], { descriptor: true, deflate: true }), true).length, 1);
  for (const names of [['../evil.dll'], ['a.dll', 'A.dll'], ['a', 'a/b'], ['dir/a.dll'], ['note.txt']]) {
    assert.throws(() => common.zipEntries(zip(names), true));
  }
  assert.throws(() => common.zipEntries(zip(['a', 'a/b'])), /parent overlap/);
  assert.throws(() => common.zipEntries(zip(['link.dll'], { attributes: 0xa0000000 })), /Unsafe/);
  assert.throws(() => common.zipEntries(Buffer.alloc(2)), /Truncated/);
  const mismatch = zip(['a.dll']); mismatch.writeUInt32LE(2, 22);
  assert.throws(() => common.zipEntries(mismatch), /sizes\/CRC/);
  const descriptor = zip(['a.dll'], { descriptor: true }); descriptor.writeUInt32LE(0, 40);
  assert.throws(() => common.zipEntries(descriptor), /descriptor/);
  const flags = zip(['a.dll'], { deflate: true });
  const centralOffset = flags.readUInt32LE(flags.length - 6);
  flags.writeUInt16LE(0x806, 6); flags.writeUInt16LE(0x806, centralOffset + 8);
  assert.equal(common.zipEntries(flags).length, 1);
});

test('ZIP extraction validates CRC and rejects traversal before writing', t => {
  const f = fixture(t); const target = path.join(f.root, 'extracted'); fs.mkdirSync(target);
  const archive = f.put('input.zip', zip(['data/a.dll'], { deflate: true, descriptor: true }));
  common.extract(archive, target); assert.equal(fs.readFileSync(path.join(target, 'data/a.dll'), 'utf8'), 'x');
  fs.rmSync(target, { recursive: true }); fs.mkdirSync(target);
  fs.writeFileSync(archive, zip(['../escape.dll'])); assert.throws(() => common.extract(archive, target));
  assert.deepEqual(fs.readdirSync(target), []);
  const corrupt = zip(['a.dll']); corrupt[35] = 0; fs.writeFileSync(archive, corrupt);
  assert.throws(() => common.extract(archive, target), /CRC/);
});

test('tar extraction ignores an incompatible tar.exe on PATH', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const system32 = path.join(process.env.SystemRoot, 'System32');
  const archive = path.join(f.root, 'headers.tar.gz');
  const target = path.join(f.root, 'extracted');
  f.put('input/header.h', 'test header');
  fs.mkdirSync(target);
  fs.copyFileSync(path.join(system32, 'where.exe'), path.join(f.root, 'tar.exe'));
  common.run(path.join(system32, 'tar.exe'), ['-czf', archive, '-C', path.join(f.root, 'input'), 'header.h']);
  const env = { ...process.env, Path: f.root };
  common.run(process.execPath, ['-e', 'require(process.argv[1]).extract(process.argv[2], process.argv[3])',
    require.resolve('./obs-bridge-setup-common.cjs'), archive, target], { cwd: f.root, env });
  assert.equal(fs.readFileSync(path.join(target, 'header.h'), 'utf8'), 'test header');
});

test('offline downloads validate exact cached bytes and preserve foreign partials', t => {
  const f = fixture(t); const bytes = Buffer.from('cached');
  const spec = { file: 'asset.dll', url: 'https://example.invalid/asset.dll', bytes: bytes.length, sha256: common.hash(bytes) };
  assert.throws(() => common.download(spec, f.root, { offline: true }), /Offline/);
  const partial = f.put('asset.dll.download', 'foreign partial');
  assert.throws(() => common.download(spec, f.root, { offline: true }), /Incomplete/);
  assert.equal(fs.readFileSync(partial, 'utf8'), 'foreign partial');
  f.put('asset.dll', bytes); assert.equal(common.download(spec, f.root, { offline: true }), path.join(f.root, spec.file));
  f.put('asset.dll', 'change'); assert.throws(() => common.download(spec, f.root, { offline: true }), /pin mismatch/);
});

test('offline Node SDK accepts legacy uppercase hashes without rewriting receipts', t => {
  const f = fixture(t); const version = '24.22.1'; const bytes = Buffer.from('SDK');
  const sums = f.put(`node-${version}-SHASUMS256.txt`, `${common.hash(bytes)}  win-x64/node.lib\n`);
  common.writeJson(`${sums}.receipt.json`, { url: `https://nodejs.org/dist/v${version}/SHASUMS256.txt`, bytes: fs.statSync(sums).size, sha256: common.digest(sums).toUpperCase() });
  const sdk = f.put(`node-${version}-win-x64-node.lib`, bytes);
  const receipt = `${sdk}.size.json`;
  common.writeJson(receipt, { url: `https://nodejs.org/dist/v${version}/win-x64/node.lib`, bytes: bytes.length, sha256: common.hash(bytes).toUpperCase() });
  const before = fs.readFileSync(receipt);
  assert.equal(common.nodeDownload(version, 'win-x64/node.lib', f.root, 'https://nodejs.org/dist', { offline: true }), sdk);
  assert.deepEqual(fs.readFileSync(receipt), before);
  fs.appendFileSync(sums, 'changed');
  assert.throws(() => common.nodeDownload(version, 'win-x64/node.lib', f.root, 'https://nodejs.org/dist', { offline: true }), /pin mismatch/);
});

test('components reuse semantic inventories, reject tampering and preserve stages', t => {
  const f = fixture(t); let calls = 0;
  const create = stage => { calls++; fs.writeFileSync(path.join(stage, 'a'), 'original'); };
  const component = common.component(f.root, 'sdk', create);
  const entry = common.inventory(component)[0];
  fs.writeFileSync(`${component}.receipt.json`, JSON.stringify(entry));
  assert.throws(() => common.component(f.root, 'sdk', create), /Modified/);
  assert.equal(calls, 1);
  fs.writeFileSync(`${component}.receipt.json`, JSON.stringify({ files: [{ sha256: entry.sha256, bytes: entry.bytes, path: entry.path }] }));
  assert.equal(common.component(f.root, 'sdk', create), component); assert.equal(calls, 1);
  f.put('sdk/a', 'modified'); assert.throws(() => common.component(f.root, 'sdk', create), /Modified/); assert.equal(calls, 1);
  fs.mkdirSync(path.join(f.root, 'partial.stage')); assert.throws(() => common.component(f.root, 'partial', create), /Incomplete/);
  assert.equal(fs.existsSync(path.join(f.root, 'partial.stage')), true);
  assert.throws(() => common.component(f.root, 'failed', stage => { fs.writeFileSync(path.join(stage, 'evidence'), 'failed'); throw new Error('failure'); }), /failure/);
  assert.equal(fs.readFileSync(path.join(f.root, 'failed.stage/evidence'), 'utf8'), 'failed');
});

test('preset transactions preserve user entries and guard optimistic replacement', t => {
  const f = fixture(t); const file = f.put('presets.json', JSON.stringify({ version: 3, configurePresets: [{ name: 'user' }] }));
  assert.equal(official.presetDocument(file, 'obs-bridge-official').configurePresets[0].name, 'user');
  const original = fs.readFileSync(file); const hash = common.digest(file);
  f.put('presets.json.obs-official-stage', 'foreign'); assert.throws(() => official.atomicJson(file, {}, hash), /EEXIST/);
  assert.deepEqual(fs.readFileSync(file), original); assert.equal(fs.readFileSync(`${file}.obs-official-stage`, 'utf8'), 'foreign');
  fs.unlinkSync(`${file}.obs-official-stage`); fs.appendFileSync(file, '\n');
  assert.throws(() => official.atomicJson(file, {}, hash), /changed/); assert.equal(fs.existsSync(`${file}.obs-official-stage`), false);
  official.atomicJson(file, { version: 3 }, common.digest(file)); assert.equal(common.json(file).version, 3);
  for (const entries of [[{ name: 'obs-bridge-official' }], [{ name: 'obs-bridge-official' }, { name: 'obs-bridge-official' }]]) {
    fs.writeFileSync(file, JSON.stringify({ version: 3, configurePresets: entries })); assert.throws(() => official.presetDocument(file, 'obs-bridge-official'));
  }
});

test('setup selection commits only after success', t => {
  const f = fixture(t); let writes = 0;
  const ready = { presetName: 'obs-bridge-official', binaryDirectory: path.join(f.root, 'build-official-30.2.3-ninja'), supplier: 'official', version: '30.2.3' };
  const writeSelection = request => {
    writes++; assert.deepEqual(request, { root: f.root, preset: ready.presetName, binaryDirectory: ready.binaryDirectory,
      supplier: ready.supplier, version: ready.version, expectedHash: '' });
  };
  assert.throws(() => setup.invokeSetup({ root: f.root }, { setup: () => { throw new Error('preflight failure'); }, writeSelection }), /preflight/);
  assert.equal(writes, 0);
  assert.deepEqual(setup.invokeSetup({ root: f.root }, { setup: () => ready, writeSelection }), ready); assert.equal(writes, 1);
  assert.throws(() => setup.invokeSetup({ root: f.root }, { setup: () => ready, writeSelection: () => { throw new Error('selection conflict'); } }), /conflict/);
  assert.throws(() => setup.invokeSetup({ root: f.root, supplier: 'upstream' }, {}), /unsupported/);
  assert.throws(() => setup.invokeSetup({ root: f.root, outputDir: 'ignored' }, {}), /Unsupported option/);
  assert.deepEqual(fs.readdirSync(f.root), []);
});

test('setup logs start and completion, but never completion after failure', t => {
  const f = fixture(t);
  const messages = [];
  t.mock.method(console, 'log', message => messages.push(message));
  const ready = { presetName: 'obs-bridge-official', binaryDirectory: path.join(f.root, 'build-official-30.2.3-ninja'), supplier: 'official', version: '30.2.3' };
  setup.invokeSetup({ root: f.root, offline: true }, {
    setup: () => { messages.push('prepare'); return ready; },
    writeSelection: () => messages.push('save'),
  });
  assert.deepEqual(messages, [
    '[native:setup] 開始（オフライン）',
    'prepare',
    '[native:setup] 構成の選択を保存しています...',
    'save',
    'Selected OBS configuration: official (obs-bridge-official)',
    '[native:setup] 完了（コンパイルは行っていません）',
  ]);
  messages.length = 0;
  assert.throws(() => setup.invokeSetup({ root: f.root }, {
    setup: () => { throw new Error('setup failed'); },
  }), /setup failed/);
  assert.deepEqual(messages, ['[native:setup] 開始']);
});

test('Node recipes bind actual generators/shared modules and reject altered authorities', () => {
  for (const kind of ['setup', 'pthread', 'rtvc', 'spout']) {
    const recipe = common.recipe(kind); common.assertRecipe(recipe, kind);
    assert.equal(recipe.files[0].path, recipe.generator);
    assert.equal(recipe.files[0].sha256, common.digest(path.join(common.root, recipe.generator)));
    assert.equal(recipe.files.some(file => file.path === 'native/obs-bridge/scripts/obs-bridge-setup-common.cjs'), true);
    recipe.files[0].sha256 = '0'.repeat(64); assert.throws(() => common.assertRecipe(recipe, kind), /recipe mismatch/);
  }
  assert.equal(common.recipe('setup').files.some(file => file.path === 'native/obs-bridge/plugins/rtvc/deploy.cjs'), true);
  assert.equal(common.recipe('setup').files.some(file => file.path === 'native/obs-bridge/plugins/obs-bridge-plugins.js'), true);
  for (const file of [
    'native/obs-bridge/plugins/common/plugin-source-common.cjs',
    'native/obs-bridge/plugins/ndi/inputs.json',
    'native/obs-bridge/plugins/ndi/plugin.cjs',
    'native/obs-bridge/plugins/ndi/build.cmake',
    'native/obs-bridge/plugins/motion/inputs.json',
    'native/obs-bridge/plugins/motion/plugin.cjs',
    'native/obs-bridge/plugins/motion/build.cmake',
  ]) {
    assert.equal(common.recipe('setup').files.some(item => item.path === file), true);
  }
  for (const kind of ['setup', 'rtvc', 'spout']) {
    assert.equal(common.recipe(kind).files.some(file => file.path === 'native/obs-bridge/plugins/deploy-registry.json'), true);
  }
  assert.equal(common.recipe('rtvc').generator, 'native/obs-bridge/plugins/rtvc/deploy.cjs');
  assert.equal(common.recipe('spout').generator, 'native/obs-bridge/plugins/spout/deploy.cjs');
  assert.equal(common.recipe('pthread').files.some(file => file.path === 'native/obs-bridge/plugins/obs-bridge-plugins.js'), true);
  for (const kind of ['setup', 'pthread']) {
    assert.equal(common.recipe(kind).files.some(file => file.path === 'native/obs-bridge/official/obs-official-config.cjs'), true);
    assert.equal(common.recipe(kind).files.some(file => file.path === 'native/obs-bridge/scripts/node-runtime-policy.cjs'), true);
  }
  assert.throws(() => common.recipe('powershell'), /Unknown/);
});

test('deploy plans reject all collisions before copying any runtime asset', t => {
  const f = fixture(t); const runtime = path.join(f.root, 'runtime'); fs.mkdirSync(runtime);
  const source = f.put('source.dll', 'source'); const pin = { size: 6, sha256: common.digest(source) };
  const entry = { source, pin, destination: path.join(runtime, 'bin', '64bit', 'MixedCase.dll') };
  deploy.validatePlan(runtime, [entry], ['bin/64bit/receipt.json']);
  f.put('runtime/bin/64bit/MixedCase.dll', 'existing');
  assert.throws(() => deploy.validatePlan(runtime, [entry], []), /must be absent/);
  assert.equal(fs.readFileSync(entry.destination, 'utf8'), 'existing');
});

test('owned checkouts reject absolute external gitdir/worktree and alternates', t => {
  const f = fixture(t); const source = path.join(f.root, 'source');
  f.put('source/.git/config', '[core]\n'); common.assertGitMetadata(source);
  f.put('source/sub/.git', `gitdir: ${path.join(f.root, 'outside')}\n`);
  assert.throws(() => common.assertGitMetadata(source), /outside owned source/);
  fs.rmSync(path.join(source, 'sub'), { recursive: true });
  f.put('source/.git/objects/info/alternates', 'foreign');
  assert.throws(() => common.assertGitMetadata(source), /Shared Git/);
});

test('legacy and kebab-case flags have exact, non-duplicated mappings', () => {
  assert.deepEqual(common.parseArgs(['-InputsDirectory', 'inputs', '--binary-directory', 'build', '--offline']), { inputsDirectory: 'inputs', binaryDirectory: 'build', offline: true });
  assert.throws(() => common.parseArgs(['--offline', '--offline']), /duplicate/);
  assert.throws(() => common.parseArgs(['--inputs-directory', '--offline']), /Invalid/);
  assert.throws(() => common.parseArgs(['--unknown', 'value']), /Invalid/);
});
