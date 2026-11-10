const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

jest.mock('./obs-bridge-official', () => ({
  ...jest.requireActual('./obs-bridge-official'),
  verifyOfficialRuntime: jest.fn(),
}));
const { verifyOfficialRuntime } = require('./obs-bridge-official');
const { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment, withDevelopmentStage, assertPublicationReady } = require('./obs-bridge-package');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const root = path.resolve(__dirname, '..');
const inputs = require('../scripts/obs-official-inputs.json');
let fixture;
let build;
let runtime;
let source;
let resources;

function put(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
function prepare() { return prepareBridgePackage({ build, runtime, source }); }
function metadata(plan) {
  return { nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 } };
}

beforeEach(() => {
  fixture = fs.mkdtempSync(path.join(root, '.bridge-package-test-'));
  build = path.join(fixture, 'build');
  runtime = path.join(build, 'official-runtime', 'bin', '64bit');
  source = path.join(fixture, 'inputs', 'obs-source');
  resources = path.join(fixture, 'resources');
  for (const file of ['obs_bridge.node', 'obs_backend.exe', 'nair_windows.node']) put(path.join(build, file), file);
  for (const file of ['obs.dll', 'obs-ffmpeg-mux.exe', 'official-runtime-provenance.json', 'resources/roboto.png']) {
    put(path.join(runtime, file), file);
  }
  put(path.join(build, 'obs-official-build-owner.txt'), hash(fs.readFileSync(path.join(root, 'scripts', 'obs-official-inputs.json'))));
  verifyOfficialRuntime.mockReset();
  verifyOfficialRuntime.mockImplementation((inputsDirectory, runtimeRoot) => {
    expect(inputsDirectory).toBe(path.dirname(source));
    expect(runtimeRoot).toBe(path.join(build, 'official-runtime'));
    if (!fs.lstatSync(runtimeRoot).isDirectory()) throw new Error('forbidden symlink');
    return { pins: inputs, provenance: {}, files: ['obs.dll', 'obs-ffmpeg-mux.exe', 'official-runtime-provenance.json',
      'resources/roboto.png'].map(file => ({ from: path.join(runtime, file), path: path.join('bin', '64bit', file) })) };
  });
});
afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('packaging includes the startup module and its relative dependencies', () => {
  const previous = ['NAIR_OBS_BACKEND', 'NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'].map(name => process.env[name]);
  const names = ['NAIR_OBS_BACKEND', 'NAIR_OBS_BRIDGE_BUILD', 'NAIR_OBS_BRIDGE_RUNTIME', 'NAIR_OBS_BRIDGE_SDK_SOURCE'];
  let config;
  try {
    delete process.env.NAIR_OBS_BACKEND;
    process.env.NAIR_OBS_BRIDGE_BUILD = build;
    process.env.NAIR_OBS_BRIDGE_RUNTIME = runtime;
    process.env.NAIR_OBS_BRIDGE_SDK_SOURCE = source;
    config = require('../electron-builder/stable.config');
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
  const packagedRoot = path.join(fixture, 'packaged-app');
  for (const file of config.files.filter(file => typeof file === 'string' && file.startsWith('bin/'))) {
    put(path.join(packagedRoot, file), fs.readFileSync(path.join(root, file)));
  }
  const packaged = require(path.join(packagedRoot, 'bin', 'obs-bridge-package.js'));
  expect(typeof packaged.configurePackagedBridgeEnvironment).toBe('function');
  expect(config.files).toContain('bin/obs-bridge-plugins.js');
  expect(typeof require(path.join(packagedRoot, 'bin', 'obs-bridge-plugins.js')).verify).toBe('function');
});

test('copies complete assets outside asar and resolves relocated main environment', () => {
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  expect(verifyPackagedBridge(directory, plan.manifestSha256).licenseReview.releaseReady).toBe(false);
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

test('official package plan retains exact plugin pins and both owned patches as build notices', () => {
  const plan = prepare();
  for (const file of ['spout-inputs.json', 'plugins-inputs.json', 'motion-stock.patch.json', 'ndi-safety.patch.json']) {
    const asset = plan.assets.find(asset => asset.path === path.join('licenses', 'build-inputs', file));
    const original = path.join(root, 'native', 'obs-bridge', 'official', file);
    expect(asset.from).toBe(original);
    expect(asset.sha256).toBe(hash(fs.readFileSync(original)));
    expect(plan.manifest.files).toContainEqual({ path: asset.path, sha256: asset.sha256 });
  }
  for (const file of ['obs-upstream-preview-inputs.json', 'rtvc-inputs.json']) {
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
  put(path.join(build, 'obs-official-build-owner.txt'), hash(fs.readFileSync(path.join(root, 'scripts', 'obs-official-inputs.json'))));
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

test('all builder channels default to official bridge; only local packaging bypasses the publication gate', async () => {
  const previous = process.env.NAIR_OBS_BACKEND;
  const previousPublish = process.env.INTERNAL_PUBLISH_URL;
  const plan = prepare();
  try {
    delete process.env.NAIR_OBS_BACKEND;
    jest.doMock('./obs-bridge-package', () => ({ prepareBridgePackage: () => plan, assertPublicationReady, copyBridgePackage }));
    for (const name of ['stable', 'unstable', 'local', 'internal-stable', 'internal-unstable']) {
      process.env.INTERNAL_PUBLISH_URL = 'https://example.invalid';
      let config;
      jest.isolateModules(() => { config = require(`../electron-builder/${name}.config`); });
      expect(config.publish).toBeFalsy();
      expect(config.extraMetadata.nairObsBackend).toBe('bridge');
      expect(config.extraMetadata.nairObsBridge.manifestSha256).toBe(plan.manifestSha256);
      expect(config.files).toEqual(expect.arrayContaining(['!node_modules/obs-studio-node/**', '!node_modules/crash-handler/**']));
      if (name === 'local') expect(config.beforePack).toBeUndefined();
      else await expect(config.beforePack()).rejects.toThrow(/publication is blocked/);
    }
    for (const backend of ['osn', 'invalid']) {
      process.env.NAIR_OBS_BACKEND = backend;
      jest.isolateModules(() => {
        expect(() => require('../electron-builder/stable.config')).toThrow(/Only the official OBS bridge/);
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

test('official fixture cannot be published while release review remains false', () => {
  const plan = prepare();
  const before = Buffer.from(plan.manifestBytes);
  expect(plan.manifest.licenseReview.releaseReady).toBe(false);
  expect(() => assertPublicationReady(plan)).toThrow(/publication is blocked/);
  expect(plan.manifestBytes).toEqual(before);
  expect(plan.manifest.licenseReview.releaseReady).toBe(false);
});

test('development stage refreshes assets, removes obsolete files and leases during launch', () => {
  const options = { build, runtime, source, resources };
  withDevelopmentStage(options, result => {
    expect(result.environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(result.directory, 'runtime', 'bin', '64bit', 'obs_backend.exe'));
    expect(() => withDevelopmentStage(options, () => {})).toThrow();
    put(path.join(result.directory, 'obsolete.dll'), 'obsolete');
  });
  put(path.join(build, 'nair_windows.node'), 'windows addon');
  withDevelopmentStage(options, result => {
    expect(fs.existsSync(path.join(result.directory, 'obsolete.dll'))).toBe(false);
    expect(fs.readFileSync(path.join(result.directory, 'nair_windows.node'), 'utf8')).toBe('windows addon');
  });
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('development compile reuses matching current build without copying or replacing stage', () => {
  const options = { build, runtime, source, resources, reuseMatchingBuild: true };
  withDevelopmentStage(options, () => {});
  verifyOfficialRuntime.mockClear();
  const copy = jest.spyOn(fs, 'copyFileSync');
  const rename = jest.spyOn(fs, 'renameSync');
  try {
    withDevelopmentStage(options, () => {});
    expect(verifyOfficialRuntime).toHaveBeenCalledTimes(1);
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
  else verifyOfficialRuntime.mockImplementation(() => { throw new Error('invalid build'); });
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

test.each([undefined, 'current', 'streamlabs', 'upstream', 'invalid', 'official-incomplete', 'official'])('selection is validated before staging: %s', supplier => {
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  const stat = fs.lstatSync;
  const spies = [
    jest.spyOn(fs, 'existsSync').mockImplementation(file => file === selectionFile ? supplier !== undefined : exists(file)),
    jest.spyOn(fs, 'lstatSync').mockImplementation(file => file === selectionFile ? { isFile: () => true } : stat(file)),
    jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => file === selectionFile
      ? JSON.stringify(supplier === 'official-incomplete' ? { supplier: 'official', binaryDirectory: build }
        : { schemaVersion: 1, owner: 'setup-obs-bridge.ps1', presetName: 'obs-bridge-official',
          version: '30.2.3', supplier, binaryDirectory: build }) : read(file, ...args)),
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
