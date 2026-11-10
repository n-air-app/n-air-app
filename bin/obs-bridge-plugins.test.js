const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));
const { execFileSync } = require('node:child_process');
const official = require('./obs-bridge-official');
const plugins = require('./obs-bridge-plugins');
const pins = require('../native/obs-bridge/official/plugins-inputs.json');
const ndiPatch = require('../native/obs-bridge/official/ndi-safety.patch.json');
const crypto = require('node:crypto');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
let base;
let inputs;
let binary;
let runtime;
function put(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}
function pluginPe() {
  const bytes = Buffer.alloc(512);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 60);
  bytes.write('PE\0\0', 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(240, 84);
  bytes.writeUInt16LE(0x20b, 88);
  bytes.writeUInt32LE(384, 88 + 60);
  bytes.writeUInt32LE(16, 88 + 108);
  bytes.writeUInt32LE(128, 88 + 240 + 16);
  bytes.writeUInt32LE(384, 88 + 240 + 20);
  bytes.fill(0x42, 384);
  return bytes;
}
function recordedPlugins() {
  plugins.prepare(inputs, runtime);
  const bytes = pluginPe();
  for (const plugin of pins.plugins) put(path.join(binary, `official-plugins/${plugin.module}.dll`), bytes);
  // Stub only the unrelated base runtime; plugin provenance/assets and PE
  // validation remain real, including verification of the staged transaction.
  jest.spyOn(official, 'verifyOfficialRuntime').mockImplementation((source, tree, options) => plugins.verify(source, tree, options));
  plugins.record(inputs, runtime);
  return bytes;
}
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-plugin-unit-'));
  inputs = path.join(base, 'inputs');
  binary = path.join(base, 'build');
  runtime = path.join(binary, 'official-runtime');
  const patch = require('../native/obs-bridge/official/motion-stock.patch.json');
  for (const [name, spec] of [['plugins-parent', pins.baselineParent], ...pins.plugins.map(plugin => [`${plugin.name}-source`, plugin])]) {
    const directory = path.join(inputs, name);
    put(path.join(directory, 'LICENSE'), 'notice');
    if (name === 'motion-source') {
      put(path.join(directory, patch.file), patch.replacements.map(entry => entry.before).join(''));
      put(path.join(directory, 'data/motion-transition/en-US.ini'), 'Motion=Motion');
    }
    if (name === 'ndi-source') {
      put(path.join(directory, 'data/locale/en-US.ini'), 'NDI=NDI');
      for (const patch of ndiPatch.files) {
        put(path.join(directory, patch.file), patch.replacements.map(entry => entry.before).join('\n'));
      }
      put(path.join(directory, 'lib/ndi/header.h'), 'unchanged NDI header');
    }
    put(`${directory}.receipt.json`, JSON.stringify({ source: spec, files: official.spoutSourceInventory(directory) }));
  }
  execFileSync.mockImplementation((_program, args) => {
    const directory = args[1];
    const command = args[2];
    const spec = directory.endsWith('plugins-parent') ? pins.baselineParent : pins.plugins.find(plugin => directory.endsWith(`${plugin.name}-source`));
    if (command === 'rev-parse') return spec.revision;
    if (command === 'remote') return spec.repository;
    if (command === 'ls-tree') {
      const plugin = pins.plugins.find(plugin => plugin.gitlink === args[4]);
      return `160000 commit ${plugin.revision}\t${plugin.gitlink}`;
    }
    return '';
  });
  put(path.join(inputs, 'sdk/include/obs.h'), 'stock SDK');
  put(path.join(inputs, 'plugin-pthread/w32-pthreads.lib'), 'export library');
  const pthreadFiles = official.spoutSourceInventory(path.join(inputs, 'plugin-pthread'));
  put(path.join(inputs, 'plugin-pthread.receipt.json'), JSON.stringify({ files: pthreadFiles }));
  put(path.join(inputs, 'plugin-pthread.origin.json'), JSON.stringify({
    dllSha256: digest(Buffer.from('pthread')),
    generatorSha256: digest(fs.readFileSync(path.join(__dirname, '../scripts/setup-obs-bridge.ps1'))), files: pthreadFiles,
  }));
  put(path.join(runtime, 'bin/64bit/obs.dll'), 'official');
  put(path.join(runtime, 'bin/64bit/w32-pthreads.dll'), 'pthread');
  put(path.join(binary, 'obs-official-build-owner.txt'), digest(fs.readFileSync(path.join(__dirname, '../scripts/obs-official-inputs.json'))));
  plugins.derive(inputs, binary);
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

test('patches only owned derived motion sources and keeps acquisition unchanged', () => {
  const patch = plugins.patchedMotion(inputs);
  expect(patch.bytes.toString()).toContain('obs_sceneitem_visible(item_a)');
  expect(fs.readFileSync(path.join(inputs, 'motion-source', patch.file), 'utf8')).toContain('item_a->user_visible');
  put(path.join(binary, 'official-plugin-sources/motion/extra'), 'unexpected');
  expect(() => plugins.derive(inputs, binary)).toThrow(/inventory/);
});

test('derives deterministic NDI safety fixes without altering acquired source or receipts', () => {
  const before = official.spoutSourceInventory(path.join(inputs, 'ndi-source'));
  const receipt = fs.readFileSync(path.join(inputs, 'ndi-source.receipt.json'));
  const owner = plugins.derive(inputs, binary, false);
  expect(owner.schema).toBe(2);
  expect(owner.ndiPatchSha256).toBe(digest(fs.readFileSync(path.join(__dirname, '../native/obs-bridge/official/ndi-safety.patch.json'))));
  for (const patch of plugins.patchedNdi(inputs)) {
    const derived = fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi', patch.file));
    expect(derived).toEqual(patch.bytes);
    expect(owner.ndiFiles.find(entry => entry.path === patch.file).sha256).toBe(digest(derived));
  }
  const source = fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/src/obs-ndi-source.cpp'), 'utf8');
  expect(source).toContain('new (std::nothrow) ndi_source_t{}');
  expect(source).toContain('delete s;');
  expect(source).toContain('std::atomic<bool> running{false}');
  expect(source).toContain('s->running.exchange(false)');
  expect(source).toContain('if (pthread_create(');
  expect(source).toContain('config.ndi_receiver_name = s->config.ndi_receiver_name;');
  expect(source).toContain('config.tally = s->config.tally;');
  expect(source.match(/std::lock_guard<std::mutex> lock\(s->config_mutex\);/g)).toHaveLength(6);
  expect(source).not.toMatch(/bzalloc|bfree|semi-atomic|bool running;|if \(!s->running\)/);
  expect(fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/src/obs-ndi-output.cpp'), 'utf8')).toContain('delete[] o->conv_buffer;');
  expect(fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/lib/ndi/header.h'), 'utf8')).toBe('unchanged NDI header');
  expect(official.spoutSourceInventory(path.join(inputs, 'ndi-source'))).toEqual(before);
  expect(fs.readFileSync(path.join(inputs, 'ndi-source.receipt.json'))).toEqual(receipt);
  expect(plugins.derive(inputs, binary)).toEqual(owner);
});

test.each(ndiPatch.files.flatMap(patch => patch.replacements.map((replacement, index) => [patch.file, index, replacement])))(
  'rejects missing, repeated or already patched NDI preimage %s #%i', (file, _index, replacement) => {
    const source = path.join(inputs, 'ndi-source', file);
    const original = fs.readFileSync(source, 'utf8');
    const check = () => plugins.patchedNdi(inputs);
    for (const value of ['', replacement.before + replacement.before, replacement.after]) {
      put(source, original.replace(replacement.before, value));
      expect(check).toThrow(/NDI patch preimage mismatch/);
    }
  });

test.each(['src/obs-ndi-source.cpp', 'src/obs-ndi-output.cpp', 'lib/ndi/header.h', 'extra'])(
  'rejects modified or extra owned NDI file %s', file => {
    put(path.join(binary, 'official-plugin-sources/ndi', file), 'tampered');
    expect(() => plugins.derive(inputs, binary)).toThrow(/derived NDI.*mismatch/);
  });

test('rejects old motion-only owner without rewriting it or the derived tree', () => {
  const directory = path.join(binary, 'official-plugin-sources');
  const marker = path.join(directory, 'owner.json');
  const owner = JSON.parse(fs.readFileSync(marker));
  owner.schema = 1;
  delete owner.ndiFiles;
  delete owner.ndiPatchSha256;
  put(marker, JSON.stringify(owner));
  fs.rmSync(path.join(directory, 'ndi'), { recursive: true });
  const before = official.spoutSourceInventory(directory);
  expect(() => plugins.derive(inputs, binary)).toThrow(/owner mismatch/);
  expect(() => plugins.origin(inputs, runtime)).toThrow(/owner mismatch/);
  expect(official.spoutSourceInventory(directory)).toEqual(before);
});

test('requires NDI patch provenance and compiles only the owned derived NDI tree', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  expect(receipt.origin.ndiPatchSha256).toBe(plugins.derive(inputs, binary, false).ndiPatchSha256);
  delete receipt.origin.ndiPatchSha256;
  put(marker, JSON.stringify(receipt));
  const before = fs.readFileSync(marker);
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/provenance mismatch/);
  expect(fs.readFileSync(marker)).toEqual(before);
  const recipe = fs.readFileSync(path.join(__dirname, '../native/obs-bridge/official/plugins-build.cmake'), 'utf8');
  /* eslint-disable no-template-curly-in-string -- literal CMake variables */
  expect(recipe).toContain('set(ndi_source "${CMAKE_BINARY_DIR}/official-plugin-sources/ndi")');
  expect(recipe).not.toContain('${OBS_OFFICIAL_INPUTS_DIR}/ndi-source');
  expect(recipe).toContain('add_dependencies(obs_official_${plugin} obs_official_plugin_inputs)');
  /* eslint-enable no-template-curly-in-string */
});

test('forces Windows types before ShellExecute declarations only for NDI', () => {
  const recipe = fs.readFileSync(path.join(__dirname, '../native/obs-bridge/official/plugins-build.cmake'), 'utf8');
  expect(recipe).toContain('target_compile_options(obs_official_ndi PRIVATE /EHsc /FIwindows.h /FIshellapi.h)');
  expect(recipe.match(/\/FI[^\s)]+/g)).toEqual(['/FIwindows.h', '/FIshellapi.h']);
  /* eslint-disable no-template-curly-in-string -- literal CMake variables */
  expect(recipe).toContain('target_compile_definitions(obs_official_${plugin} PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)');
  /* eslint-enable no-template-curly-in-string */
});

test('rejects stale recipe provenance without repairing the prepared runtime or derived sources', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  expect(receipt.origin.recipeSha256).toBe(digest(fs.readFileSync(path.join(__dirname, '../native/obs-bridge/official/plugins-build.cmake'))));
  receipt.origin.recipeSha256 = digest(Buffer.from('previous recipe without ShellExecute headers'));
  put(marker, JSON.stringify(receipt));
  const runtimeBefore = official.spoutSourceInventory(runtime);
  const derivedBefore = official.spoutSourceInventory(path.join(binary, 'official-plugin-sources'));
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/provenance mismatch/);
  expect(official.spoutSourceInventory(runtime)).toEqual(runtimeBefore);
  expect(official.spoutSourceInventory(path.join(binary, 'official-plugin-sources'))).toEqual(derivedBefore);
});

test('rejects missing derived sources without creating them during verification', () => {
  fs.rmSync(path.join(binary, 'official-plugin-sources'), { recursive: true });
  expect(() => plugins.origin(inputs, runtime)).toThrow(/derived source missing/);
  expect(fs.existsSync(path.join(binary, 'official-plugin-sources'))).toBe(false);
});
test('records complete plain-array receipts and requires compiled plugins for deployment', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  expect(Array.isArray(receipt.files)).toBe(true);
  expect(receipt.releaseReady).toBe(false);
  expect(plugins.verify(inputs, runtime, { prepared: true }).length).toBeGreaterThan(0);
  expect(() => plugins.verify(inputs, runtime)).toThrow(/not been compiled/);
  put(path.join(runtime, receipt.files[0].path), 'tampered');
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/asset mismatch/);
});
test('rejects modified source, SDK and pthread provenance', () => {
  plugins.prepare(inputs, runtime);
  put(path.join(inputs, 'sdk/include/obs.h'), 'tampered');
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/provenance mismatch/);
  put(path.join(inputs, 'ndi-source/untracked'), 'unexpected');
  expect(() => plugins.verifySources(inputs)).toThrow(/inventory/);
});

test('rejects altered pthread import library without regenerating it', () => {
  put(path.join(inputs, 'plugin-pthread/w32-pthreads.lib'), 'tampered');
  expect(() => plugins.origin(inputs, runtime)).toThrow(/pthread import.*mismatch/);
});

test.each([false, true])('actual record CLI publishes verify before re-entry (stale verifier: %s)', stale => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  if (stale) {
    const receipt = JSON.parse(fs.readFileSync(marker));
    receipt.origin.verifierSha256 = digest(Buffer.from('previous CLI verifier'));
    put(marker, JSON.stringify(receipt));
  }
  const before = official.spoutSourceInventory(runtime);
  const sourcesBefore = official.spoutSourceInventory(inputs);
  const bytes = pluginPe();
  for (const plugin of pins.plugins) put(path.join(binary, `official-plugins/${plugin.module}.dll`), bytes);

  // Jest mocks do not cross process boundaries. Reuse the lightweight checkout
  // fixture without acquiring repositories; keep plugin verify/record and PE
  // validation real. The base-runtime stub performs the same lazy require as
  // verifyOfficialRuntime, so it observes the cached, executing MAIN module.
  const preload = path.join(base, 'cli-preload.cjs');
  put(preload, `
const pins = ${JSON.stringify(pins)};
require('node:child_process').execFileSync = ${execFileSync.getMockImplementation().toString()};
const official = require(${JSON.stringify(require.resolve('./obs-bridge-official'))});
let calls = 0;
official.verifyOfficialRuntime = (inputs, tree, options) => {
  calls++;
  return require(${JSON.stringify(require.resolve('./obs-bridge-plugins'))}).verify(inputs, tree, options);
};
process.on('exit', () => console.log(JSON.stringify({ calls })));
`);
  const { spawnSync } = jest.requireActual('node:child_process');
  const result = spawnSync(process.execPath, ['--require', preload, require.resolve('./obs-bridge-plugins'), 'record', inputs, runtime],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(JSON.parse(result.stdout.trim())).toEqual({ calls: stale ? 1 : 3 });
  if (stale) {
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Official plugins: provenance mismatch');
    expect(official.spoutSourceInventory(runtime)).toEqual(before);
  } else {
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(marker)).compiled).toEqual(pins.plugins.map(plugin => ({
      module: plugin.module, path: `obs-plugins/64bit/${plugin.module}.dll`, bytes: bytes.length, sha256: digest(bytes),
    })));
    for (const plugin of pins.plugins) expect(fs.readFileSync(path.join(runtime, `obs-plugins/64bit/${plugin.module}.dll`))).toEqual(bytes);
    expect(() => plugins.verify(inputs, runtime)).not.toThrow();
  }
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
  expect(official.spoutSourceInventory(inputs)).toEqual(sourcesBefore);
});

test('verified identical compiled plugins are a read-only no-op', () => {
  recordedPlugins();
  const before = official.spoutSourceInventory(runtime);
  official.verifyOfficialRuntime.mockClear();
  const pe = jest.spyOn(official, 'normalizePe');
  const mutations = ['cpSync', 'copyFileSync', 'writeFileSync', 'renameSync', 'mkdirSync', 'rmSync'].map(name => jest.spyOn(fs, name));
  plugins.record(inputs, runtime);
  expect(official.verifyOfficialRuntime.mock.calls).toEqual([[inputs, runtime, { prepared: true, checkBuild: false }]]);
  expect(pe).toHaveBeenCalledTimes(pins.plugins.length);
  for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
  expect(official.spoutSourceInventory(runtime)).toEqual(before);
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
});

test.each(['installed DLL', 'installed source asset', 'stale provenance'])(
  'rejects %s before identical compiled no-op', tamper => {
    recordedPlugins();
    const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
    const receipt = JSON.parse(fs.readFileSync(marker));
    if (tamper === 'stale provenance') {
      receipt.origin.verifierSha256 = digest(Buffer.from('previous verifier'));
      put(marker, JSON.stringify(receipt));
    } else {
      put(path.join(runtime, tamper === 'installed DLL' ? receipt.compiled[0].path : receipt.files[0].path), 'tampered');
    }
    const before = official.spoutSourceInventory(runtime);
    const pe = jest.spyOn(official, 'normalizePe');
    const mutations = ['cpSync', 'copyFileSync', 'writeFileSync', 'renameSync'].map(name => jest.spyOn(fs, name));
    expect(() => plugins.record(inputs, runtime)).toThrow(tamper === 'stale provenance' ? /provenance mismatch/ : /installed asset mismatch/);
    expect(pe).not.toHaveBeenCalled();
    for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
    expect(official.spoutSourceInventory(runtime)).toEqual(before);
  });

test.each(['stage', 'previous'])('rejects incomplete %s deployment before identical compiled no-op', suffix => {
  recordedPlugins();
  fs.mkdirSync(`${runtime}.plugins-deploy.${suffix}`);
  official.verifyOfficialRuntime.mockClear();
  const pe = jest.spyOn(official, 'normalizePe');
  const copy = jest.spyOn(fs, 'cpSync');
  expect(() => plugins.record(inputs, runtime)).toThrow(/incomplete plugin deployment preserved/);
  expect(official.verifyOfficialRuntime).toHaveBeenCalledWith(inputs, runtime, { prepared: true, checkBuild: false });
  expect(pe).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  expect(fs.existsSync(`${runtime}.plugins-deploy.${suffix}`)).toBe(true);
});

test('rejects invalid built PE before copying a verified runtime', () => {
  recordedPlugins();
  put(path.join(binary, `official-plugins/${pins.plugins[0].module}.dll`), 'invalid PE');
  const before = official.spoutSourceInventory(runtime);
  const copy = jest.spyOn(fs, 'cpSync');
  expect(() => plugins.record(inputs, runtime)).toThrow();
  expect(copy).not.toHaveBeenCalled();
  expect(official.spoutSourceInventory(runtime)).toEqual(before);
});

test('changed compiled DLL still deploys through the verified transaction', () => {
  const bytes = recordedPlugins();
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  const plugin = pins.plugins[0];
  put(path.join(binary, `official-plugins/${plugin.module}.dll`), changed);
  official.verifyOfficialRuntime.mockClear();
  const copy = jest.spyOn(fs, 'cpSync');
  const write = jest.spyOn(fs, 'writeFileSync');
  const rename = jest.spyOn(fs, 'renameSync');
  plugins.record(inputs, runtime);
  expect(copy).toHaveBeenCalledWith(runtime, `${runtime}.plugins-deploy.stage`, { recursive: true });
  expect(write).toHaveBeenCalledTimes(1);
  expect(rename.mock.calls).toEqual([
    [runtime, `${runtime}.plugins-deploy.previous`],
    [`${runtime}.plugins-deploy.stage`, runtime],
  ]);
  expect(official.verifyOfficialRuntime.mock.calls).toEqual([
    [inputs, runtime, { prepared: true, checkBuild: false }],
    [inputs, `${runtime}.plugins-deploy.stage`],
    [inputs, runtime, { prepared: true, checkBuild: false }],
  ]);
  expect(fs.readFileSync(path.join(runtime, `obs-plugins/64bit/${plugin.module}.dll`))).toEqual(changed);
  expect(() => plugins.verify(inputs, runtime)).not.toThrow();
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
});

test('preserves old runtime when plugin deployment stage validation fails', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const original = fs.readFileSync(marker);
  for (const plugin of pins.plugins) put(path.join(binary, `official-plugins/${plugin.module}.dll`), 'fixture PE');
  const pe = jest.spyOn(official, 'normalizePe').mockImplementation(() => {});
  const verify = jest.spyOn(official, 'verifyOfficialRuntime').mockImplementation((_inputs, tree) => {
    if (tree !== runtime) throw new Error('stage verification failed');
  });
  try {
    expect(() => plugins.record(inputs, runtime)).toThrow(/stage verification failed/);
    expect(fs.readFileSync(marker)).toEqual(original);
    expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(true);
    expect(fs.existsSync(path.join(runtime, 'obs-plugins/64bit/obs-ndi.dll'))).toBe(false);
  } finally {
    pe.mockRestore();
    verify.mockRestore();
  }
});

