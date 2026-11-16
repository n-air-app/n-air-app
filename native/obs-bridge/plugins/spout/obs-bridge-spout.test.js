const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { validateSpoutInputs, verifyOfficialSpout, verifySpoutSource, spoutSourceInventory,
  compareInventory } = require('../../official/obs-bridge-official');

const root = path.resolve(__dirname, '../../../..');
const official = path.join(root, 'native', 'obs-bridge', 'official');
const plugins = path.join(root, 'native', 'obs-bridge', 'plugins');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };
let fixture;
let runtime;
let inputsDirectory;
let source;
let sdk;
let directory;
let manifestPath;
let script;
let inputs;
let obsHash;

beforeEach(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-spout-test-'));
  runtime = path.join(fixture, 'runtime');
  inputsDirectory = path.join(fixture, 'inputs');
  source = path.join(inputsDirectory, 'spout-source');
  directory = path.join(fixture, 'native', 'obs-bridge', 'plugins', 'spout');
  manifestPath = path.join(directory, 'inputs.json');
  script = path.join(directory, 'deploy.cjs');
  inputs = readJson(path.join(plugins, 'spout', 'inputs.json'));
  sdk = path.join(source, inputs.sdkSource.path);
  for (const file of inputs.files) {
    const bytes = Buffer.from(`immutable ${file.source}`);
    put(path.join(file.origin === 'sdk' ? sdk : file.origin === 'source' ? source : directory, file.source), bytes);
    file.size = bytes.length;
    file.sha256 = digest(bytes);
  }
  prepareSource();
  const common = require('../../scripts/obs-bridge-setup-common.cjs');
  const recipeFiles = new Set(['setup', 'pthread', 'rtvc', 'spout'].flatMap(kind => common.recipe(kind).files.map(file => file.path)));
  for (const relative of recipeFiles) {
    put(path.join(fixture, relative), fs.readFileSync(path.join(root, relative)));
  }
  const pins = readJson(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'));
  put(path.join(fixture, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'), JSON.stringify(pins));
  put(path.join(fixture, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-common.cjs'), fs.readFileSync(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-common.cjs')));
  put(path.join(inputsDirectory, 'setup-owner.json'), JSON.stringify({ owner: 'setup-obs-official.cjs', schemaVersion: 2,
    generatorRecipe: require(path.join(fixture, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-common.cjs')).recipe('setup') }));
  const obs = Buffer.from('fixed official OBS');
  const mux = Buffer.from('fixed official mux');
  obsHash = digest(obs);
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), obs);
  put(path.join(runtime, 'bin', '64bit', 'obs-ffmpeg-mux.exe'), mux);
  put(path.join(runtime, 'bin', '64bit', 'official-runtime-provenance.json'), JSON.stringify({ schemaVersion: 1,
    supplier: 'official', releaseReady: false, version: pins.source.tag, sdkSourceCommit: pins.source.commit,
    runtimeArchiveSha256: pins.runtime.sha256, obsSha256: obsHash, muxHelperSha256: digest(mux) }));
});
afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git.exe', ['-C', cwd, ...args],
  { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
function commit(directory) {
  git(directory, 'add', '.');
  git(directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  return git(directory, 'rev-parse', 'HEAD');
}
function prepareSource() {
  const sdkOrigin = path.join(fixture, 'sdk-origin');
  fs.renameSync(sdk, sdkOrigin);
  put(path.join(sdkOrigin, '.gitignore'), 'ignored.bin\n');
  const licenses = inputs.files.filter(file => file.origin === 'license');
  put(path.join(sdkOrigin, 'LICENSE'), fs.readFileSync(path.join(directory, licenses[1].source)));
  git(sdkOrigin, 'init', '-q');
  git(sdkOrigin, 'config', 'core.autocrlf', 'false');
  inputs.sdkSource.revision = commit(sdkOrigin);
  put(path.join(source, 'LICENSE'), fs.readFileSync(path.join(directory, licenses[0].source)));
  git(source, 'init', '-q');
  git(source, 'config', 'core.autocrlf', 'false');
  git(source, '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false', 'submodule', 'add', '-q', sdkOrigin, inputs.sdkSource.path);
  inputs.pluginSource.revision = commit(source);
  git(source, 'remote', 'add', 'origin', inputs.pluginSource.repository);
  git(sdk, 'remote', 'set-url', 'origin', inputs.sdkSource.repository + '.git');
  inputs.inputIdentity.pluginRevision = inputs.pluginSource.revision;
  inputs.inputIdentity.sdkRevision = inputs.sdkSource.revision;
  put(manifestPath, JSON.stringify(inputs));
  put(path.join(inputsDirectory, 'spout-source.receipt.json'), JSON.stringify({
    pluginSource: inputs.pluginSource, sdkSource: inputs.sdkSource, files: spoutSourceInventory(source) }));
}

function deploy(base = inputsDirectory) {
  const dispatcher = path.join(fixture, 'native', 'obs-bridge', 'plugins', 'obs-bridge-plugins.js');
  return require(dispatcher).deploy({ inputsDirectory: base, outputDir: path.join(runtime, 'bin', '64bit'),
    providers: [require(script)], includeStock: false });
}
const verify = () => verifyOfficialSpout(runtime, obsHash, manifestPath, script, { prepared: true });
const marker = () => path.join(runtime, 'bin', '64bit', 'spout-provenance.json');
const firstTarget = () => path.join(runtime, inputs.files[0].destination);

test('committed license texts match the fixed upstream hashes and all asset paths are valid', () => {
  const pins = validateSpoutInputs(readJson(path.join(plugins, 'spout', 'inputs.json')));
  expect(pins.schema).toBe(3);
  expect(pins).not.toHaveProperty('baselinePackage');
  expect(pins).not.toHaveProperty('baselineArchive');
  expect(pins.inputIdentity).toEqual({ provider: 'pinned-spout-source',
    pluginRevision: '09c4f7fea9194eae51cc64eac3a2eecc4bf97a22',
    sdkRevision: 'a26f74a11d43ef74778d73b6741d6805462702c0' });
  expect(pins.files.filter(file => file.origin === 'sdk')).toHaveLength(3);
  expect(pins.files.filter(file => file.origin === 'source')).toHaveLength(3);
  expect(pins.files.filter(file => file.origin === 'license')).toHaveLength(2);
  for (const file of pins.files.filter(file => file.origin === 'license')) {
    const bytes = fs.readFileSync(path.join(plugins, 'spout', file.source));
    expect(bytes.length).toBe(file.size);
    expect(digest(bytes)).toBe(file.sha256);
  }
});

test('Node complete receipt has plain inventory arrays without a shell wrapper', () => {
  const source = path.join(fixture, 'source');
  put(path.join(source, 'one.txt'), 'one');
  put(path.join(source, 'two.txt'), 'two');
  const target = path.join(fixture, 'source.receipt.json');
  const output = execFileSync(process.execPath, [path.join(root, 'native', 'obs-bridge', 'official', 'obs-bridge-official.js'), 'spout-source-receipt', source]);
  put(target, output);
  const receipt = readJson(target);
  expect(receipt.files).toEqual(spoutSourceInventory(source));
  expect(receipt.pluginSource).toEqual(readJson(path.join(plugins, 'spout', 'inputs.json')).pluginSource);
  expect(receipt.sdkSource).toEqual(readJson(path.join(plugins, 'spout', 'inputs.json')).sdkSource);
  expect(() => compareInventory([], { value: [], Count: 0 }, 'Spout source')).toThrow(/must be an array/);
});

test.each([undefined, 'node-verifier-v1', 'unknown'])('rejects old Spout generation %s without rewriting', generation => {
  deploy();
  const receipt = readJson(marker());
  if (generation === undefined) { delete receipt.generation; delete receipt.generatorRecipe; receipt.schema = 1; } else receipt.generation = generation;
  put(marker(), JSON.stringify(receipt));
  const before = spoutSourceInventory(runtime);
  expect(verify).toThrow(/unknown Spout deploy generation/);
  expect(spoutSourceInventory(runtime)).toEqual(before);
});

test.each(['missing', 'stale'])('rejects %s Spout recipe without rewriting', mode => {
  deploy();
  const receipt = readJson(marker());
  if (mode === 'missing') delete receipt.generatorRecipe;
  else receipt.generatorRecipe.files[1].sha256 = '0'.repeat(64);
  put(marker(), JSON.stringify(receipt));
  const before = spoutSourceInventory(runtime);
  expect(verify).toThrow(/recipe mismatch/);
  expect(spoutSourceInventory(runtime)).toEqual(before);
});

test('prepares only fixed loader dependencies, locales and licenses with a verified receipt', () => {
  deploy();
  expect(verify()).toEqual(inputs.files.map(file => ({ path: file.destination, bytes: file.size, sha256: file.sha256 })));
  const receipt = readJson(marker());
  expect(receipt.inputsSha256).toBe(digest(fs.readFileSync(manifestPath)));
  expect(receipt.deployScriptSha256).toBe(digest(fs.readFileSync(script)));
  expect(receipt.builtObsSha256).toBe(obsHash);
  expect(receipt.schema).toBe(3);
  expect(receipt.inputIdentity).toEqual(inputs.inputIdentity);
  expect(receipt).not.toHaveProperty('baselinePackage');
  expect(fs.existsSync(path.join(fixture, 'node_modules'))).toBe(false);
  expect(receipt.files).toEqual(inputs.files);
  expect(receipt.releaseReady).toBe(false);
  expect(fs.existsSync(path.join(runtime, inputs.compiledPlugin))).toBe(false);
  expect(() => verifyOfficialSpout(runtime, obsHash, manifestPath, script)).toThrow(/not been compiled/);
  expect(fs.existsSync(path.join(runtime, 'obs-plugins', '64bit', 'Spout.dll'))).toBe(false);
  expect(() => deploy()).toThrow();
});

test.each(['changed', 'missing', 'linked'])('verification rejects %s assets without repairing them', mode => {
  deploy();
  const file = firstTarget();
  if (mode === 'changed') fs.writeFileSync(file, 'altered');
  else {
    fs.unlinkSync(file);
    if (mode === 'linked') {
      const directory = path.dirname(file);
      fs.renameSync(directory, directory + '-origin');
      fs.symlinkSync(directory + '-origin', directory, 'junction');
      put(path.join(directory + '-origin', path.basename(file)), 'linked bytes');
    }
  }
  expect(verify).toThrow();
  if (mode === 'changed') expect(fs.readFileSync(file, 'utf8')).toBe('altered');
});

test.each(['inputsSha256', 'deployScriptSha256', 'builtObsSha256', 'inputIdentity', 'baselinePackage', 'files', 'schema', 'releaseReady'])('rejects forged receipt %s', field => {
  deploy();
  const receipt = readJson(marker());
  receipt[field] = field === 'files' ? [] : 'forged';
  put(marker(), JSON.stringify(receipt));
  expect(verify).toThrow(/provenance/);
});

test.each(['provider', 'pluginRevision', 'sdkRevision'])('rejects mismatched input identity %s', field => {
  inputs.inputIdentity[field] = 'forged';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/invalid Spout inputs/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['baselinePackage', 'baselineArchive'])('rejects installed-package input identity %s', field => {
  inputs[field] = 'installed@1';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/invalid Spout inputs/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['sdk', 'source', 'license'])('rejects same-size changed %s input before copying', origin => {
  const file = inputs.files.find(file => file.origin === origin);
  const target = path.join(origin === 'sdk' ? sdk : origin === 'source' ? source : directory, file.source);
  const bytes = fs.readFileSync(target);
  bytes[0] ^= 1;
  put(target, bytes);
  expect(() => deploy()).toThrow();
  expect(fs.readFileSync(target)).toEqual(bytes);
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test('generated inventory is independent from immutable helper pins', () => {
  deploy();
  const bytes = Buffer.from('synthetic compiled plugin');
  put(path.join(runtime, inputs.compiledPlugin), bytes);
  const receipt = readJson(marker());
  receipt.compiled = { path: inputs.compiledPlugin, bytes: bytes.length, sha256: digest(bytes), releaseReady: false };
  put(marker(), JSON.stringify(receipt));
  expect(verify()).toContainEqual({ path: inputs.compiledPlugin, bytes: bytes.length, sha256: digest(bytes) });
  put(path.join(runtime, inputs.compiledPlugin), 'changed generated DLL');
  expect(verify).toThrow(/compiled Spout asset mismatch/);
});

test.each(['../escape.dll', 'bin/64bit/Spout.dll', 'obs-plugins/64bit/WIN-SPOUT.dll'])('rejects unsafe compiled output %s', destination => {
  deploy();
  const receipt = readJson(marker());
  receipt.compiled = { path: destination, bytes: 1, sha256: 'a'.repeat(64), releaseReady: false };
  put(marker(), JSON.stringify(receipt));
  expect(verify).toThrow(/compiled Spout inventory/);
});

test('fixed assets can never supply the compiled plugin or collide with it', () => {
  inputs.files[0].destination = inputs.compiledPlugin;
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/duplicate/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['external gitdir', 'alternates'])('Spout verifier rejects nested SDK %s before Git verification', mode => {
  const receiptPath = path.join(inputsDirectory, 'spout-source.receipt.json');
  const before = fs.readFileSync(receiptPath);
  if (mode === 'external gitdir') {
    const metadata = path.join(sdk, '.git');
    // Windows rejects truncating some hidden Git files; replace this fixture only.
    fs.chmodSync(metadata, 0o600);
    fs.unlinkSync(metadata);
    put(metadata, `gitdir: ${path.join(fixture, 'external.git')}\n`);
  } else put(path.join(source, '.git/modules', inputs.sdkSource.path, 'objects/info/alternates'), path.join(fixture, 'external-objects'));
  const filename = require.resolve('../../official/obs-bridge-official');
  const actualRequire = createRequire(filename);
  const module = { exports: {} };
  const git = jest.fn(() => { throw new Error('Git must not run'); });
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: name => name === 'node:child_process' ? { execFileSync: git } : actualRequire(name),
    module, __filename: filename, __dirname,
  });
  expect(() => module.exports.verifySpoutSource(inputsDirectory, manifestPath)).toThrow(/outside owned source|Shared Git metadata/);
  expect(git).not.toHaveBeenCalled();
  expect(fs.readFileSync(receiptPath)).toEqual(before);
});

test('source verifier binds HEAD, recursive SDK identity, clean ignored inventory and receipt', () => {
  const receiptPath = path.join(inputsDirectory, 'spout-source.receipt.json');
  const receipt = readJson(receiptPath);
  const check = () => verifySpoutSource(inputsDirectory, manifestPath);
  expect(check).not.toThrow();
  const helper = inputs.files.find(file => file.destination.endsWith('.dll'));
  const helperPath = path.join(sdk, helper.source);
  const helperBytes = fs.readFileSync(helperPath);
  put(helperPath, 'changed helper');
  expect(check).toThrow(/pin\/clean/);
  put(helperPath, helperBytes);
  inputs.files.find(file => file.destination.endsWith('.dll')).sha256 = 'b'.repeat(64);
  put(manifestPath, JSON.stringify(inputs));
  expect(check).toThrow(/source asset origin/);
  inputs.files.find(file => file.destination.endsWith('.dll')).sha256 = digest(helperBytes);
  put(manifestPath, JSON.stringify(inputs));
  put(path.join(sdk, 'ignored.bin'), 'ignored generated file');
  expect(check).toThrow(/dirty/);
  fs.unlinkSync(path.join(sdk, 'ignored.bin'));
  git(sdk, 'remote', 'set-url', 'origin', 'https://github.com/wrong/SDK');
  expect(check).toThrow(/pin\/clean/);
  git(sdk, 'remote', 'set-url', 'origin', inputs.sdkSource.repository);
  // Load an independent copy to exercise the real compiled-origin verifier
  // against this synthetic, clean pinned Git repository without native builds.
  const recipe = path.join(directory, 'build.cmake');
  put(recipe, fs.readFileSync(path.join(plugins, 'spout', 'build.cmake')));
  put(path.join(inputsDirectory, 'sdk', 'include', 'obs.h'), 'official SDK fixture');
  const independent = require(path.join(fixture, 'native', 'obs-bridge', 'official', 'obs-bridge-official.js'));
  const built = path.join(fixture, 'official-spout', 'win-spout.dll');
  put(built, 'compiled output fixture');
  const compiled = { bytes: fs.statSync(built).size, sha256: digest(fs.readFileSync(built)),
    origin: independent.spoutBuildOrigin(inputsDirectory, runtime) };
  put(marker(), JSON.stringify({ compiled }));
  const checkBuild = () => independent.verifySpoutBuild(inputsDirectory, runtime);
  expect(checkBuild).not.toThrow();
  for (const file of [recipe, path.join(inputsDirectory, 'sdk', 'include', 'obs.h'),
    path.join(runtime, 'bin', '64bit', 'obs.dll'), path.join(fixture, 'native', 'obs-bridge', 'official', 'obs-bridge-official.js')]) {
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, '\nchanged');
    expect(checkBuild).toThrow(/compiled Spout origin mismatch|recipe mismatch/);
    put(file, original);
  }
  put(built, 'changed output fixture');
  expect(checkBuild).toThrow(/build inventory mismatch/);
  fs.unlinkSync(built);
  expect(checkBuild).toThrow();
  const buildInputs = inputsDirectory;
  const buildRuntime = runtime;
  for (const generation of [undefined, 'node-verifier-v1', 'unknown']) {
    compiled.origin = independent.spoutBuildOrigin(inputsDirectory, runtime);
    if (generation === undefined) delete compiled.origin.generation;
    else compiled.origin.generation = generation;
    put(marker(), JSON.stringify({ compiled }));
    const before = fs.readFileSync(marker());
    expect(() => independent.verifySpoutBuild(buildInputs, buildRuntime, { prepared: true, checkBuild: false })).toThrow(/origin mismatch/);
    expect(fs.readFileSync(marker())).toEqual(before);
  }
  put(marker(), JSON.stringify({}));
  expect(checkBuild).toThrow(/not been compiled/);
  expect(() => independent.verifySpoutBuild(inputsDirectory, runtime, { prepared: true })).not.toThrow();
  receipt.files[0].sha256 = 'a'.repeat(64);
  put(receiptPath, JSON.stringify(receipt));
  expect(check).toThrow(/origin mismatch/);
});

test.each(['missing marker', 'old owner', 'old schema', 'missing recipe', 'stale recipe'])('Spout origin rejects %s without repairing inputs', mode => {
  put(path.join(directory, 'build.cmake'), fs.readFileSync(path.join(plugins, 'spout', 'build.cmake')));
  put(path.join(inputsDirectory, 'sdk/include/obs.h'), 'SDK');
  const marker = path.join(inputsDirectory, 'setup-owner.json');
  const identity = readJson(marker);
  if (mode === 'missing marker') fs.unlinkSync(marker);
  else {
    if (mode === 'old owner') identity.owner = 'setup-obs-official.ps1';
    if (mode === 'old schema') identity.schemaVersion = 1;
    if (mode === 'missing recipe') delete identity.generatorRecipe;
    if (mode === 'stale recipe') identity.generatorRecipe.files[0].sha256 = '0'.repeat(64);
    put(marker, JSON.stringify(identity));
  }
  const before = spoutSourceInventory(inputsDirectory);
  const api = require(path.join(fixture, 'native/obs-bridge/official/obs-bridge-official.js'));
  expect(() => api.spoutBuildOrigin(inputsDirectory, runtime)).toThrow(/ENOENT|setup identity mismatch|recipe mismatch/);
  expect(spoutSourceInventory(inputsDirectory)).toEqual(before);
});

describe('recordSpoutBuild verified no-op', () => {
  let api;
  let verifyRuntime;
  let built;
  let target;

  const executable = () => {
    const bytes = Buffer.alloc(512);
    bytes.write('MZ');
    bytes.writeUInt32LE(64, 60);
    bytes.write('PE\0\0', 64);
    bytes.writeUInt16LE(0x8664, 68);
    bytes.writeUInt16LE(1, 70);
    bytes.writeUInt16LE(160, 84);
    bytes.writeUInt16LE(0x20b, 88);
    bytes.writeUInt32LE(288, 148);
    bytes.writeUInt32LE(5, 196);
    bytes.writeUInt32LE(224, 264);
    bytes.writeUInt32LE(288, 268);
    bytes[400] = 42;
    return bytes;
  };

  beforeEach(() => {
    deploy();
    put(path.join(directory, 'build.cmake'), fs.readFileSync(path.join(plugins, 'spout', 'build.cmake')));
    put(path.join(inputsDirectory, 'sdk', 'include', 'obs.h'), 'official SDK fixture');
    built = path.join(fixture, 'official-spout', 'win-spout.dll');
    target = path.join(runtime, inputs.compiledPlugin);
    put(built, executable());
    const filename = path.join(fixture, 'native', 'obs-bridge', 'official', 'obs-bridge-official.js');
    const module = { exports: {} };
    // Only the unrelated full OBS/RTVC/plugins boundary is replaced. Keep the
    // real pinned Git/source, origin, installed assets/receipt and PE verifiers.
    // An appended test-only binding avoids changing/exporting production code
    // or replacing recordSpoutBuild's body to make lexical spies work.
    verifyRuntime = jest.fn();
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') +
      '\nconst recording = verifySpoutRecording; verifyRuntime.mockImplementation((base, tree) => recording(base, tree));' +
      '\nverifySpoutRecording = (base, tree) => verifyRuntime(base, tree, { prepared: true, checkBuild: false });' +
      '\nverifyOfficialRuntime = () => { throw new Error("unexpected full-runtime verification"); }; module.exports.recordSpoutBuild = recordSpoutBuild;', {
      require: createRequire(filename), module, __filename: filename, __dirname: path.dirname(filename),
      Buffer, verifyRuntime,
    }, { filename });
    api = module.exports;
    api.recordSpoutBuild(inputsDirectory, runtime, built);
    verifyRuntime.mockClear();
  });

  function observeRecord(output = built) {
    const priorTarget = fs.readFileSync(target);
    const priorReceipt = fs.readFileSync(marker());
    const copy = jest.spyOn(fs, 'copyFileSync');
    const write = jest.spyOn(fs, 'writeFileSync');
    const mkdir = jest.spyOn(fs, 'mkdirSync');
    let error;
    try {
      try { api.recordSpoutBuild(inputsDirectory, runtime, output); } catch (failure) { error = failure; }
      expect(copy).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(fs.readFileSync(target)).toEqual(priorTarget);
      expect(fs.readFileSync(marker())).toEqual(priorReceipt);
    } finally {
      copy.mockRestore();
      write.mockRestore();
      mkdir.mockRestore();
    }
    return error;
  }

  test('identical compiled output validates the prior runtime then returns without copy/write', () => {
    const receipt = readJson(marker());
    expect(receipt.compiled).toEqual({ path: inputs.compiledPlugin, bytes: fs.statSync(built).size,
      sha256: digest(fs.readFileSync(built)), releaseReady: false,
      origin: api.spoutBuildOrigin(inputsDirectory, runtime) });
    expect(observeRecord()).toBeUndefined();
    expect(verifyRuntime.mock.calls).toEqual([[inputsDirectory, runtime, { prepared: true, checkBuild: false }]]);
  });

  test('changed compiled bytes are copied and recorded once, then become a no-op', () => {
    const bytes = fs.readFileSync(built);
    bytes[400] ^= 1;
    put(built, bytes);
    const copy = jest.spyOn(fs, 'copyFileSync');
    const write = jest.spyOn(fs, 'writeFileSync');
    try {
      api.recordSpoutBuild(inputsDirectory, runtime, built);
      expect(copy.mock.calls).toEqual([[built, target]]);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0]).toBe(marker());
      expect(readJson(marker()).compiled.sha256).toBe(digest(bytes));
      expect(fs.readFileSync(target)).toEqual(bytes);
      expect(verifyRuntime.mock.calls).toEqual([
        [inputsDirectory, runtime, { prepared: true, checkBuild: false }],
      ]);
    } finally {
      copy.mockRestore();
      write.mockRestore();
    }
    expect(observeRecord()).toBeUndefined();
  });

  test('identical bytes at a changed build output path are rejected before verification or writes', () => {
    const other = path.join(fixture, 'other-output', 'win-spout.dll');
    put(other, fs.readFileSync(built));
    expect(observeRecord(other).message).toMatch(/invalid Spout build output/);
    expect(verifyRuntime).not.toHaveBeenCalled();
  });

  test.each(['installed plugin', 'fixed asset', 'receipt', 'origin', 'source', 'OBS', 'recipe'])(
    'rejects prior runtime tampering: %s without repair', mode => {
      if (mode === 'installed plugin') put(target, 'tampered installed plugin');
      else if (mode === 'fixed asset') put(firstTarget(), 'tampered fixed asset');
      else if (mode === 'receipt' || mode === 'origin') {
        const receipt = readJson(marker());
        if (mode === 'receipt') receipt.inputsSha256 = 'a'.repeat(64);
        else receipt.compiled.origin.recipeSha256 = 'a'.repeat(64);
        put(marker(), JSON.stringify(receipt));
      } else if (mode === 'source') put(path.join(source, 'LICENSE'), 'tampered source');
      else if (mode === 'OBS') put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'tampered OBS');
      else fs.appendFileSync(path.join(directory, 'build.cmake'), '\nchanged');
      const expected = { 'installed plugin': /compiled Spout asset mismatch/, 'fixed asset': /Spout asset mismatch/,
        receipt: /Spout provenance mismatch/, origin: /compiled Spout origin mismatch/,
        source: /Spout source pin\/clean mismatch/, OBS: /Spout OBS mismatch/, recipe: /compiled Spout origin mismatch/ };
      expect(observeRecord().message).toMatch(expected[mode]);
      expect(verifyRuntime).toHaveBeenCalledTimes(1);
    });

  test.each(['missing', 'linked', 'malformed', 'matching malformed'])(
    'validates %s built PE before an identical compiled record can bypass it', mode => {
      if (mode === 'missing') fs.unlinkSync(built);
      else if (mode === 'linked') {
        const directory = path.dirname(built);
        fs.renameSync(directory, directory + '-origin');
        fs.symlinkSync(directory + '-origin', directory, 'junction');
      } else {
        const bytes = fs.readFileSync(built);
        bytes.writeUInt16LE(0x14c, 68);
        put(built, bytes);
        if (mode === 'matching malformed') {
          // Installed hashes/origin remain valid and compiled would compare
          // identical: only the real PE validator can reject this no-op.
          put(target, bytes);
          const receipt = readJson(marker());
          receipt.compiled.sha256 = digest(bytes);
          put(marker(), JSON.stringify(receipt));
        }
      }
      const error = observeRecord();
      expect(error).toBeDefined();
      expect(error.message).toMatch(mode === 'missing' ? /ENOENT/ : mode === 'linked' ? /linked path/ : /not an x64 PE/);
      expect(verifyRuntime).toHaveBeenCalledTimes(1);
    });
});

test('official build is source-only, pinned, verified before compilation and deployed before backend', () => {
  const recipe = fs.readFileSync(path.join(plugins, 'spout', 'build.cmake'), 'utf8');
  expect(recipe).toContain('source/win-spout.cpp');
  expect(recipe).toContain('source/win-spout-source.cpp');
  expect(recipe).toContain('add_custom_target(obs_official_spout_inputs)');
  expect(recipe).toContain('add_dependencies(obs_official_spout_inputs obs_official_inputs)');
  expect(recipe).toContain('add_dependencies(obs_official_spout obs_official_spout_inputs)');
  expect(recipe).toContain('obs_official_libobs');
  expect(recipe).toContain('SpoutLibrary.lib');
  const deployment = fs.readFileSync(path.join(plugins, 'plugins-build.cmake'), 'utf8');
  expect(deployment).toContain('record-spout');
  expect(deployment).toContain('add_custom_command(OUTPUT');
  expect(deployment).not.toMatch(/add_custom_target\([^\n]+\n\s+COMMAND/);
  expect(recipe).not.toMatch(/handle_aborts|ExternalProject|FetchContent/);
  const configuration = fs.readFileSync(path.join(official, 'official-runtime.cmake'), 'utf8');
  expect(configuration).toMatch(/string\(JSON official_msvc_version GET "\$\{official_pins\}" toolchain msvcVersion\)/);
  expect(configuration).toMatch(/string\(REPLACE "\." "\[\.\]" official_msvc_pattern "\$\{official_msvc_version\}"\)/);
  expect(require('../../official/obs-official-inputs.json').toolchain.msvcVersion).toBe('14.44.35207');
  expect(fs.readFileSync(path.join(official, '..', 'CMakeLists.txt'), 'utf8')).toContain('add_dependencies(obs_backend obs_official_spout_runtime)');
});

test('incremental graph verifies changed inputs and deploys changed modules once in order', () => {
  const configuration = fs.readFileSync(path.join(official, 'official-runtime.cmake'), 'utf8');
  const spout = fs.readFileSync(path.join(plugins, 'spout', 'build.cmake'), 'utf8');
  const stockPlugins = fs.readFileSync(path.join(plugins, 'plugins-build.cmake'), 'utf8');
  expect(configuration).toContain('CONFIGURE_DEPENDS LIST_DIRECTORIES true');
  expect(configuration.match(/verify-prepared/g)).toHaveLength(2);
  expect(configuration).toContain('add_custom_command(OUTPUT');
  expect(spout).not.toContain('execute_process');
  expect(stockPlugins).not.toContain('execute_process');
  /* eslint-disable no-template-curly-in-string -- literal CMake variables */
  expect(stockPlugins).toContain('$<TARGET_FILE:${${plugin}_deploy_target}>');
  expect(stockPlugins).toContain('string(JSON ${plugin}_deploy_target GET "${plugin_inputs}" target)');
  /* eslint-enable no-template-curly-in-string */
  expect(stockPlugins.indexOf('record-spout')).toBeLessThan(stockPlugins.indexOf('" record '));
  const recordIndex = stockPlugins.indexOf('" record ');
  const touchIndex = stockPlugins.indexOf('-E touch', recordIndex);
  expect(touchIndex).toBeGreaterThan(recordIndex);
  expect(stockPlugins).toContain('official_runtime_dependencies');
  expect(stockPlugins).toContain('official_inputs_stamp');
});

test('rejects OBS, deploy script and input changes after deployment', () => {
  deploy();
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'changed OBS');
  expect(verify).toThrow(/OBS mismatch/);
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'fixed official OBS');
  fs.appendFileSync(script, '\n# changed');
  expect(verify).toThrow(/recipe mismatch/);
  put(script, fs.readFileSync(path.join(plugins, 'spout', 'deploy.cjs')));
  fs.appendFileSync(manifestPath, '\n');
  expect(verify).toThrow(/provenance/);
});

test.each(['../escape.dll', '/absolute.dll', 'C:/escape.dll', 'bin\\64bit\\escape.dll',
  'bin/64bit/../escape.dll', 'bin/64bit//escape.dll', 'bin/64bit/file.dll:stream',
  'bin/64bit/file.dll.', 'bin/64bit/NUL.dll', 'bin/64bit/spout-provenance.json'])('rejects unsafe destination %s before copying', destination => {
  inputs.files[inputs.files.length - 1].destination = destination;
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/Spout/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['source', 'destination'])('rejects unsafe source and case-insensitive duplicate %s before copying', field => {
  inputs.files[1][field] = inputs.files[0][field].toUpperCase();
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/duplicate/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
});

test.each(['source', 'destination'])('rejects traversal in %s', field => {
  inputs.files[0][field] = '../escape.dll';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/unsafe/);
  expect(() => deploy()).toThrow();
});

test('rejects missing final license before copying any earlier asset', () => {
  fs.unlinkSync(path.join(directory, inputs.files[inputs.files.length - 1].source));
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['inputs', 'source', 'sdk', 'destination', 'obs', 'receipt', 'collision', 'parent', 'overlap'])('prevalidates %s before any copying', mode => {
  let base = inputsDirectory;
  if (mode === 'inputs') {
    base = path.join(fixture, 'linked-inputs');
    fs.symlinkSync(inputsDirectory, base, 'junction');
  } else if (mode === 'source') {
    fs.renameSync(source, source + '-origin');
    fs.symlinkSync(source + '-origin', source, 'junction');
  } else if (mode === 'sdk') {
    fs.renameSync(sdk, sdk + '-origin');
    fs.symlinkSync(sdk + '-origin', sdk, 'junction');
  } else if (mode === 'destination') {
    const target = path.join(fixture, 'external');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(runtime, 'data'), 'junction');
  } else if (mode === 'obs') put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'changed OBS');
  else if (mode === 'receipt') put(path.join(inputsDirectory, 'spout-source.receipt.json'), JSON.stringify({ files: [] }));
  else if (mode === 'collision') put(path.join(runtime, inputs.files[inputs.files.length - 1].destination), 'existing');
  else if (mode === 'overlap') {
    const nestedRuntime = path.join(inputsDirectory, 'runtime');
    fs.renameSync(runtime, nestedRuntime);
    runtime = nestedRuntime;
  } else put(path.join(runtime, 'licenses'), 'parent file');
  expect(() => deploy(base)).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['fresh', 'stage-failure', 'swap-failure', 'old-receipt', 'changed-current', 'complete', 'existing-stage', 'existing-previous'])('Node runtime transaction: %s without invoking setup', mode => {
  const binary = path.join(fixture, 'build');
  fs.mkdirSync(binary);
  const installed = path.join(binary, 'official-runtime');
  const stage = installed + '.stage';
  if (['old-receipt', 'changed-current', 'complete'].includes(mode)) {
    put(path.join(installed, 'keep.txt'), mode);
    put(path.join(installed, 'bin/64bit/spout-provenance.json'), JSON.stringify({ schema: mode === 'old-receipt' ? 1 : 3 }));
    put(path.join(installed, 'bin/64bit/plugins-provenance.json'), '{}');
  }
  if (mode === 'existing-stage') put(path.join(stage, 'keep.txt'), 'preserve');
  if (mode === 'existing-previous') put(path.join(installed + '.node-previous', 'keep.txt'), 'preserve');
  const before = spoutSourceInventory(binary);
  const filename = path.join(root, 'native/obs-bridge/official/setup-obs-official.cjs');
  const actualRequire = createRequire(filename);
  const common = actualRequire('../scripts/obs-bridge-setup-common.cjs');
  const verify = jest.fn((base, tree, options) => {
    if (tree === installed && ['old-receipt', 'changed-current'].includes(mode)) throw new Error('old or changed receipt');
    if (options.prepare) put(path.join(tree, 'base.txt'), 'prepared');
    else if (tree === stage && mode === 'stage-failure') throw new Error('stage verification failed');
  });
  const deploy = jest.fn(({ outputDir }) => put(path.join(outputDir, 'overlay.txt'), 'verified'));
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, __filename: filename, __dirname: path.dirname(filename), console,
    require: name => {
      if (name === '../scripts/obs-bridge-setup-common.cjs') return { ...common, move: (from, to) => {
        if (mode === 'swap-failure' && from === stage) throw new Error('simulated swap failure');
        common.move(from, to);
      } };
      if (name === './obs-bridge-official') return {
        verifyOfficialRuntime: verify,
        prepareOfficialRuntime: (base, tree, deployOverlays) => {
          verify(base, tree, { prepare: true });
          deployOverlays();
          verify(base, tree, { prepared: true });
        },
      };
      if (name === '../plugins/obs-bridge-plugins') return { deploy };
      return actualRequire(name);
    },
  }, { filename });
  const invoke = () => module.exports.runtimeStage({ inputsDirectory, binaryDirectory: binary });
  if (['fresh', 'complete', 'existing-previous'].includes(mode)) {
    expect(invoke()).toBe(installed);
    if (mode === 'complete') {
      expect(spoutSourceInventory(binary)).toEqual(before);
      expect(deploy).not.toHaveBeenCalled();
    } else {
      expect(fs.readFileSync(path.join(installed, 'base.txt'), 'utf8')).toBe('prepared');
      if (mode === 'existing-previous') {
        expect(spoutSourceInventory(installed + '.node-previous')).toEqual([
          { path: 'keep.txt', bytes: 8, sha256: digest(Buffer.from('preserve')) },
        ]);
      }
    }
  } else {
    expect(invoke).toThrow();
    if (['old-receipt', 'changed-current', 'existing-stage'].includes(mode)) {
      expect(spoutSourceInventory(binary)).toEqual(before);
      expect(deploy).not.toHaveBeenCalled();
    } else {
      expect(fs.existsSync(installed)).toBe(false);
      expect(fs.readFileSync(path.join(stage, 'base.txt'), 'utf8')).toBe('prepared');
    }
  }
});
