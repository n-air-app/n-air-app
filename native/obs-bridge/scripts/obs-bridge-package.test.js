const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

jest.mock('../official/obs-bridge-official', () => ({
  ...jest.requireActual('../official/obs-bridge-official'),
  verifyOfficialRuntime: jest.fn(),
}));
const { verifyOfficialRuntime } = require('../official/obs-bridge-official');
const { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment, withDevelopmentStage, assertPublicationReady } = require('./obs-bridge-package');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const root = path.resolve(__dirname, '../../..');
const inputs = require('../official/obs-official-inputs.json');
const setupCommon = require('./obs-bridge-setup-common.cjs');
let fixture;
let build;
let runtime;
let developmentRuntime;
let source;
let resources;
let previousSource;

function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
function prepare() { return prepareBridgePackage({ build, runtime, source }); }
function metadata(plan) {
  return { nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 } };
}

function ownInputs(directory) {
  const identity = { owner: 'setup-obs-official.cjs', schemaVersion: 2,
    manifestSha256: setupCommon.manifestHash(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json')),
    commonManifestSha256: setupCommon.manifestHash(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-inputs.json')),
    generatorRecipe: setupCommon.recipe('setup') };
  put(path.join(directory, 'setup-owner.json'), JSON.stringify(identity));
  put(path.join(build, 'obs-official-node-build-owner.json'), JSON.stringify(identity));
  return identity;
}

function configureInputs(name = 'obs-official-node-30.2.3-inputs', cache = true) {
  source = path.join(fixture, name, 'obs-source');
  const directory = path.dirname(source);
  const identity = ownInputs(directory);
  const inputsFile = path.join(directory, 'inputs.cmake');
  const values = { OBS_OFFICIAL_INPUTS_DIR: directory, OBS_SDK_ROOT: path.join(directory, 'sdk'), OBS_RUNTIME_DIR: runtime };
  put(inputsFile, '\uFEFF# Generated official imported runtime; no OBS source build.\r\n'
    + Object.entries(values).map(([key, value]) => `set(${key} "${value.replace(/\\/g, '/')}" CACHE STRING "Pinned official input" FORCE)\r\n`).join(''));
  put(path.join(directory, 'toolchain.json'), JSON.stringify({ schemaVersion: 1, presetName: 'obs-bridge-official', inputsFile,
    generation: 'node-v1', generatorRecipe: identity.generatorRecipe }));
  if (cache) put(path.join(build, 'CMakeCache.txt'), ['# CMake cache', `OBS_BRIDGE_INPUTS_FILE:FILEPATH=${inputsFile}`,
    ...Object.entries(values).map(([key, value]) => `${key}:STRING=${value}`)].join('\r\n'));
  return { directory, inputsFile, values };
}

function withInputPreset(configured, action, mutate = () => {}) {
  const presetFile = path.join(root, 'native', 'obs-bridge', 'CMakeUserPresets.json');
  const document = { version: 3, configurePresets: [{ name: 'obs-bridge-official',
    binaryDir: build, inherits: 'obs-bridge-official-base', generator: 'Ninja',
    vendor: {
      'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.cjs', generation: 'node-v1',
        generator: 'setup-obs-bridge.cjs', inputsDirectory: configured.directory },
      'n-air-app/obs-official-setup/1': { owner: 'setup-obs-official.cjs', generation: 'node-v1',
        generator: 'setup-obs-official.cjs', generatorRecipe: setupCommon.recipe('setup') },
    },
    cacheVariables: { OBS_BRIDGE_INPUTS_FILE: configured.inputsFile } }] };
  mutate(document);
  const read = fs.readFileSync;
  const stat = fs.lstatSync;
  const statSpy = jest.spyOn(fs, 'lstatSync').mockImplementation(file => file === presetFile
    ? { isFile: () => true, isSymbolicLink: () => false } : stat(file));
  const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => file === presetFile
    ? '\uFEFF' + JSON.stringify(document) : read(file, ...args));
  try { return action(); } finally { spy.mockRestore(); statSpy.mockRestore(); }
}

beforeEach(() => {
  previousSource = process.env.NAIR_OBS_BRIDGE_SDK_SOURCE;
  delete process.env.NAIR_OBS_BRIDGE_SDK_SOURCE;
  fixture = fs.mkdtempSync(path.join(root, '.bridge-package-test-'));
  build = path.join(fixture, 'build');
  runtime = path.join(build, 'official-runtime', 'bin', '64bit');
  developmentRuntime = path.join(build, 'development-runtime', 'bin', '64bit');
  source = path.join(fixture, 'inputs', 'obs-source');
  resources = path.join(fixture, 'resources');
  for (const file of ['obs_bridge.node', 'obs_backend.exe', 'nair_windows.node']) put(path.join(build, file), file);
  for (const file of ['obs.dll', 'obs-ffmpeg-mux.exe', 'official-runtime-provenance.json', 'resources/roboto.png']) {
    put(path.join(runtime, file), file);
  }
  for (const file of ['obs.dll', 'obs-ffmpeg-mux.exe', 'resources/roboto.png']) {
    put(path.join(developmentRuntime, file), `development ${file}`);
  }
  put(path.join(developmentRuntime, 'official-runtime-provenance.json'), JSON.stringify({
    supplier: 'official', version: '30.2.3', sdkSourceCommit: inputs.source.commit,
  }));
  put(path.join(build, 'obs-official-build-owner.txt'), hash(fs.readFileSync(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'))));
  ownInputs(path.dirname(source));
  verifyOfficialRuntime.mockReset();
  verifyOfficialRuntime.mockImplementation((inputsDirectory, runtimeRoot) => {
    expect(inputsDirectory).toBe(path.dirname(source));
    expect(runtimeRoot).toBe(path.join(build, 'official-runtime'));
    if (!fs.lstatSync(runtimeRoot).isDirectory()) throw new Error('forbidden symlink');
    return { pins: inputs, provenance: {}, files: ['obs.dll', 'obs-ffmpeg-mux.exe', 'official-runtime-provenance.json',
      'resources/roboto.png'].map(file => ({ from: path.join(runtime, file), path: path.join('bin', '64bit', file) })) };
  });
});
afterEach(() => {
  fs.rmSync(fixture, { recursive: true, force: true });
  if (previousSource === undefined) delete process.env.NAIR_OBS_BRIDGE_SDK_SOURCE;
  else process.env.NAIR_OBS_BRIDGE_SDK_SOURCE = previousSource;
});

test.each(['obs-official-30.2.3-inputs', 'obs-official-node-30.2.3-inputs', 'custom 日本語 inputs.suffix'])('discovers verified configured inputs without naming assumptions: %s', name => {
  const configured = configureInputs(name);
  const before = fs.readFileSync(configured.inputsFile);
  const plan = prepareBridgePackage({ build, runtime });
  expect(verifyOfficialRuntime).toHaveBeenCalledWith(configured.directory, path.join(build, 'official-runtime'));
  expect(plan.manifest.supplier).toBe('official');
  expect(plan.manifest.licenseReview.releaseReady).toBe(true);
  expect(fs.readFileSync(configured.inputsFile)).toEqual(before);
  expect(plan.manifestSha256).toBe(prepare().manifestSha256);
});

test('development staging uses its separate runtime without strict packaging verification', () => {
  configureInputs('new inputs.custom');
  put(path.join(build, 'bridge-runtime-path.txt'), runtime);
  const plan = prepareBridgePackage({ build });
  const before = fs.readFileSync(path.join(build, 'CMakeCache.txt'));
  const inputBefore = fs.readFileSync(path.join(path.dirname(source), 'inputs.cmake'));
  verifyOfficialRuntime.mockClear();
  withDevelopmentStage({ build, resources }, result => {
    const manifest = JSON.parse(fs.readFileSync(path.join(result.directory, 'package-manifest.json')));
    expect(manifest.development).toBe(true);
    expect(manifest.licenseReview.releaseReady).toBe(false);
    expect(result.manifestSha256).not.toBe(plan.manifestSha256);
    expect(fs.readFileSync(path.join(result.environment.NAIR_OBS_BRIDGE_RUNTIME, 'obs.dll'), 'utf8')).toBe('development obs.dll');
    expect(result.environment.NAIR_WINDOWS_ADDON).toBe(path.join(result.directory, 'nair_windows.node'));
  });
  expect(plan.manifest.development).toBeUndefined();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(build, 'CMakeCache.txt'))).toEqual(before);
  expect(fs.readFileSync(path.join(path.dirname(source), 'inputs.cmake'))).toEqual(inputBefore);
});

test('development refresh does not interpret configured inputs; strict packaging still rejects unsafe paths', () => {
  configureInputs();
  const options = { build, runtime, resources };
  withDevelopmentStage(options, () => {});
  const addon = path.join(resources, 'obs-bridge', 'obs_bridge.node');
  const before = fs.readFileSync(addon);
  const cache = path.join(build, 'CMakeCache.txt');
  put(cache, 'OBS_BRIDGE_INPUTS_FILE:FILEPATH=relative/inputs.cmake');
  const launch = jest.fn();
  expect(() => prepareBridgePackage({ build, runtime })).toThrow(/absolute/);
  withDevelopmentStage(options, launch);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.readFileSync(addon)).toEqual(before);
  expect(fs.readFileSync(cache, 'utf8')).toBe('OBS_BRIDGE_INPUTS_FILE:FILEPATH=relative/inputs.cmake');
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('setup-only resolution uses matching preset, toolchain and generated inputs', () => {
  const configured = configureInputs('node inputs.custom', false);
  withInputPreset(configured, () => {
    expect(prepareBridgePackage({ build, runtime }).manifestSha256).toBe(prepare().manifestSha256);
  });
});

test.each(['other-build', 'vendor', 'duplicate', 'inputs-directory', 'toolchain', 'old-bridge-owner', 'old-official-owner',
  'bridge-generation', 'official-generation', 'bridge-generator', 'official-generator', 'preset-recipe',
  'toolchain-generation', 'toolchain-recipe'])('rejects mismatched setup-only configuration: %s', mode => {
  const configured = configureInputs('node inputs.custom', false);
  if (mode === 'toolchain') put(path.join(configured.directory, 'toolchain.json'), JSON.stringify({ schemaVersion: 1,
    presetName: 'obs-bridge-official', inputsFile: path.join(fixture, 'unrelated', 'inputs.cmake') }));
  if (mode === 'inputs-directory') put(path.join(fixture, 'toolchain.json'), fs.readFileSync(path.join(configured.directory, 'toolchain.json')));
  if (mode.startsWith('toolchain-')) {
    const file = path.join(configured.directory, 'toolchain.json');
    const toolchain = JSON.parse(fs.readFileSync(file));
    if (mode === 'toolchain-generation') toolchain.generation = 'powershell-v1';
    else toolchain.generatorRecipe = {};
    put(file, JSON.stringify(toolchain));
  }
  withInputPreset(configured, () => {
    expect(() => prepareBridgePackage({ build, runtime })).toThrow(/preset|toolchain|layout|recipe/);
    expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  }, document => {
    const preset = document.configurePresets[0];
    if (mode === 'other-build') preset.binaryDir = path.join(build, 'other');
    if (mode === 'vendor') preset.vendor['n-air-app/obs-bridge-setup/1'].owner = 'unowned';
    if (mode === 'duplicate') document.configurePresets.push({ ...preset });
    if (mode === 'inputs-directory') preset.vendor['n-air-app/obs-bridge-setup/1'].inputsDirectory = fixture;
    const bridge = preset.vendor['n-air-app/obs-bridge-setup/1'];
    const official = preset.vendor['n-air-app/obs-official-setup/1'];
    if (mode === 'old-bridge-owner') bridge.owner = 'setup-obs-bridge.ps1';
    if (mode === 'old-official-owner') official.owner = 'setup-obs-official.ps1';
    if (mode === 'bridge-generation') delete bridge.generation;
    if (mode === 'official-generation') delete official.generation;
    if (mode === 'bridge-generator') delete bridge.generator;
    if (mode === 'official-generator') delete official.generator;
    if (mode === 'preset-recipe') official.generatorRecipe = {};
  });
});

test.each(['relative', 'duplicate', 'missing', 'cache-mismatch', 'runtime-mismatch', 'sdk-mismatch', 'expansion'])('rejects unsafe or inconsistent configured inputs: %s', mode => {
  const configured = configureInputs();
  const cacheFile = path.join(build, 'CMakeCache.txt');
  if (mode === 'relative') put(cacheFile, 'OBS_BRIDGE_INPUTS_FILE:FILEPATH=relative/inputs.cmake');
  if (mode === 'duplicate') put(cacheFile, fs.readFileSync(cacheFile, 'utf8') + '\nOBS_BRIDGE_INPUTS_FILE:FILEPATH=' + configured.inputsFile);
  if (mode === 'missing') fs.unlinkSync(configured.inputsFile);
  if (mode === 'cache-mismatch') put(cacheFile, fs.readFileSync(cacheFile, 'utf8').replace('OBS_OFFICIAL_INPUTS_DIR:STRING=' + configured.directory,
    'OBS_OFFICIAL_INPUTS_DIR:STRING=' + fixture));
  if (mode === 'runtime-mismatch' || mode === 'sdk-mismatch') {
    const key = mode === 'runtime-mismatch' ? 'OBS_RUNTIME_DIR' : 'OBS_SDK_ROOT';
    put(configured.inputsFile, fs.readFileSync(configured.inputsFile, 'utf8').replace(configured.values[key].replace(/\\/g, '/'), fixture.replace(/\\/g, '/')));
  }
  if (mode === 'expansion') put(configured.inputsFile, fs.readFileSync(configured.inputsFile, 'utf8').replace(/set\(OBS_OFFICIAL_INPUTS_DIR[^\r\n]*/, 'set(OBS_OFFICIAL_INPUTS_DIR "${untrusted}" CACHE STRING "Pinned official input" FORCE)')); // eslint-disable-line no-template-curly-in-string
  const before = fs.readFileSync(cacheFile);
  expect(() => prepareBridgePackage({ build, runtime })).toThrow();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.readFileSync(cacheFile)).toEqual(before);
});

test.each(['cache', 'inputs', 'build'])('rejects linked configured %s paths', mode => {
  const configured = configureInputs();
  if (mode === 'build') {
    const linked = path.join(fixture, 'linked-build');
    fs.symlinkSync(build, linked, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => prepareBridgePackage({ build: linked, runtime: path.join(linked, 'official-runtime', 'bin', '64bit') })).toThrow(/linked path/);
  } else {
    const file = mode === 'cache' ? path.join(build, 'CMakeCache.txt') : configured.inputsFile;
    const stat = fs.lstatSync;
    const spy = jest.spyOn(fs, 'lstatSync').mockImplementation(target => target === file
      ? { isSymbolicLink: () => true } : stat(target));
    try {
      expect(() => prepareBridgePackage({ build, runtime })).toThrow(/linked path/);
    } finally { spy.mockRestore(); }
  }
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
});

test('configured path cannot bypass build ownership or full source origin verification', () => {
  configureInputs();
  const owner = path.join(build, 'obs-official-build-owner.txt');
  const before = fs.readFileSync(owner);
  put(owner, 'unowned');
  expect(() => prepareBridgePackage({ build, runtime })).toThrow(/ownership mismatch/);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  put(owner, before);
  verifyOfficialRuntime.mockImplementation(() => { throw new Error('derived source owner mismatch'); });
  expect(() => prepareBridgePackage({ build, runtime })).toThrow(/derived source owner mismatch/);
  expect(fs.readFileSync(owner)).toEqual(before);
});

test('Node-owned explicit source and environment source are independent of configuration', () => {
  source = path.join(fixture, 'custom-node-inputs', 'obs-source');
  ownInputs(path.dirname(source));
  put(path.join(build, 'CMakeCache.txt'), 'invalid cache must not override an explicit source');
  const before = fs.readFileSync(path.join(build, 'CMakeCache.txt'));
  const explicit = prepare();
  process.env.NAIR_OBS_BRIDGE_SDK_SOURCE = source;
  expect(prepareBridgePackage({ build, runtime }).manifestSha256).toBe(explicit.manifestSha256);
  process.env.NAIR_OBS_BRIDGE_SDK_SOURCE = path.join(fixture, 'wrong', 'obs-source');
  expect(prepare().manifestSha256).toBe(explicit.manifestSha256);
  expect(fs.readFileSync(path.join(build, 'CMakeCache.txt'))).toEqual(before);
});

test.each(['legacy-build-only', 'legacy-inputs', 'old-build-owner', 'old-input-schema', 'old-recipe', 'stale-recipe', 'manifest', 'common-manifest',
  'different-identity'])('explicit build/source rejects obsolete ownership without mutation: %s', mode => {
  const configured = configureInputs(mode === 'legacy-inputs' ? 'obs-official-30.2.3-inputs' : 'inputs');
  const inputOwner = path.join(path.dirname(source), 'setup-owner.json');
  const buildOwner = path.join(build, 'obs-official-node-build-owner.json');
  if (mode === 'legacy-build-only') fs.unlinkSync(buildOwner);
  else {
    const file = mode === 'legacy-inputs' || mode === 'old-input-schema' ? inputOwner : buildOwner;
    const owner = JSON.parse(fs.readFileSync(file));
    if (mode === 'legacy-inputs' || mode === 'old-build-owner') owner.owner = 'setup-obs-official.ps1';
    if (mode === 'old-input-schema') owner.schemaVersion = 1;
    if (mode === 'old-recipe') owner.generatorRecipe = { schema: 1, generator: 'setup-obs-official.ps1', files: [] };
    if (mode === 'stale-recipe') owner.generatorRecipe.files[0].sha256 = '0'.repeat(64);
    if (mode === 'manifest') owner.manifestSha256 = '0'.repeat(64);
    if (mode === 'common-manifest') owner.commonManifestSha256 = '0'.repeat(64);
    if (mode === 'different-identity') owner.extraIdentity = 'not the input setup identity';
    put(file, JSON.stringify(owner));
  }
  const files = [inputOwner, buildOwner, path.join(build, 'obs-official-build-owner.txt'), path.join(runtime, 'obs.dll'),
    configured.inputsFile, path.join(build, 'CMakeCache.txt')];
  const before = files.map(file => fs.existsSync(file) ? fs.readFileSync(file) : undefined);
  const names = ['NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'];
  const previous = names.map(name => process.env[name]);
  try {
    names.forEach((name, index) => { process.env[name] = [build, runtime, source][index]; });
    expect(prepare).toThrow();
    expect(() => prepareBridgePackage()).toThrow();
    delete process.env.NAIR_OBS_BRIDGE_SDK_SOURCE;
    expect(() => prepareBridgePackage({ build, runtime })).toThrow();
    expect(verifyOfficialRuntime).not.toHaveBeenCalled();
    files.forEach((file, index) => {
      if (before[index] === undefined) expect(fs.existsSync(file)).toBe(false);
      else expect(fs.readFileSync(file)).toEqual(before[index]);
    });
    expect(fs.existsSync(resources)).toBe(false);
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

test.each(['relative/obs-source', path.join(root, 'not-obs-source'), path.join(root, '${untrusted}', 'obs-source')])('rejects unsafe explicit source: %s', explicit => { // eslint-disable-line no-template-curly-in-string
  expect(() => prepareBridgePackage({ build, runtime, source: explicit })).toThrow(/absolute official source path/);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
});

test('packaging includes the runtime module and excludes package-only verification scripts', () => {
  const previous = ['NAIR_OBS_BACKEND', 'NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'].map(name => process.env[name]);
  const names = ['NAIR_OBS_BACKEND', 'NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'];
  let config;
  try {
    delete process.env.NAIR_OBS_BACKEND;
    process.env.NAIR_OBS_BRIDGE_BUILD = build;
    process.env.NAIR_OBS_BRIDGE_RUNTIME = runtime;
    process.env.NAIR_OBS_BRIDGE_SDK_SOURCE = source;
    config = require('../../../electron-builder/stable.config');
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
  const packagedRoot = path.join(fixture, 'packaged-app');
  const runtimeFiles = [
    'native/obs-bridge/runtime/bridge-runtime.cjs',
    'native/obs-bridge/official/obs-official-config.cjs',
    'native/obs-bridge/official/obs-official-inputs.json',
  ];
  for (const file of runtimeFiles) {
    expect(config.files).toContain(file);
    put(path.join(packagedRoot, file), fs.readFileSync(path.join(root, file)));
  }
  const buildOnlyFiles = [
    'native/obs-bridge/scripts/obs-bridge-package.js',
    'native/obs-bridge/plugins/rtvc/verify.cjs',
    'native/obs-bridge/official/obs-bridge-official.js',
    'native/obs-bridge/plugins/obs-bridge-plugins.js',
  ];
  for (const file of buildOnlyFiles) expect(config.files).not.toContain(file);
  const packaged = require(path.join(packagedRoot, 'native', 'obs-bridge', 'runtime', 'bridge-runtime.cjs'));
  expect(typeof packaged.configurePackagedBridgeEnvironment).toBe('function');
  expect(packaged.prepareBridgePackage).toBeUndefined();
  expect(packaged.withDevelopmentStage).toBeUndefined();
});

test('copies complete assets outside asar and resolves relocated main environment', () => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  expect(verifyPackagedBridge(directory, plan.manifestSha256).licenseReview.releaseReady).toBe(true);
  expect(fs.readFileSync(path.join(directory, 'runtime', 'bin', '64bit', 'resources', 'roboto.png'), 'utf8')).toBe('resources/roboto.png');
  const environment = { PATH: 'untouched', NAIR_OBS_BRIDGE_ADDON: 'override' };
  expect(configurePackagedBridgeEnvironment(resources, metadata(plan), environment)).toBe(true);
  expect(environment.NAIR_OBS_BACKEND).toBe('bridge');
  expect(environment.NAIR_WINDOWS_ADDON).toBe(path.join(directory, 'nair_windows.node'));
  expect(environment.NAIR_OBS_BRIDGE_ADDON).toBe(path.join(directory, 'obs_bridge.node'));
  expect(environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(directory, 'runtime', 'bin', '64bit', 'obs_backend.exe'));
  expect(fs.readFileSync(path.join(path.dirname(environment.NAIR_OBS_BRIDGE_BACKEND), 'obs-ffmpeg-mux.exe'), 'utf8')).toBe('obs-ffmpeg-mux.exe');
  expect(environment.NAIR_OBS_BRIDGE_RUNTIME).toBe(path.join(directory, 'runtime', 'bin', '64bit'));
  expect(environment.PATH).toBe('untouched');
  expect(() => copyBridgePackage(plan, resources)).toThrow(/already exists/);
});

test('deployment omits OBS frontend UI and symbols only after full verification without changing build inputs', () => {
  const omitted = ['bin/64bit/obs64.exe', 'bin/64bit/obs64.pdb', 'bin/64bit/obs.pdb',
    'obs-plugins/64bit/obs-browser.pdb', 'data/obs-plugins/win-capture/graphics-hook64.pdb',
    'data/obs-scripting/64bit/_obspython.pdb', 'data/obs-studio/locale.ini',
    'data/obs-studio/locale/ja-JP.ini', 'data/obs-studio/images/obs.png', 'data/obs-studio/themes/Dark.qss'];
  const retained = ['bin/64bit/obs-frontend-api.dll', 'bin/64bit/obs-scripting.dll', 'bin/64bit/Qt6Widgets.dll',
    'bin/64bit/platforms/qwindows.dll', 'bin/64bit/ffmpeg.exe', 'bin/64bit/ffprobe.exe',
    'bin/64bit/obs-nvenc-test.exe', 'bin/64bit/obs-amf-test.exe', 'bin/64bit/obs-qsv-test.exe',
    'obs-plugins/64bit/obs-browser-page.exe', 'obs-plugins/64bit/obs-vst.dll',
    'data/obs-plugins/obs-browser/icudtl.dat', 'data/obs-plugins/win-capture/inject-helper64.exe',
    'data/obs-plugins/win-capture/get-graphics-offsets32.exe', 'data/obs-plugins/win-capture/graphics-hook32.dll',
    'data/obs-plugins/obs-vst/locale/ja-JP.ini', 'data/libobs/default.effect',
    'data/obs-studio/license/gpl.txt', 'data/obs-studio/authors/obs.txt',
    'data/obs-studio/OBSPublicRSAKey.pem', 'licenses/sdk/symbols.pdb'];
  const originalVerify = verifyOfficialRuntime.getMockImplementation();
  const runtimeRoot = path.join(build, 'official-runtime');
  const files = [...omitted, ...retained].map(relative => {
    const from = path.join(runtimeRoot, relative);
    put(from, relative);
    return { from, path: relative, sha256: hash(Buffer.from(relative)) };
  });
  verifyOfficialRuntime.mockImplementation((...args) => {
    const verified = originalVerify(...args);
    return { ...verified, files: [...verified.files, ...files] };
  });
  const plan = prepare();
  expect(verifyOfficialRuntime).toHaveBeenCalledWith(path.dirname(source), runtimeRoot);
  const directory = copyBridgePackage(plan, resources);
  for (const relative of omitted) {
    expect(plan.manifest.files.some(file => file.path === path.join('runtime', relative))).toBe(false);
    expect(fs.existsSync(path.join(directory, 'runtime', relative))).toBe(false);
  }
  for (const relative of retained) {
    expect(fs.readFileSync(path.join(directory, 'runtime', relative), 'utf8')).toBe(relative);
  }
  for (const file of files) expect(hash(fs.readFileSync(file.from))).toBe(file.sha256);
  expect(verifyPackagedBridge(directory, plan.manifestSha256).licenseReview.releaseReady).toBe(true);
  // Trimming must never hide a verification failure in an omitted asset.
  verifyOfficialRuntime.mockImplementation(() => { throw new Error('official origin mismatch bin/64bit/obs64.exe'); });
  expect(prepare).toThrow(/official origin mismatch/);
  // Unmanifested obsolete assets still fail the strict deployed inventory check.
  put(path.join(directory, 'runtime', omitted[0]), omitted[0]);
  expect(() => verifyPackagedBridge(directory, plan.manifestSha256)).toThrow(/unexpected or missing/);
});

test('official package plan retains plugin registry, input pins and owned patches as build notices', () => {
  const plan = prepare();
  for (const file of [
    'plugins/deploy-registry.json',
    'plugins/ndi/inputs.json',
    'plugins/motion/inputs.json',
    'plugins/motion/README.md',
    'plugins/ndi/README.md',
    'plugins/spout/README.md',
    'plugins/rtvc/inputs.json',
    'plugins/spout/inputs.json',
  ]) {
    const asset = plan.assets.find(asset => asset.path === path.join('licenses', 'build-inputs', file));
    const original = path.join(root, 'native', 'obs-bridge', file);
    expect(asset.from).toBe(original);
    expect(asset.sha256).toBe(hash(fs.readFileSync(original)));
    expect(plan.manifest.files).toContainEqual({ path: asset.path, sha256: asset.sha256 });
  }
  for (const file of ['obs-upstream-preview-inputs.json']) {
    expect(plan.assets.some(asset => asset.path === path.join('licenses', 'build-inputs', file))).toBe(true);
  }
});

test('uses the CMake-selected runtime unless explicitly overridden', () => {
  put(path.join(build, 'bridge-runtime-path.txt'), runtime + '\n');
  expect(prepareBridgePackage({ build, source }).manifestSha256).toBe(prepare().manifestSha256);
  put(path.join(build, 'bridge-runtime-path.txt'), path.join(build, 'nonexistent-runtime'));
  expect(() => prepareBridgePackage({ build, source })).toThrow();
  expect(prepare().manifestSha256).toBeDefined();
  put(path.join(build, 'bridge-runtime-path.txt'), 'relative-runtime\n');
  expect(() => prepareBridgePackage({ build, source })).toThrow(/absolute/);
});

test('runtime is never inferred from a legacy or official build directory', () => {
  const previous = process.env.NAIR_OBS_BRIDGE_RUNTIME;
  delete process.env.NAIR_OBS_BRIDGE_RUNTIME;
  try {
    expect(() => prepareBridgePackage({ build, source })).toThrow(/native:setup/);
    expect(() => prepareBridgePackage({ build, source, runtime: 'relative-runtime' })).toThrow(/absolute/);
  } finally {
    if (previous === undefined) delete process.env.NAIR_OBS_BRIDGE_RUNTIME;
    else process.env.NAIR_OBS_BRIDGE_RUNTIME = previous;
  }
});

test('legacy selection and missing bridge metadata fail without mutating environment', () => {
  const environment = { NAIR_OBS_BACKEND: 'osn' };
  expect(() => configurePackagedBridgeEnvironment('missing', {}, environment)).toThrow(/only the official bridge/);
  expect(environment).toEqual({ NAIR_OBS_BACKEND: 'osn' });
  expect(() => configurePackagedBridgeEnvironment('missing', {}, {})).toThrow(/metadata is required/);
});

test.each([undefined, '', 'explicit-runtime'])('official startup preserves explicit NDI directory %s', explicit => {
  const directory = path.join(resources, 'obs-bridge');
  const files = ['obs_bridge.node', 'nair_windows.node', 'runtime/bin/64bit/obs_backend.exe', 'runtime/bin/64bit/obs.dll',
    'runtime/bin/64bit/official-runtime-provenance.json'].map(file => path.normalize(file));
  for (const file of files) put(path.join(directory, file), file);
  const manifestBytes = Buffer.from(JSON.stringify({ version: 1, backend: 'bridge', supplier: 'official',
    runtimeDirectory: 'runtime/bin/64bit', files: files.map(file => ({ path: file, sha256: hash(Buffer.from(file)) })) }));
  put(path.join(directory, 'package-manifest.json'), manifestBytes);
  const programFiles = path.join(fixture, 'external-program-files');
  const ndi = path.join(programFiles, 'NDI', 'NDI 6 Runtime', 'v6');
  put(path.join(ndi, 'Processing.NDI.Lib.x64.dll'), 'external proprietary runtime');
  const environment = { ProgramFiles: programFiles, NDI_RUNTIME_DIR_V5: explicit };
  configurePackagedBridgeEnvironment(resources, metadata({ manifestSha256: hash(manifestBytes) }), environment);
  expect(environment.NDI_RUNTIME_DIR_V5).toBe(explicit === undefined ? ndi : explicit);
  expect(fs.existsSync(path.join(directory, 'Processing.NDI.Lib.x64.dll'))).toBe(false);
});

test.each(['mux-sdk-provenance.json', 'upstream-runtime-provenance.json', undefined])('rejects unsupported runtime marker %s', marker => {
  fs.unlinkSync(path.join(runtime, 'official-runtime-provenance.json'));
  if (marker) put(path.join(runtime, marker), '{}');
  expect(prepare).toThrow(/only official runtime provenance/);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
});

test('rejects missing addon and runtime assets', () => {
  fs.unlinkSync(path.join(build, 'obs_bridge.node'));
  expect(prepare).toThrow();
  put(path.join(build, 'obs_bridge.node'), 'addon');
  fs.unlinkSync(path.join(runtime, 'resources', 'roboto.png'));
  expect(prepare).toThrow();
});

test('Windows addon is a required hashed package asset', () => {
  const addon = path.join(build, 'nair_windows.node');
  const plan = prepare();
  expect(plan.manifest.files).toContainEqual({ path: 'nair_windows.node', sha256: hash(fs.readFileSync(addon)) });
  fs.unlinkSync(addon);
  expect(prepare).toThrow(/nair_windows\.node/);
  expect(() => copyBridgePackage(plan, resources)).toThrow(/nair_windows\.node/);
});

test('Windows addon changed after preparation cannot be copied', () => {
  const plan = prepare();
  put(path.join(build, 'nair_windows.node'), 'modified');
  expect(() => copyBridgePackage(plan, resources)).toThrow(/build input changed nair_windows\.node/);
});

test('package plan uses verified runtime hashes but copy still detects subsequent changes', () => {
  const verify = verifyOfficialRuntime.getMockImplementation();
  verifyOfficialRuntime.mockImplementation((...args) => {
    const result = verify(...args);
    result.files = result.files.map(file => ({ ...file, sha256: hash(fs.readFileSync(file.from)) }));
    return result;
  });
  const plan = prepare();
  const file = path.join(runtime, 'obs.dll');
  const asset = plan.assets.find(asset => asset.from === file);
  expect(asset.sha256).toBe(hash(Buffer.from('obs.dll')));
  put(file, 'modified');
  expect(() => copyBridgePackage(plan, resources)).toThrow(/build input changed/);
});

test('rejects runtime directory junctions before following them', () => {
  const linked = path.join(fixture, 'linked-runtime');
  fs.symlinkSync(runtime, linked, process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => prepareBridgePackage({ build, runtime: linked, source })).toThrow(/invalid official runtime layout/);
});

test('rejects stale official owner and propagates full runtime verification failure', () => {
  put(path.join(build, 'obs-official-build-owner.txt'), 'wrong');
  expect(prepare).toThrow(/ownership mismatch/);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  put(path.join(build, 'obs-official-build-owner.txt'), hash(fs.readFileSync(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'))));
  verifyOfficialRuntime.mockImplementation(() => { throw new Error('Official OBS: input inventory mismatch'); });
  expect(prepare).toThrow(/input inventory mismatch/);
});

test('detects build products changed between validation and copying', () => {
  const plan = prepare();
  put(path.join(build, 'obs_backend.exe'), 'changed');
  expect(() => copyBridgePackage(plan, resources)).toThrow(/input changed/);
});

test.each(['modified', 'missing', 'extra', 'manifest'])('fails closed for %s packaged asset', mode => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  if (mode === 'modified') put(path.join(directory, 'obs_bridge.node'), 'changed');
  if (mode === 'missing') fs.unlinkSync(path.join(directory, 'runtime', 'bin', '64bit', 'obs_backend.exe'));
  if (mode === 'extra') put(path.join(directory, 'runtime', 'extra.dll'), 'extra');
  if (mode === 'manifest') put(path.join(directory, 'package-manifest.json'), '{}');
  const environment = {};
  expect(() => configurePackagedBridgeEnvironment(resources, metadata(plan), environment)).toThrow();
  expect(environment).toEqual({});
});

test('rejects escaping manifest paths even when its digest is supplied', () => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  const file = path.join(directory, 'package-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file));
  manifest.files[0].path = '..\\outside';
  const bytes = Buffer.from(JSON.stringify(manifest));
  put(file, bytes);
  expect(() => verifyPackagedBridge(directory, hash(bytes))).toThrow(/unsafe manifest path/);
});

test('official builder channels retain their publishers; local packaging never publishes', async () => {
  const previous = process.env.NAIR_OBS_BACKEND;
  const previousPublish = process.env.INTERNAL_PUBLISH_URL;
  const plan = prepare();
  try {
    delete process.env.NAIR_OBS_BACKEND;
    jest.doMock('./obs-bridge-package', () => ({ prepareBridgePackage: () => plan, assertPublicationReady, copyBridgePackage }));
    for (const name of ['stable', 'unstable', 'local', 'internal-stable', 'internal-unstable']) {
      process.env.INTERNAL_PUBLISH_URL = 'https://example.invalid';
      let config;
      jest.isolateModules(() => { config = require(`../../../electron-builder/${name}.config`); });
      const urls = {
        stable: 'https://n-air-app.nicovideo.jp/download/windows',
        unstable: 'https://n-air-app.nicovideo.jp/download/windows-unstable',
        'internal-stable': 'https://example.invalid/windows',
        'internal-unstable': 'https://example.invalid/windows-unstable',
      };
      expect(config.extraMetadata.nairObsBackend).toBe('bridge');
      expect(config.extraMetadata.nairObsBridge.manifestSha256).toBe(plan.manifestSha256);
      expect(config.files).toEqual(expect.arrayContaining(['!node_modules/obs-studio-node/**', '!node_modules/crash-handler/**']));
      if (name === 'local') {
        expect(config.publish).toBeFalsy();
        expect(config.beforePack).toBeUndefined();
      } else {
        expect(config.publish).toMatchObject({ provider: 'generic', url: urls[name] });
        await expect(config.beforePack()).resolves.toBeUndefined();
        plan.manifest.licenseReview.releaseReady = false;
        try {
          await expect(config.beforePack()).rejects.toThrow(/publication is blocked/);
        } finally {
          plan.manifest.licenseReview.releaseReady = true;
        }
      }
    }
    for (const backend of ['osn', 'invalid']) {
      process.env.NAIR_OBS_BACKEND = backend;
      jest.isolateModules(() => {
        expect(() => require('../../../electron-builder/stable.config')).toThrow(/Only the official OBS bridge/);
      });
    }
  } finally {
    if (previous === undefined) delete process.env.NAIR_OBS_BACKEND;
    else process.env.NAIR_OBS_BACKEND = previous;
    if (previousPublish === undefined) delete process.env.INTERNAL_PUBLISH_URL;
    else process.env.INTERNAL_PUBLISH_URL = previousPublish;
    jest.dontMock('./obs-bridge-package');
  }
});

test('strict official packages allow publication without changing their manifest', () => {
  const plan = prepare();
  const before = Buffer.from(plan.manifestBytes);
  expect(plan.manifest.licenseReview.releaseReady).toBe(true);
  expect(() => assertPublicationReady(plan)).not.toThrow();
  expect(plan.manifestBytes).toEqual(before);
  expect(plan.manifest.licenseReview.releaseReady).toBe(true);
});

test.each([
  { supplier: 'official', licenseReview: { releaseReady: false } },
  { supplier: 'official' },
  { supplier: 'streamlabs', licenseReview: { releaseReady: true } },
])('publication rejects an unapproved or unofficial manifest: %j', manifest => {
  expect(() => assertPublicationReady({ manifest })).toThrow(/publication is blocked/);
});

test('development stages are rejected by strict verification, configuration, copying and publication', () => {
  const strict = prepare();
  withDevelopmentStage({ build, resources }, result => {
    const manifestBytes = fs.readFileSync(path.join(result.directory, 'package-manifest.json'));
    const manifest = JSON.parse(manifestBytes);
    const environment = { PATH: 'untouched', NAIR_WINDOWS_ADDON: 'inherited' };
    expect(() => verifyPackagedBridge(result.directory, result.manifestSha256)).toThrow(/development stages are not trusted packages/);
    expect(() => configurePackagedBridgeEnvironment(resources, { ...metadata(result), development: true }, environment)).toThrow(/development stages are not trusted packages/);
    expect(environment).toEqual({ PATH: 'untouched', NAIR_WINDOWS_ADDON: 'inherited' });
    const destination = path.join(fixture, 'forbidden-package');
    // Either representation marking the plan as development must block copying.
    for (const plan of [{ ...strict, manifest }, { ...strict, manifestBytes }]) {
      expect(() => copyBridgePackage(plan, destination)).toThrow(/development plans are not trusted packages/);
      expect(fs.existsSync(destination)).toBe(false);
    }
    expect(() => assertPublicationReady({ manifest })).toThrow(/publication is blocked/);
    expect(() => assertPublicationReady({ manifest: { ...manifest, licenseReview: { releaseReady: true } } })).toThrow(/publication is blocked/);
  });
  expect(verifyOfficialRuntime).toHaveBeenCalledTimes(1);
});

test.each(['missing-runtime', 'linked-runtime', 'missing-marker', 'invalid-marker', 'wrong-version', 'missing-asset'])('development preparation rejects %s without changing an existing stage', mode => {
  const options = { build, resources };
  withDevelopmentStage(options, () => {});
  const directory = path.join(resources, 'obs-bridge');
  const files = ['obs_bridge.node', 'package-manifest.json', '../.obs-bridge-stage.json'];
  const before = files.map(file => fs.readFileSync(path.join(directory, file)));
  const runtimeRoot = path.join(build, 'development-runtime');
  const marker = path.join(developmentRuntime, 'official-runtime-provenance.json');
  if (mode === 'missing-runtime') fs.rmSync(runtimeRoot, { recursive: true });
  if (mode === 'linked-runtime') {
    const original = path.join(build, 'preserved-development-runtime');
    fs.renameSync(runtimeRoot, original);
    fs.symlinkSync(original, runtimeRoot, process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (mode === 'missing-marker') fs.unlinkSync(marker);
  if (mode === 'invalid-marker') put(marker, '{}');
  if (mode === 'wrong-version') put(marker, JSON.stringify({ supplier: 'official', version: '0.0.0' }));
  if (mode === 'missing-asset') fs.unlinkSync(path.join(build, 'nair_windows.node'));
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  files.forEach((file, index) => expect(fs.readFileSync(path.join(directory, file))).toEqual(before[index]));
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('normal launch delegates stage verification to Electron while holding the stage lease', () => {
  const { configureDevelopmentBridgeStartup } = require('../runtime/bridge-runtime.cjs');
  const options = { build, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  withDevelopmentStage({ ...options, verifyInElectron: true }, ({ directory, environment }) => {
    expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(true);
    expect(environment.NAIR_WINDOWS_ADDON).toBeUndefined();
    const launchEnv = { ...environment, NAIR_WINDOWS_ADDON: 'inherited' };
    configureDevelopmentBridgeStartup(launchEnv);
    expect(launchEnv.NAIR_WINDOWS_ADDON).toBe(path.join(directory, 'nair_windows.node'));
    put(path.join(directory, 'nair_windows.node'), 'changed');
  });
  withDevelopmentStage({ ...options, verifyInElectron: true }, ({ environment }) => {
    expect(() => configureDevelopmentBridgeStartup(environment)).toThrow(/asset hash mismatch/);
  });
  expect(() => withDevelopmentStage(options, () => {})).toThrow(/asset hash mismatch/);
});

test('development reuse rejects publication-ready manifests even with a matching receipt digest', () => {
  const options = { build, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  const manifestFile = path.join(resources, 'obs-bridge', 'package-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  manifest.licenseReview.releaseReady = true;
  const bytes = Buffer.from(JSON.stringify(manifest));
  put(manifestFile, bytes);
  put(path.join(resources, '.obs-bridge-stage.json'), JSON.stringify({ version: 1, build, manifestSha256: hash(bytes) }));
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow(/development publication must remain blocked/);
  expect(launch).not.toHaveBeenCalled();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('development stage refreshes assets, removes obsolete files and leases during launch', () => {
  const options = { build, runtime, source, resources };
  put(path.join(developmentRuntime, 'obsolete.dll'), 'obsolete');
  withDevelopmentStage(options, result => {
    expect(result.environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(result.directory, 'runtime', 'bin', '64bit', 'obs_backend.exe'));
    expect(() => withDevelopmentStage(options, () => {})).toThrow();
    expect(fs.readFileSync(path.join(result.environment.NAIR_OBS_BRIDGE_RUNTIME, 'obsolete.dll'), 'utf8')).toBe('obsolete');
  });
  fs.unlinkSync(path.join(developmentRuntime, 'obsolete.dll'));
  put(path.join(build, 'nair_windows.node'), 'windows addon');
  withDevelopmentStage(options, result => {
    expect(fs.existsSync(path.join(result.environment.NAIR_OBS_BRIDGE_RUNTIME, 'obsolete.dll'))).toBe(false);
    expect(fs.readFileSync(path.join(result.directory, 'nair_windows.node'), 'utf8')).toBe('windows addon');
  });
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('a failed owner record write never publishes a lease', () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  const launch = jest.fn();
  const write = fs.writeFileSync;
  const spy = jest.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
    if (data !== JSON.stringify({ pid: process.pid })) return write(file, data, options);
    write(file, Buffer.alloc(data.length), options);
    expect(fs.existsSync(lease)).toBe(false);
    throw new Error('owner record write interrupted');
  });
  try {
    expect(() => withDevelopmentStage({ build, resources }, launch)).toThrow('owner record write interrupted');
    expect(launch).not.toHaveBeenCalled();
    expect(fs.readdirSync(resources)).toEqual([]);
  } finally { spy.mockRestore(); }
});

const windowsTest = process.platform === 'win32' ? test : test.skip;

function exitedPid() {
  const result = childProcess.spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
  expect(result.status).toBe(0);
  return Number(result.stdout.trim());
}

function recoverLease(electron = path.join(fixture, 'unused-electron.exe')) {
  return childProcess.spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'recover-stage-lease.ps1'),
    '-Resources', resources, '-Electron', electron,
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
}

windowsTest('startup recovers an abandoned lease, verifies the stage and releases the new lease', () => {
  const options = { build, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  const lease = path.join(resources, '.obs-bridge-lease');
  put(lease, JSON.stringify({ pid: exitedPid() }));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const launch = jest.fn(() => {
    expect(JSON.parse(fs.readFileSync(lease, 'utf8')).pid).toBe(process.pid);
    expect(() => withDevelopmentStage(options, jest.fn())).toThrow(/in use by launcher PID/);
    return 7;
  });
  try {
    expect(withDevelopmentStage(options, launch)).toBe(7);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('recovered an abandoned lease'));
    expect(fs.existsSync(lease)).toBe(false);
  } finally { warning.mockRestore(); }
});

windowsTest('recovery refuses a live lease owner without changing its lease', () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  const bytes = JSON.stringify({ pid: process.pid });
  put(lease, bytes);
  const result = recoverLease();
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/in use by launcher PID/);
  expect(fs.readFileSync(lease, 'utf8')).toBe(bytes);
});

windowsTest('recovery refuses a surviving application even when the launcher has exited', () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  const bytes = JSON.stringify({ pid: exitedPid() });
  put(lease, bytes);
  const result = recoverLease(process.execPath);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/Stage may still be in use/);
  expect(fs.readFileSync(lease, 'utf8')).toBe(bytes);
});

windowsTest('recovery refuses a surviving executable inside the stage', async () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  const bytes = JSON.stringify({ pid: exitedPid() });
  put(lease, bytes);
  const executable = path.join(resources, 'obs-bridge', 'runtime', 'obs_backend.exe');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.copyFileSync(process.execPath, executable);
  const child = childProcess.spawn(executable, ['-e', 'console.log("ready"); setTimeout(() => {}, 60000)'], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Stage fixture exited before readiness')));
    });
    const result = await new Promise(resolve => {
      childProcess.execFile('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(__dirname, 'recover-stage-lease.ps1'),
        '-Resources', resources, '-Electron', path.join(fixture, 'unused-electron.exe'),
      ], { encoding: 'utf8', windowsHide: true, timeout: 30000 }, (error, stdout, stderr) => {
        resolve({ status: error ? error.code : 0, stdout, stderr });
      });
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Stage may still be in use by obs_backend.exe/);
    expect(fs.readFileSync(lease, 'utf8')).toBe(bytes);
  } finally {
    child.kill();
    await closed;
  }
}, 35000);

windowsTest.each(['', '{', '\0'.repeat(13), '{}', '{"pid":0}', '{"pid":"123"}'])('recovery preserves an invalid lease: %j', bytes => {
  const lease = path.join(resources, '.obs-bridge-lease');
  put(lease, bytes);
  const launch = jest.fn();
  expect(() => withDevelopmentStage({ build, resources }, launch)).toThrow(/cannot recover the existing lease: Invalid lease/);
  expect(launch).not.toHaveBeenCalled();
  expect(fs.readFileSync(lease, 'utf8')).toBe(bytes);
});

windowsTest('failed process inspection preserves the lease and prevents launch', () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  const bytes = JSON.stringify({ pid: exitedPid() });
  put(lease, bytes);
  const spawn = jest.spyOn(childProcess, 'spawnSync').mockReturnValue({ status: 1, stderr: 'CIM access denied' });
  // Reload to capture the mocked inspection call without altering real filesystem verification.
  const launch = jest.fn();
  try {
    jest.isolateModules(() => {
      const isolated = require('./obs-bridge-package');
      expect(() => isolated.withDevelopmentStage({ build, resources }, launch)).toThrow(/CIM access denied/);
    });
    expect(launch).not.toHaveBeenCalled();
    expect(fs.readFileSync(lease, 'utf8')).toBe(bytes);
  } finally { spawn.mockRestore(); }
});

windowsTest('a competing launcher acquiring the recovered lease is never overwritten', () => {
  const lease = path.join(resources, '.obs-bridge-lease');
  put(lease, JSON.stringify({ pid: exitedPid() }));
  const competitor = JSON.stringify({ pid: process.pid });
  const spawn = jest.spyOn(childProcess, 'spawnSync').mockImplementation(() => {
    fs.unlinkSync(lease);
    fs.writeFileSync(lease, competitor, { flag: 'wx' });
    return { status: 0 };
  });
  const launch = jest.fn();
  try {
    jest.isolateModules(() => {
      const isolated = require('./obs-bridge-package');
      expect(() => isolated.withDevelopmentStage({ build, resources }, launch)).toThrow(/another process acquired/);
    });
    expect(launch).not.toHaveBeenCalled();
    expect(fs.readFileSync(lease, 'utf8')).toBe(competitor);
  } finally { spawn.mockRestore(); }
});

test('development compile reuses matching current build without copying or replacing stage', () => {
  const options = { build, runtime, source, resources, reuseMatchingBuild: true };
  withDevelopmentStage(options, () => {});
  verifyOfficialRuntime.mockClear();
  const copy = jest.spyOn(fs, 'copyFileSync');
  const rename = jest.spyOn(fs, 'renameSync');
  try {
    withDevelopmentStage(options, () => {});
    expect(verifyOfficialRuntime).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
  } finally { copy.mockRestore(); rename.mockRestore(); }
});

test('development compile deploys changed current build in the same directory', () => {
  const options = { build, runtime, source, resources, reuseMatchingBuild: true };
  let before;
  withDevelopmentStage(options, result => { before = result.manifestSha256; });
  put(path.join(build, 'obs_backend.exe'), 'changed backend');
  withDevelopmentStage(options, result => {
    expect(result.manifestSha256).not.toBe(before);
    expect(fs.readFileSync(result.environment.NAIR_OBS_BRIDGE_BACKEND, 'utf8')).toBe('changed backend');
  });
});

test.each(['damaged stage', 'invalid build'])('development compile matching reuse rejects %s without launch', mode => {
  const options = { build, runtime, source, resources, reuseMatchingBuild: true };
  withDevelopmentStage(options, () => {});
  if (mode === 'damaged stage') put(path.join(resources, 'obs-bridge', 'obs_bridge.node'), 'modified');
  else put(path.join(developmentRuntime, 'official-runtime-provenance.json'), JSON.stringify({ supplier: 'upstream', version: '30.2.3' }));
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('development startup reuses verified stage without reading or copying build products', () => {
  const options = { build, runtime, source, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  const addon = path.join(resources, 'obs-bridge', 'obs_bridge.node');
  const windowsAddon = path.join(resources, 'obs-bridge', 'nair_windows.node');
  const before = fs.statSync(addon).mtimeMs;
  fs.unlinkSync(path.join(build, 'obs_bridge.node'));
  fs.unlinkSync(path.join(build, 'nair_windows.node'));
  withDevelopmentStage(options, result => {
    expect(result.environment.NAIR_OBS_BRIDGE_ADDON).toBe(addon);
    expect(result.environment.NAIR_WINDOWS_ADDON).toBe(windowsAddon);
    expect(fs.statSync(addon).mtimeMs).toBe(before);
    expect(() => withDevelopmentStage(options, jest.fn())).toThrow();
  });
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test.each(['asset', 'manifest', 'receipt', 'pending'])('reuse fails closed for damaged stage %s', mode => {
  const options = { build, runtime, source, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  if (mode === 'asset') put(path.join(resources, 'obs-bridge', 'obs_bridge.node'), 'modified');
  if (mode === 'manifest') put(path.join(resources, 'obs-bridge', 'package-manifest.json'), '{}');
  if (mode === 'receipt') put(path.join(resources, '.obs-bridge-stage.json'), '{}');
  if (mode === 'pending') put(path.join(resources, '.obs-bridge-pending', 'partial'), 'partial');
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('reuse restages when the selected build directory changes', () => {
  const options = { build, runtime, source, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  const receiptPath = path.join(resources, '.obs-bridge-stage.json');
  const receipt = JSON.parse(fs.readFileSync(receiptPath));
  put(receiptPath, JSON.stringify({ ...receipt, build: path.join(build, 'other-build') }));
  put(path.join(build, 'nair_windows.node'), 'new native addon');
  withDevelopmentStage(options, result => {
    expect(fs.readFileSync(path.join(result.directory, 'nair_windows.node'), 'utf8')).toBe('new native addon');
  });
  expect(JSON.parse(fs.readFileSync(receiptPath)).build).toBe(path.resolve(build));
});

test('failed development preparation never calls launch or destroys existing stage', () => {
  const options = { build, runtime, source, resources };
  withDevelopmentStage(options, () => {});
  const before = fs.readFileSync(path.join(resources, 'obs-bridge', 'obs_bridge.node'));
  fs.unlinkSync(path.join(build, 'obs_bridge.node'));
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(fs.readFileSync(path.join(resources, 'obs-bridge', 'obs_bridge.node'))).toEqual(before);
});

test.each(['streamlabs', 'upstream', 'missing-supplier', 'missing-marker', 'flat-runtime'])('rejects old or incomplete packaged runtime and stage reuse: %s', mode => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  if (mode === 'streamlabs' || mode === 'upstream') plan.manifest.supplier = mode;
  if (mode === 'missing-supplier') delete plan.manifest.supplier;
  if (mode === 'flat-runtime') plan.manifest.runtimeDirectory = 'runtime';
  if (mode === 'missing-marker') {
    const marker = path.join('runtime', 'bin', '64bit', 'official-runtime-provenance.json');
    plan.manifest.files = plan.manifest.files.filter(file => file.path !== marker);
    fs.unlinkSync(path.join(directory, marker));
  }
  const bytes = Buffer.from(JSON.stringify(plan.manifest));
  put(path.join(directory, 'package-manifest.json'), bytes);
  put(path.join(resources, '.obs-bridge-stage.json'), JSON.stringify({ version: 1, build, manifestSha256: hash(bytes) }));
  const environment = {};
  expect(() => configurePackagedBridgeEnvironment(resources, metadata({ manifestSha256: hash(bytes) }), environment)).toThrow();
  expect(environment).toEqual({});
  const launch = jest.fn();
  verifyOfficialRuntime.mockClear();
  expect(() => withDevelopmentStage({ build, resources, reuseExisting: true }, launch)).toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test.each([undefined, 'current', 'streamlabs', 'upstream', 'invalid', 'official-incomplete', 'old-owner', 'official'])('selection is validated before staging: %s', supplier => {
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const stat = fs.lstatSync;
  const spies = [
    jest.spyOn(fs, 'existsSync').mockImplementation(file => file === selectionFile ? supplier !== undefined : exists(file)),
    jest.spyOn(fs, 'lstatSync').mockImplementation(file => file === selectionFile
      ? { isFile: () => true, isSymbolicLink: () => false }
      : file === path.dirname(selectionFile) ? { isDirectory: () => true, isSymbolicLink: () => false } : stat(file)),
    jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => file === selectionFile
      ? JSON.stringify(supplier === 'official-incomplete' ? { supplier: 'official', binaryDirectory: build }
        : { schemaVersion: 1, owner: supplier === 'old-owner' ? 'setup-obs-bridge.ps1' : 'setup-obs-bridge.cjs',
          presetName: 'obs-bridge-official', version: '30.2.3',
          supplier: supplier === 'old-owner' ? 'official' : supplier, binaryDirectory: build }) : read(file, ...args)),
  ];
  const previous = process.env.NAIR_OBS_BRIDGE_BUILD;
  delete process.env.NAIR_OBS_BRIDGE_BUILD;
  try {
    if (supplier === 'official') {
      expect(prepareBridgePackage({ runtime, source }).manifest.supplier).toBe('official');
      withDevelopmentStage({ runtime, source, resources }, result => {
        expect(result.environment.NAIR_OBS_BRIDGE_RUNTIME).toBe(path.join(result.directory, 'runtime', 'bin', '64bit'));
      });
      return;
    }
    expect(() => prepareBridgePackage({ runtime, source })).toThrow(/native:setup/);
    const launch = jest.fn();
    expect(() => withDevelopmentStage({ resources, reuseExisting: true }, launch)).toThrow(/native:setup/);
    expect(launch).not.toHaveBeenCalled();
    expect(fs.existsSync(resources)).toBe(false);
  } finally {
    spies.forEach(spy => spy.mockRestore());
    if (previous === undefined) delete process.env.NAIR_OBS_BRIDGE_BUILD;
    else process.env.NAIR_OBS_BRIDGE_BUILD = previous;
  }
});

test('explicit environment paths cannot bypass official runtime provenance', () => {
  const names = ['NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'];
  const previous = names.map(name => process.env[name]);
  names.forEach((name, index) => { process.env[name] = [build, runtime, source][index]; });
  try {
    expect(prepareBridgePackage().manifest.supplier).toBe('official');
    fs.unlinkSync(path.join(runtime, 'official-runtime-provenance.json'));
    put(path.join(runtime, 'upstream-runtime-provenance.json'), '{}');
    expect(() => prepareBridgePackage()).toThrow(/only official runtime provenance/);
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

test('stage interruption leaves launch disabled and requires inspection before retry', () => {
  const options = { build, runtime, source, resources };
  const launch = jest.fn();
  put(path.join(resources, '.obs-bridge-pending', 'partial'), 'partial');
  expect(() => withDevelopmentStage(options, launch)).toThrow(/incomplete/);
  expect(launch).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test.each([undefined, '', '0', 'build-path-override'])('Windows addon is mandatory regardless of inherited toggle %s', inherited => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  const environment = inherited === undefined ? {} : { NAIR_WINDOWS_ADDON: inherited };
  configurePackagedBridgeEnvironment(resources, metadata(plan), environment);
  expect(environment.NAIR_WINDOWS_ADDON).toBe(path.join(directory, 'nair_windows.node'));
  put(environment.NAIR_WINDOWS_ADDON, 'modified');
  expect(() => configurePackagedBridgeEnvironment(resources, metadata(plan), environment)).toThrow(/hash/);
});

test.each(['missing', 'modified', 'unlisted', 'omitted'])('Windows addon fails closed without build fallback: %s', mode => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  const addon = path.join(directory, 'nair_windows.node');
  if (mode === 'missing' || mode === 'omitted') fs.unlinkSync(addon);
  if (mode === 'modified') put(addon, 'modified');
  let digest = plan.manifestSha256;
  if (mode === 'unlisted' || mode === 'omitted') {
    plan.manifest.files = plan.manifest.files.filter(file => file.path !== 'nair_windows.node');
    const bytes = Buffer.from(JSON.stringify(plan.manifest));
    put(path.join(directory, 'package-manifest.json'), bytes);
    digest = hash(bytes);
  }
  put(path.join(resources, '.obs-bridge-stage.json'), JSON.stringify({ version: 1, build, manifestSha256: digest }));
  const environment = { NAIR_WINDOWS_ADDON: path.join(build, 'nair_windows.node'), PATH: 'untouched' };
  const before = { ...environment };
  expect(() => configurePackagedBridgeEnvironment(resources, metadata({ manifestSha256: digest }), environment)).toThrow(/nair_windows\.node/);
  expect(environment).toEqual(before);
  const launch = jest.fn();
  verifyOfficialRuntime.mockClear();
  expect(() => withDevelopmentStage({ build, resources, reuseExisting: true }, launch)).toThrow(/nair_windows\.node/);
  expect(launch).not.toHaveBeenCalled();
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('stage refuses junction roots rather than replacing files outside the stage', () => {
  const link = path.join(fixture, 'linked');
  fs.mkdirSync(resources, { recursive: true });
  fs.symlinkSync(resources, link, 'junction');
  expect(() => withDevelopmentStage({ build, runtime, source, resources: link }, jest.fn())).toThrow(/symlink/);
  expect(fs.readdirSync(resources)).toEqual([]);
});
