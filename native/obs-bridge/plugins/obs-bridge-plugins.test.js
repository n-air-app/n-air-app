const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));
const { execFileSync } = require('node:child_process');
const official = require('../official/obs-bridge-official');
const plugins = require('./obs-bridge-plugins');
const pins = plugins.pins();
const ndiPatch = require('./ndi/safety.patch.json');
const ndiProvider = require('./ndi/plugin.cjs');
const motionProvider = require('./motion/plugin.cjs');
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
  // Plugin provenance/assets and PE validation remain real. Whole-runtime
  // verification must never be part of development plugin recording.
  jest.spyOn(official, 'verifyOfficialRuntime').mockImplementation(() => { throw new Error('unexpected whole-runtime verification'); });
  plugins.record(inputs, runtime);
  return bytes;
}
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-plugin-unit-'));
  inputs = path.join(base, 'inputs');
  binary = path.join(base, 'build');
  runtime = path.join(binary, 'official-runtime');
  const patch = require('./motion/stock.patch.json');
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
  put(path.join(inputs, 'plugin-pthread.receipt.json'), JSON.stringify(pthreadFiles));
  put(path.join(inputs, 'official-original/bin/64bit/w32-pthreads.dll'), 'pthread');
  plugins.writePthreadReceipt(inputs);
  put(path.join(runtime, 'bin/64bit/obs.dll'), 'official');
  put(path.join(runtime, 'bin/64bit/w32-pthreads.dll'), 'pthread');
  put(path.join(binary, 'obs-official-build-owner.txt'), digest(fs.readFileSync(path.join(__dirname, '../official/obs-official-inputs.json'))));
  plugins.derive(inputs, binary);
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

test.each(['plugins-parent', 'ndi-source', 'motion-source'].flatMap(name =>
  ['external gitdir', 'alternates'].map(mode => [name, mode])))('plugin verification rejects %s %s before its Git commands', (name, mode) => {
  plugins.prepare(inputs, runtime);
  const directory = path.join(inputs, name);
  const receiptPath = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const before = fs.readFileSync(receiptPath);
  if (mode === 'external gitdir') put(path.join(directory, '.git'), `gitdir: ${path.join(base, 'external.git')}\n`);
  else {
    put(path.join(directory, '.git/config'), '[core]\n');
    put(path.join(directory, '.git/objects/info/alternates'), path.join(base, 'external-objects'));
  }
  execFileSync.mockClear();
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/outside owned source|Shared Git metadata/);
  expect(execFileSync.mock.calls.filter(([, args]) => args[1] === directory)).toEqual([]);
  expect(fs.readFileSync(receiptPath)).toEqual(before);
});

test.each(['ndi', 'motion'])('accepts %s source receipts without build-only manifest fields', name => {
  const receiptPath = path.join(inputs, `${name}-source.receipt.json`);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  delete receipt.source.schema;
  delete receipt.source.target;
  put(receiptPath, JSON.stringify(receipt));

  expect(() => plugins.derive(inputs, binary, false)).not.toThrow();
});

test('rejects plugin source receipts with a different source revision', () => {
  const receiptPath = path.join(inputs, 'ndi-source.receipt.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  receipt.source.revision = '0'.repeat(40);
  put(receiptPath, JSON.stringify(receipt));

  expect(() => plugins.derive(inputs, binary, false)).toThrow(/Plugin source receipt mismatch: ndi/);
});

test.each(['external gitdir', 'junction'])('acquisition rejects %s before persisting submodule config or receipt', mode => {
  const directory = path.join(inputs, 'ndi-source');
  const stage = `${directory}.stage`;
  fs.rmSync(directory, { recursive: true });
  fs.unlinkSync(`${directory}.receipt.json`);
  execFileSync.mockImplementation((_program, args) => {
    if (args[0] === 'init') {
      put(path.join(stage, '.git/config'), '[core]\n');
      return '';
    }
    if (args.includes('update')) {
      if (mode === 'external gitdir') {
        put(path.join(stage, 'module/.git'), `gitdir: ${path.join(base, 'external.git')}\n`);
      } else fs.symlinkSync(binary, path.join(stage, 'linked'), 'junction');
    }
    return '';
  });
  expect(() => plugins.acquire(inputs)).toThrow(/outside owned source|reparse|symlink|linked inventory/i);
  const commands = execFileSync.mock.calls.map(([, args]) => args);
  const configIndex = commands.findIndex(args => args.includes('config') && args.includes('core.symlinks'));
  const checkoutIndex = commands.findIndex(args => args.includes('checkout'));
  expect(configIndex).toBeGreaterThanOrEqual(0);
  expect(configIndex).toBeLessThan(checkoutIndex);
  expect(commands.find(args => args.includes('update'))).toContain('core.symlinks=false');
  expect(commands.some(args => args.includes('git config --local core.symlinks false'))).toBe(false);
  expect(fs.existsSync(stage)).toBe(true);
  expect(fs.existsSync(directory)).toBe(false);
  expect(fs.existsSync(`${directory}.receipt.json`)).toBe(false);
});

test('patches only owned derived motion sources and keeps acquisition unchanged', () => {
  const patch = motionProvider.patches(inputs)[0];
  expect(patch.bytes.toString()).toContain('obs_sceneitem_visible(item_a)');
  expect(fs.readFileSync(path.join(inputs, 'motion-source', patch.file), 'utf8')).toContain('item_a->user_visible');
  put(path.join(binary, 'official-plugin-sources/motion/source/extra'), 'unexpected');
  expect(() => plugins.derive(inputs, binary)).toThrow(/derived motion.*mismatch/);
});

test('derives deterministic NDI safety fixes without altering acquired source or receipts', () => {
  const before = official.spoutSourceInventory(path.join(inputs, 'ndi-source'));
  const receipt = fs.readFileSync(path.join(inputs, 'ndi-source.receipt.json'));
  const owners = plugins.derive(inputs, binary, false);
  const owner = owners.find(entry => entry.plugin === 'ndi');
  expect(owner.schema).toBe(1);
  expect(owner.patchSha256).toBe(digest(fs.readFileSync(path.join(__dirname, 'ndi/safety.patch.json'))));
  for (const patch of ndiProvider.patches(inputs)) {
    const derived = fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/source', patch.file));
    expect(derived).toEqual(patch.bytes);
    expect(owner.files.find(entry => entry.path === patch.file).sha256).toBe(digest(derived));
  }
  const source = fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/source/src/obs-ndi-source.cpp'), 'utf8');
  expect(source).toContain('new (std::nothrow) ndi_source_t{}');
  expect(source).toContain('delete s;');
  expect(source).toContain('std::atomic<bool> running{false}');
  expect(source).toContain('s->running.exchange(false)');
  expect(source).toContain('if (pthread_create(');
  expect(source).toContain('config.ndi_receiver_name = s->config.ndi_receiver_name;');
  expect(source).toContain('config.tally = s->config.tally;');
  expect(source.match(/std::lock_guard<std::mutex> lock\(s->config_mutex\);/g)).toHaveLength(6);
  expect(source).not.toMatch(/bzalloc|bfree|semi-atomic|bool running;|if \(!s->running\)/);
  expect(fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/source/src/obs-ndi-output.cpp'), 'utf8')).toContain('delete[] o->conv_buffer;');
  expect(fs.readFileSync(path.join(binary, 'official-plugin-sources/ndi/source/lib/ndi/header.h'), 'utf8')).toBe('unchanged NDI header');
  expect(official.spoutSourceInventory(path.join(inputs, 'ndi-source'))).toEqual(before);
  expect(fs.readFileSync(path.join(inputs, 'ndi-source.receipt.json'))).toEqual(receipt);
  expect(plugins.derive(inputs, binary, false)).toEqual(owners);
});

test.each(ndiPatch.files.flatMap(patch => patch.replacements.map((replacement, index) => [patch.file, index, replacement])))(
  'rejects missing, repeated or already patched NDI preimage %s #%i', (file, _index, replacement) => {
    const source = path.join(inputs, 'ndi-source', file);
    const original = fs.readFileSync(source, 'utf8');
    const check = () => ndiProvider.patches(inputs);
    for (const value of ['', replacement.before + replacement.before, replacement.after]) {
      put(source, original.replace(replacement.before, value));
      expect(check).toThrow(/NDI patch preimage mismatch/);
    }
  });

test.each(['src/obs-ndi-source.cpp', 'src/obs-ndi-output.cpp', 'lib/ndi/header.h', 'extra'])(
  'rejects modified or extra owned NDI file %s', file => {
    put(path.join(binary, 'official-plugin-sources/ndi/source', file), 'tampered');
    expect(() => plugins.derive(inputs, binary)).toThrow(/derived ndi.*mismatch/);
  });

test('rejects stale provider owner without rewriting it or the derived tree', () => {
  const directory = path.join(binary, 'official-plugin-sources', 'ndi');
  const marker = path.join(directory, 'owner.json');
  const owner = JSON.parse(fs.readFileSync(marker));
  owner.schema = 0;
  put(marker, JSON.stringify(owner));
  const before = official.spoutSourceInventory(path.join(binary, 'official-plugin-sources'));
  expect(() => plugins.derive(inputs, binary)).toThrow(/owner mismatch/);
  expect(() => plugins.origin(inputs, runtime)).toThrow(/owner mismatch/);
  expect(official.spoutSourceInventory(path.join(binary, 'official-plugin-sources'))).toEqual(before);
});

test('requires NDI patch provenance and compiles only the owned derived NDI tree', () => {
  expect(plugins.compiledPlugins().map(({ name, module, destination }) => ({ name, module, destination }))).toEqual([
    { name: 'ndi', module: 'obs-ndi', destination: 'obs-plugins/64bit/obs-ndi.dll' },
    { name: 'motion', module: 'motion-transition', destination: 'obs-plugins/64bit/motion-transition.dll' },
  ]);
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  expect(receipt.origin.patches).toContainEqual({
    name: 'ndi', sha256: digest(fs.readFileSync(path.join(__dirname, 'ndi/safety.patch.json'))),
  });
  receipt.origin.patches = receipt.origin.patches.filter(patch => patch.name !== 'ndi');
  put(marker, JSON.stringify(receipt));
  const before = fs.readFileSync(marker);
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/provenance mismatch/);
  expect(fs.readFileSync(marker)).toEqual(before);
  const recipe = fs.readFileSync(path.join(__dirname, 'ndi/build.cmake'), 'utf8');
  /* eslint-disable no-template-curly-in-string -- literal CMake variables */
  expect(recipe).toContain('add_library(${ndi_target} MODULE ${ndi_units})');
  expect(recipe).toContain('target_compile_options(${ndi_target} PRIVATE /EHsc /FIwindows.h /FIshellapi.h)');
  expect(fs.readFileSync(path.join(__dirname, 'motion/build.cmake'), 'utf8'))
    .toContain('add_library(${motion_target} MODULE ${motion_units})');
  expect(fs.readFileSync(path.join(__dirname, 'common/plugin-build-common.cmake'), 'utf8'))
    .toContain('official-plugin-sources/${plugin}/source/${unit}');
  expect(recipe).toContain('official-plugin-sources/ndi/source');
  expect(fs.readFileSync(path.join(__dirname, 'plugins-build.cmake'), 'utf8'))
    .toContain('set(inputs_file "${plugin_directory}/inputs.json")');
  expect(fs.readFileSync(path.join(__dirname, 'plugins-build.cmake'), 'utf8'))
    .toContain('include("${build_definition}")');
  /* eslint-enable no-template-curly-in-string */
});

test('forces Windows types before ShellExecute declarations only for NDI', () => {
  const recipe = fs.readFileSync(path.join(__dirname, 'ndi/build.cmake'), 'utf8');
  /* eslint-disable no-template-curly-in-string -- literal CMake variables */
  expect(recipe).toContain('target_compile_options(${ndi_target} PRIVATE /EHsc /FIwindows.h /FIshellapi.h)');
  expect(recipe.match(/\/FI[^\s)]+/g)).toEqual(['/FIwindows.h', '/FIshellapi.h']);
  expect(fs.readFileSync(path.join(__dirname, 'common/plugin-build-common.cmake'), 'utf8'))
    .toContain('target_compile_definitions(${target} PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)');
  /* eslint-enable no-template-curly-in-string */
});

test('rejects stale recipe provenance without repairing the prepared runtime or derived sources', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  const buildFiles = ['plugins-build.cmake', 'common/plugin-build-common.cmake', 'ndi/build.cmake', 'motion/build.cmake'];
  const recipe = buildFiles.map(file => ({
    path: file, sha256: digest(fs.readFileSync(path.join(__dirname, file))),
  }));
  expect(receipt.origin.recipeSha256).toBe(digest(Buffer.from(JSON.stringify(recipe))));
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

test('Node pthread receipts bind their generator and reject changes without rewriting', () => {
  const original = path.join(inputs, 'official-original/bin/64bit/w32-pthreads.dll');
  put(original, 'pthread');
  const marker = path.join(inputs, 'plugin-pthread.origin.json');
  const old = JSON.parse(fs.readFileSync(marker));
  delete old.generation;
  delete old.generatorRecipe;
  put(marker, JSON.stringify(old));
  const legacy = fs.readFileSync(marker);
  expect(() => plugins.origin(inputs, runtime)).toThrow(/unknown pthread generation/);
  expect(() => plugins.writePthreadReceipt(inputs)).toThrow(/pthread receipt mismatch/);
  expect(fs.readFileSync(marker)).toEqual(legacy);
  fs.unlinkSync(marker);
  plugins.writePthreadReceipt(inputs);
  const receipt = JSON.parse(fs.readFileSync(marker));
  const common = require('../scripts/obs-bridge-setup-common.cjs');
  expect(receipt.generation).toBe('node-v1');
  expect(receipt.generatorRecipe).toEqual(common.recipe('pthread'));
  expect(receipt.generatorSha256).toBe(receipt.generatorRecipe.files[0].sha256);
  expect(plugins.origin(inputs, runtime).generation).toBe('node-v1');
  receipt.generatorRecipe.files[1].sha256 = '0'.repeat(64);
  put(marker, JSON.stringify(receipt));
  expect(() => plugins.origin(inputs, runtime)).toThrow(/recipe mismatch/);
});

test.each([undefined, 'node-verifier-v1', 'unknown'])('rejects old plugin generation %s without rewriting', generation => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const receipt = JSON.parse(fs.readFileSync(marker));
  expect(receipt.origin.generation).toBe('node-v1');
  if (generation === undefined) delete receipt.origin.generation;
  else receipt.origin.generation = generation;
  put(marker, JSON.stringify(receipt));
  const before = official.spoutSourceInventory(runtime);
  expect(() => plugins.verify(inputs, runtime, { prepared: true })).toThrow(/provenance mismatch/);
  expect(official.spoutSourceInventory(runtime)).toEqual(before);
});

test('rejects removed pthread receipt CLI without authoring a receipt', () => {
  const source = fs.readFileSync(require.resolve('./obs-bridge-plugins'), 'utf8');
  const module = {};
  const writePthreadReceipt = jest.fn();
  expect(() => require('node:vm').runInNewContext(source.slice(source.indexOf('if (require.main === module)')), {
    require: { main: module }, module, path, writePthreadReceipt,
    process: { argv: ['node', 'helper', 'pthread-receipt', inputs] },
    fail: message => { throw new Error(message); },
  })).toThrow(/invalid arguments/);
  expect(writePthreadReceipt).not.toHaveBeenCalled();
});

test.each([false, true])('actual record CLI uses plugin-only verification (stale verifier: %s)', stale => {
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
  // validation real and reject whole-runtime verification/copy/swap calls.
  const preload = path.join(base, 'cli-preload.cjs');
  put(preload, `
const pins = ${JSON.stringify(pins)};
require('node:child_process').execFileSync = ${execFileSync.getMockImplementation().toString()};
const official = require(${JSON.stringify(require.resolve('../official/obs-bridge-official'))});
let calls = 0;
official.verifyOfficialRuntime = () => {
  calls++;
  throw new Error('unexpected whole-runtime verification');
};
const fs = require('node:fs');
const mutations = { cpSync: 0, renameSync: 0 };
for (const name of Object.keys(mutations)) fs[name] = () => {
  mutations[name]++;
  throw new Error('unexpected runtime copy/swap');
};
process.on('exit', () => console.log(JSON.stringify({ calls, ...mutations })));
`);
  const { spawnSync } = jest.requireActual('node:child_process');
  const result = spawnSync(process.execPath, ['--require', preload, require.resolve('./obs-bridge-plugins'), 'record', inputs, runtime],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(JSON.parse(result.stdout.trim())).toEqual({ calls: 0, cpSync: 0, renameSync: 0 });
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
  const inventory = jest.spyOn(official, 'spoutSourceInventory');
  const mutations = ['cpSync', 'copyFileSync', 'writeFileSync', 'renameSync', 'mkdirSync', 'rmSync'].map(name => jest.spyOn(fs, name));
  plugins.record(inputs, runtime);
  expect(official.verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(inventory.mock.calls.filter(([directory]) => directory === path.join(inputs, 'sdk'))).toHaveLength(1);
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
  expect(official.verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(pe).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  expect(fs.existsSync(`${runtime}.plugins-deploy.${suffix}`)).toBe(true);
});

test('validates all built PEs before copying changed DLLs', () => {
  recordedPlugins();
  const changed = pluginPe();
  changed[changed.length - 1] ^= 1;
  put(path.join(binary, `official-plugins/${pins.plugins[0].module}.dll`), changed);
  put(path.join(binary, `official-plugins/${pins.plugins[1].module}.dll`), 'invalid PE');
  const before = official.spoutSourceInventory(runtime);
  const mutations = ['cpSync', 'copyFileSync', 'writeFileSync', 'renameSync', 'mkdirSync'].map(name => jest.spyOn(fs, name));
  expect(() => plugins.record(inputs, runtime)).toThrow();
  for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
  expect(official.spoutSourceInventory(runtime)).toEqual(before);
});

test('copies only changed DLLs and writes the receipt once without repeated verification', () => {
  const bytes = recordedPlugins();
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  const plugin = pins.plugins[0];
  put(path.join(binary, `official-plugins/${plugin.module}.dll`), changed);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const originBefore = JSON.parse(fs.readFileSync(marker)).origin;
  official.verifyOfficialRuntime.mockClear();
  const copy = jest.spyOn(fs, 'cpSync');
  const copyFile = jest.spyOn(fs, 'copyFileSync');
  const write = jest.spyOn(fs, 'writeFileSync');
  const rename = jest.spyOn(fs, 'renameSync');
  const pe = jest.spyOn(official, 'normalizePe');
  const inventory = jest.spyOn(official, 'spoutSourceInventory');
  plugins.record(inputs, runtime);
  expect(copy).not.toHaveBeenCalled();
  expect(copyFile.mock.calls).toEqual([[
    path.join(binary, `official-plugins/${plugin.module}.dll`),
    path.join(runtime, `obs-plugins/64bit/${plugin.module}.dll`),
  ]]);
  expect(pe).toHaveBeenCalledTimes(pins.plugins.length);
  expect(Math.max(...pe.mock.invocationCallOrder)).toBeLessThan(copyFile.mock.invocationCallOrder[0]);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0]).toBe(marker);
  expect(write.mock.invocationCallOrder[0]).toBeGreaterThan(copyFile.mock.invocationCallOrder[0]);
  expect(rename).not.toHaveBeenCalled();
  expect(official.verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(inventory.mock.calls.filter(([directory]) => directory === path.join(inputs, 'sdk'))).toHaveLength(1);
  expect(JSON.parse(fs.readFileSync(marker)).origin).toEqual(originBefore);
  expect(fs.readFileSync(path.join(runtime, `obs-plugins/64bit/${plugin.module}.dll`))).toEqual(changed);
  expect(() => plugins.verify(inputs, runtime)).not.toThrow();
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
});

test.each(['size', 'digest'])('rejects copied DLL %s mismatch before another copy or receipt write', mismatch => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const original = fs.readFileSync(marker);
  const bytes = pluginPe();
  for (const plugin of pins.plugins) put(path.join(binary, `official-plugins/${plugin.module}.dll`), bytes);
  const corrupted = mismatch === 'size' ? bytes.subarray(1) : Buffer.from(bytes);
  if (mismatch === 'digest') corrupted[corrupted.length - 1] ^= 1;
  const writeFile = fs.writeFileSync;
  const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation((_source, target) => writeFile(target, corrupted));
  const write = jest.spyOn(fs, 'writeFileSync');
  expect(() => plugins.record(inputs, runtime)).toThrow(/copied plugin mismatch/);
  expect(copy).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
  expect(fs.readFileSync(marker)).toEqual(original);
  expect(fs.existsSync(path.join(runtime, `obs-plugins/64bit/${pins.plugins[1].module}.dll`))).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
});

test('does not advance the receipt or create a stage tree when a DLL copy fails', () => {
  plugins.prepare(inputs, runtime);
  const marker = path.join(runtime, 'bin/64bit/plugins-provenance.json');
  const original = fs.readFileSync(marker);
  const bytes = pluginPe();
  for (const plugin of pins.plugins) put(path.join(binary, `official-plugins/${plugin.module}.dll`), bytes);
  const copyFile = fs.copyFileSync;
  const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation((source, target) => {
    if (source === path.join(binary, `official-plugins/${pins.plugins[1].module}.dll`)) throw new Error('DLL copy failed');
    copyFile(source, target);
  });
  const write = jest.spyOn(fs, 'writeFileSync');
  const wholeCopy = jest.spyOn(fs, 'cpSync');
  const rename = jest.spyOn(fs, 'renameSync');
  const verify = jest.spyOn(official, 'verifyOfficialRuntime');
  expect(() => plugins.record(inputs, runtime)).toThrow(/DLL copy failed/);
  expect(copy).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
  expect(wholeCopy).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(fs.readFileSync(marker)).toEqual(original);
  expect(fs.existsSync(`${runtime}.plugins-deploy.stage`)).toBe(false);
  expect(fs.existsSync(`${runtime}.plugins-deploy.previous`)).toBe(false);
  expect(fs.readFileSync(path.join(runtime, `obs-plugins/64bit/${pins.plugins[0].module}.dll`))).toEqual(bytes);
  expect(fs.existsSync(path.join(runtime, `obs-plugins/64bit/${pins.plugins[1].module}.dll`))).toBe(false);
});

describe('plugin deployment aggregation', () => {
  let deploymentDirectory;
  let deploymentRuntime;

  beforeEach(() => {
    deploymentDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-plugin-deploy-'));
    deploymentRuntime = path.join(deploymentDirectory, 'runtime');
    fs.mkdirSync(deploymentRuntime);
  });

  afterEach(() => fs.rmSync(deploymentDirectory, { recursive: true, force: true }));

  test('validates every provider plan before copying and records after the copy', () => {
    const source = path.join(deploymentDirectory, 'plugin.dll');
    const destination = path.join(deploymentRuntime, 'obs-plugins', '64bit', 'plugin.dll');
    const bytes = Buffer.from('built plugin');
    put(source, bytes);
    const record = jest.fn(() => expect(fs.readFileSync(destination)).toEqual(bytes));

    plugins.applyPlans(deploymentRuntime, [{
      plan: [{ pin: { size: bytes.length, sha256: digest(bytes) }, source, destination }],
      reserved: [],
      record,
    }]);

    expect(fs.readFileSync(destination)).toEqual(bytes);
    expect(record).toHaveBeenCalledTimes(1);
  });

  test('rejects cross-provider destination collisions before copying or recording', () => {
    const sourceA = path.join(deploymentDirectory, 'a.dll');
    const sourceB = path.join(deploymentDirectory, 'b.dll');
    const destination = path.join(deploymentRuntime, 'obs-plugins', '64bit', 'plugin.dll');
    const bytesA = Buffer.from('plugin a');
    const bytesB = Buffer.from('plugin b');
    put(sourceA, bytesA);
    put(sourceB, bytesB);
    const recordA = jest.fn();
    const recordB = jest.fn();
    const deployment = (source, bytes, record) => ({
      plan: [{ pin: { size: bytes.length, sha256: digest(bytes) }, source, destination }],
      reserved: [],
      record,
    });

    expect(() => plugins.applyPlans(deploymentRuntime, [
      deployment(sourceA, bytesA, recordA),
      deployment(sourceB, bytesB, recordB),
    ])).toThrow(/Duplicate deploy destination/);

    expect(fs.existsSync(destination)).toBe(false);
    expect(recordA).not.toHaveBeenCalled();
    expect(recordB).not.toHaveBeenCalled();
  });

  test('protects paths reserved by a provider without integration-level names', () => {
    const source = path.join(deploymentDirectory, 'provider.dll');
    const destination = path.join(deploymentRuntime, 'bin', '64bit', 'provider-provenance.json');
    const bytes = Buffer.from('provider asset');
    put(source, bytes);
    const record = jest.fn();

    expect(() => plugins.applyPlans(deploymentRuntime, [
      { plan: [], reserved: ['bin/64bit/provider-provenance.json'], record: jest.fn() },
      { plan: [{ pin: { size: bytes.length, sha256: digest(bytes) }, source, destination }], reserved: [], record },
    ])).toThrow(/Duplicate deploy destination/);

    expect(fs.existsSync(destination)).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });

  test('source providers reserve their compiled DLLs without source-specific integration logic', () => {
    const providers = plugins.readRegistry().plugins.filter(plugin => plugin.provider)
      .map(plugin => require(path.join(__dirname, plugin.provider)))
      .filter(provider => typeof provider.inputs === 'function');

    for (const provider of providers) {
      const deployment = provider.prepare({ inputsDirectory: deploymentDirectory }, {
        runtime: deploymentRuntime,
        includeStock: false,
      });

      expect(deployment.plan).toEqual([]);
      expect(deployment.reserved).toEqual([
        `obs-plugins/64bit/${provider.inputs().module}.dll`,
      ]);
    }
  });
});

describe('plugin deployment registry', () => {
  const pinnedPlugin = () => ({
    schema: 1,
    plugins: [{
      name: 'external-plugin',
      files: [{
        file: 'external-plugin.dll',
        url: 'https://example.com/releases/external-plugin.dll',
        bytes: 42,
        sha256: 'a'.repeat(64),
        destination: 'obs-plugins/64bit/external-plugin.dll',
      }],
    }],
  });

  test('keeps NDI and Motion provider-owned without duplicating build details', () => {
    const registered = plugins.readRegistry().plugins.filter(entry => ['ndi', 'motion'].includes(entry.name));
    expect(registered.map(({ name, provider }) => ({ name, provider }))).toEqual([
      { name: 'ndi', provider: 'ndi/plugin.cjs' },
      { name: 'motion', provider: 'motion/plugin.cjs' },
    ]);
    for (const entry of registered) {
      expect(entry).not.toHaveProperty('inputs');
      expect(entry).not.toHaveProperty('implementation');
      expect(entry).not.toHaveProperty('buildDefinition');
      expect(entry).not.toHaveProperty('compiled');
    }
  });

  test('every allowlisted provider implements the shared prepare contract', () => {
    for (const { provider } of plugins.readRegistry().plugins.filter(entry => entry.provider)) {
      expect(typeof require(path.join(__dirname, provider)).prepare).toBe('function');
    }
  });

  test('rejects build details duplicated in the integration registry', () => {
    const registry = plugins.readRegistry();
    registry.plugins.find(entry => entry.name === 'ndi').compiled = {
      target: 'obs_official_ndi',
      module: 'obs-ndi',
      destination: 'obs-plugins/64bit/obs-ndi.dll',
    };
    expect(() => plugins.validateRegistry(registry)).toThrow(/owned by its provider/);
  });

  test('rejects provider paths outside their plugin directory', () => {
    const registry = plugins.readRegistry();
    registry.plugins.find(entry => entry.name === 'ndi').provider = 'motion/plugin.cjs';
    expect(() => plugins.validateRegistry(registry)).toThrow(/plugin provider/);
  });

  test('exposes pinned URL assets for setup acquisition', () => {
    expect(plugins.downloadSpecs(plugins.validateRegistry(pinnedPlugin()))).toEqual([{
      file: 'external-plugin.dll',
      url: 'https://example.com/releases/external-plugin.dll',
      bytes: 42,
      sha256: 'a'.repeat(64),
    }]);
  });

  test.each([
    ['non-HTTPS URL', file => { file.url = 'http://example.com/plugin.dll'; }],
    ['mutable URL', file => { file.url += '?token=secret'; }],
    ['unsafe destination', file => { file.destination = 'bin/64bit/plugin.dll'; }],
    ['invalid hash', file => { file.sha256 = 'invalid'; }],
  ])('rejects %s', (_description, change) => {
    const registry = pinnedPlugin();
    change(registry.plugins[0].files[0]);
    expect(() => plugins.validateRegistry(registry)).toThrow();
  });
});

