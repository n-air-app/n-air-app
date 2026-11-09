const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));
const { execFileSync } = require('node:child_process');
const { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment, withDevelopmentStage } = require('./obs-bridge-package');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const root = path.resolve(__dirname, '..');
const inputs = require('../native/obs-bridge/patches/mux-sdk-inputs.json');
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
  runtime = path.join(build, 'mux-runtime');
  source = path.join(fixture, 'source');
  resources = path.join(fixture, 'resources');
  for (const file of ['obs_bridge.node', 'obs_backend.exe']) put(path.join(build, file), file);
  for (const file of ['obs.dll', 'obs-ffmpeg-mux.exe', 'libobs-d3d11.dll', 'libobs-opengl.dll',
    'w32-pthreads.dll', 'avcodec-61.dll', 'avformat-61.dll', 'avutil-59.dll', 'swresample-5.dll',
    'swscale-8.dll', 'zlib.dll', 'data/libobs/notice.txt', 'obs-plugins/64bit/plugin.dll', 'resources/roboto.png']) {
    put(path.join(runtime, file), file);
  }
  for (const file of ['COPYING', 'AUTHORS', 'COMMITMENT', 'deps/test/LICENSE.txt']) put(path.join(source, file), file);
  execFileSync.mockImplementation((_command, args) => {
    if (args[2] === 'show') return fs.readFileSync(path.join(source, args[3].split(':').slice(1).join(':')));
    return inputs.commit + '\n';
  });
  const patches = path.join(root, 'native', 'obs-bridge', 'patches');
  put(path.join(runtime, 'mux-sdk-provenance.json'), '\uFEFF' + JSON.stringify({
    tag: inputs.tag, commit: inputs.commit, baselineObsSha256: inputs.baselineObsSha256,
    builtObsSha256: hash(fs.readFileSync(path.join(runtime, 'obs.dll'))),
    muxHelperSha256: hash(fs.readFileSync(path.join(runtime, 'obs-ffmpeg-mux.exe'))),
    patchSha256: hash(fs.readFileSync(path.join(patches, 'obs-30.2.4sl41-windows-mux-drain.patch'))),
    transitionPatchSha256: hash(fs.readFileSync(path.join(patches, 'obs-30.2.4sl41-transition-clear-ownership.patch'))),
    wrapperSha256: hash(fs.readFileSync(path.join(patches, 'libobs-only.cmake'))),
  }));
});
afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('packaging includes the startup module and its relative dependencies', () => {
  const previousBackend = process.env.NAIR_OBS_BACKEND;
  let config;
  try {
    process.env.NAIR_OBS_BACKEND = 'osn';
    config = require('../electron-builder/stable.config');
  } finally {
    if (previousBackend === undefined) delete process.env.NAIR_OBS_BACKEND;
    else process.env.NAIR_OBS_BACKEND = previousBackend;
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
  expect(fs.readFileSync(path.join(directory, 'licenses', 'sdk', 'deps', 'test', 'LICENSE.txt'), 'utf8')).toBe('deps/test/LICENSE.txt');
  expect(fs.readFileSync(path.join(directory, 'runtime', 'resources', 'roboto.png'), 'utf8')).toBe('resources/roboto.png');
  const environment = { PATH: 'untouched', NAIR_OBS_BRIDGE_ADDON: 'override' };
  expect(configurePackagedBridgeEnvironment(resources, metadata(plan), environment)).toBe(true);
  expect(environment.NAIR_OBS_BACKEND).toBe('bridge');
  expect(environment.NAIR_OBS_BRIDGE_ADDON).toBe(path.join(directory, 'obs_bridge.node'));
  expect(environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(directory, 'runtime', 'obs_backend.exe'));
  expect(fs.readFileSync(path.join(path.dirname(environment.NAIR_OBS_BRIDGE_BACKEND), 'obs-ffmpeg-mux.exe'), 'utf8')).toBe('obs-ffmpeg-mux.exe');
  expect(environment.NAIR_OBS_BRIDGE_RUNTIME).toBe(path.join(directory, 'runtime'));
  expect(environment.PATH).toBe('untouched');
  expect(() => copyBridgePackage(plan, resources)).toThrow(/already exists/);
});

test('official package plan retains exact plugin pins and both owned patches as build notices', () => {
  const officialInputs = require('../scripts/obs-official-inputs.json');
  const officialSource = path.join(fixture, 'inputs', 'obs-source');
  const officialRuntime = path.join(build, 'official-runtime', 'bin', '64bit');
  put(path.join(officialRuntime, 'official-runtime-provenance.json'), '{}');
  put(path.join(build, 'obs-official-build-owner.txt'), hash(fs.readFileSync(path.join(root, 'scripts', 'obs-official-inputs.json'))));
  jest.doMock('./obs-bridge-official', () => ({
    ...jest.requireActual('./obs-bridge-official'),
    verifyOfficialRuntime: jest.fn(() => ({ pins: officialInputs, provenance: {}, files: [] })),
  }));
  try {
    jest.isolateModules(() => {
      const plan = require('./obs-bridge-package').prepareBridgePackage({ build, runtime: officialRuntime, source: officialSource });
      for (const file of ['spout-inputs.json', 'plugins-inputs.json', 'motion-stock.patch.json', 'ndi-safety.patch.json']) {
        const asset = plan.assets.find(asset => asset.path === path.join('licenses', 'build-inputs', file));
        const original = path.join(root, 'native', 'obs-bridge', 'official', file);
        expect(asset.from).toBe(original);
        expect(asset.sha256).toBe(hash(fs.readFileSync(original)));
        expect(plan.manifest.files).toContainEqual({ path: asset.path, sha256: asset.sha256 });
      }
    });
  } finally { jest.dontMock('./obs-bridge-official'); }
});

test('omits Git metadata files and directories when collecting SDK assets', () => {
  put(path.join(source, '.git', 'COPYING'), 'private Git metadata');
  put(path.join(source, 'deps', 'test', '.git'), 'gitdir: excluded');
  expect(prepare().assets.some(asset => asset.path.split(path.sep).includes('.git'))).toBe(false);
});

test('uses the CMake-selected runtime unless explicitly overridden', () => {
  put(path.join(build, 'bridge-runtime-path.txt'), runtime + '\n');
  expect(prepareBridgePackage({ build, source }).manifestSha256).toBe(prepare().manifestSha256);
  put(path.join(build, 'bridge-runtime-path.txt'), path.join(build, 'nonexistent-runtime'));
  expect(() => prepareBridgePackage({ build, source })).toThrow();
  expect(prepare().manifestSha256).toBeDefined();
  put(path.join(build, 'bridge-runtime-path.txt'), 'relative-runtime\n');
  expect(() => prepareBridgePackage({ build, source })).toThrow(/must be absolute/);
});

test('legacy packages do not inspect files or mutate environment', () => {
  const environment = { NAIR_OBS_BACKEND: 'osn' };
  expect(configurePackagedBridgeEnvironment('missing', {}, environment)).toBe(false);
  expect(environment).toEqual({ NAIR_OBS_BACKEND: 'osn' });
});

test.each([undefined, '', 'explicit-runtime'])('official startup preserves explicit NDI directory %s', explicit => {
  const directory = path.join(resources, 'obs-bridge');
  const files = ['obs_bridge.node', 'runtime/bin/64bit/obs_backend.exe', 'runtime/bin/64bit/obs.dll',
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

test.each(['tag', 'commit', 'baselineObsSha256', 'builtObsSha256', 'muxHelperSha256', 'patchSha256', 'transitionPatchSha256', 'wrapperSha256'])(
  'rejects invalid provenance %s', key => {
    const file = path.join(runtime, 'mux-sdk-provenance.json');
    const provenance = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    provenance[key] = 'wrong';
    put(file, JSON.stringify(provenance));
    expect(prepare).toThrow(/provenance/);
  },
);

test.each(['source-libobs-w32-pthreads', 'libobs-imported-w32-pthreads'])('validates pthread provenance for %s', coreBuildMode => {
  const file = path.join(runtime, 'mux-sdk-provenance.json');
  const provenance = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  provenance.coreBuildMode = coreBuildMode;
  provenance.w32PthreadsSha256 = hash(fs.readFileSync(path.join(runtime, 'w32-pthreads.dll')));
  put(file, JSON.stringify(provenance));
  expect(prepare).not.toThrow();
  put(path.join(runtime, 'w32-pthreads.dll'), 'tampered');
  expect(prepare).toThrow(/w32PthreadsSha256/);
});

test('rejects old mux-only provenance without transition ownership evidence', () => {
  const file = path.join(runtime, 'mux-sdk-provenance.json');
  const provenance = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  delete provenance.transitionPatchSha256;
  put(file, JSON.stringify(provenance));
  expect(prepare).toThrow(/transitionPatchSha256/);
});

test('rejects partial or unknown core provenance', () => {
  const file = path.join(runtime, 'mux-sdk-provenance.json');
  const provenance = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  provenance.coreBuildMode = 'full-sdk';
  put(file, JSON.stringify(provenance));
  expect(prepare).toThrow(/coreBuildMode/);
  provenance.coreBuildMode = 'source-libobs-w32-pthreads';
  put(file, JSON.stringify(provenance));
  expect(prepare).toThrow(/w32PthreadsSha256/);
});

test('rejects missing addon, missing runtime assets, and empty resources', () => {
  fs.unlinkSync(path.join(build, 'obs_bridge.node'));
  expect(prepare).toThrow();
  put(path.join(build, 'obs_bridge.node'), 'addon');
  fs.unlinkSync(path.join(runtime, 'avcodec-61.dll'));
  expect(prepare).toThrow();
  put(path.join(runtime, 'avcodec-61.dll'), 'codec');
  fs.unlinkSync(path.join(runtime, 'resources', 'roboto.png'));
  expect(prepare).toThrow(/empty runtime/);
});

test('rejects runtime directory junctions before following them', () => {
  const linked = path.join(fixture, 'linked-runtime');
  fs.symlinkSync(runtime, linked, process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => prepareBridgePackage({ build, runtime: linked, source })).toThrow(/forbidden symlink/);
});

test('rejects wrong SDK source and changed license text', () => {
  execFileSync.mockReturnValue('wrong');
  expect(prepare).toThrow(/fixed SDK/);
  execFileSync.mockImplementation((_command, args) => args[2] === 'show' ? Buffer.from('modified') : inputs.commit);
  expect(prepare).toThrow(/modified SDK license/);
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
  if (mode === 'missing') fs.unlinkSync(path.join(directory, 'runtime', 'obs_backend.exe'));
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

test('config keeps OSN default and disables publishing only for bridge', () => {
  const previous = process.env.NAIR_OBS_BACKEND;
  try {
    delete process.env.NAIR_OBS_BACKEND;
    jest.resetModules();
    const legacy = require('../electron-builder/stable.config');
    expect(legacy.extraMetadata.nairObsBackend).toBeUndefined();
    expect(legacy.publish.provider).toBe('generic');
    process.env.NAIR_OBS_BACKEND = 'invalid';
    jest.resetModules();
    expect(() => require('../electron-builder/stable.config')).toThrow(/Unknown/);
    process.env.NAIR_OBS_BACKEND = 'bridge';
    jest.resetModules();
    jest.doMock('./obs-bridge-package', () => ({ prepareBridgePackage: () => ({ manifestSha256: 'a'.repeat(64) }) }));
    for (const name of ['stable', 'unstable', 'local', 'internal-stable', 'internal-unstable']) {
      process.env.INTERNAL_PUBLISH_URL = 'https://example.invalid';
      const config = require(`../electron-builder/${name}.config`);
      expect(config.publish).toBeFalsy();
      expect(config.extraMetadata.nairObsBackend).toBe('bridge');
    }
  } finally {
    if (previous === undefined) delete process.env.NAIR_OBS_BACKEND;
    else process.env.NAIR_OBS_BACKEND = previous;
    delete process.env.INTERNAL_PUBLISH_URL;
    jest.dontMock('./obs-bridge-package');
    jest.resetModules();
  }
});

test('development stage refreshes assets, removes obsolete files and leases during launch', () => {
  const options = { build, runtime, source, resources };
  withDevelopmentStage(options, result => {
    expect(result.environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(result.directory, 'runtime', 'obs_backend.exe'));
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

test('development startup reuses verified stage without reading or copying build products', () => {
  const options = { build, runtime, source, resources, reuseExisting: true };
  withDevelopmentStage(options, () => {});
  const addon = path.join(resources, 'obs-bridge', 'obs_bridge.node');
  const before = fs.statSync(addon).mtimeMs;
  fs.unlinkSync(path.join(build, 'obs_bridge.node'));
  withDevelopmentStage(options, result => {
    expect(result.environment.NAIR_OBS_BRIDGE_ADDON).toBe(addon);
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

test('upstream packaged layout resolves backend beside obs.dll after relocation', () => {
  const plan = prepare();
  plan.assets = plan.assets.map(asset => ({ ...asset, path: asset.path.startsWith('runtime' + path.sep)
    ? path.join('runtime', 'bin', '64bit', path.relative('runtime', asset.path)) : asset.path }));
  const provenance = plan.assets.find(asset => asset.path.endsWith('mux-sdk-provenance.json'));
  provenance.path = path.join('runtime', 'bin', '64bit', 'upstream-runtime-provenance.json');
  plan.manifest.runtimeDirectory = 'runtime/bin/64bit';
  plan.manifest.files = plan.assets.map(({ path, sha256 }) => ({ path, sha256 }));
  plan.manifestBytes = Buffer.from(JSON.stringify(plan.manifest));
  plan.manifestSha256 = hash(plan.manifestBytes);
  const directory = copyBridgePackage(plan, resources);
  const environment = {};
  configurePackagedBridgeEnvironment(resources, metadata(plan), environment);
  expect(environment.NAIR_OBS_BRIDGE_RUNTIME).toBe(path.join(directory, 'runtime', 'bin', '64bit'));
  expect(environment.NAIR_OBS_BRIDGE_BACKEND).toBe(path.join(environment.NAIR_OBS_BRIDGE_RUNTIME, 'obs_backend.exe'));
});

test('official packaged layout requires its own supplier marker after relocation', () => {
  const plan = prepare();
  plan.assets = plan.assets.map(asset => ({ ...asset, path: asset.path.startsWith('runtime' + path.sep)
    ? path.join('runtime', 'bin', '64bit', path.relative('runtime', asset.path)) : asset.path }));
  const provenance = plan.assets.find(asset => asset.path.endsWith('mux-sdk-provenance.json'));
  provenance.path = path.join('runtime', 'bin', '64bit', 'official-runtime-provenance.json');
  plan.manifest.supplier = 'official';
  plan.manifest.runtimeDirectory = 'runtime/bin/64bit';
  plan.manifest.files = plan.assets.map(({ path, sha256 }) => ({ path, sha256 }));
  plan.manifestBytes = Buffer.from(JSON.stringify(plan.manifest));
  plan.manifestSha256 = hash(plan.manifestBytes);
  const directory = copyBridgePackage(plan, resources);
  const environment = {};
  configurePackagedBridgeEnvironment(resources, metadata(plan), environment);
  expect(environment.NAIR_OBS_BRIDGE_RUNTIME).toBe(path.join(directory, 'runtime', 'bin', '64bit'));
  delete plan.manifest.supplier;
  plan.manifestBytes = Buffer.from(JSON.stringify(plan.manifest));
  put(path.join(directory, 'package-manifest.json'), plan.manifestBytes);
  expect(() => verifyPackagedBridge(directory, hash(plan.manifestBytes))).toThrow(/missing manifest asset/);
});

test('stage interruption leaves launch disabled and requires inspection before retry', () => {
  const options = { build, runtime, source, resources };
  const launch = jest.fn();
  put(path.join(resources, '.obs-bridge-pending', 'partial'), 'partial');
  expect(() => withDevelopmentStage(options, launch)).toThrow(/incomplete/);
  expect(launch).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(resources, '.obs-bridge-lease'))).toBe(false);
});

test('packaged Windows native opt-in always uses verified staged addon', () => {
  put(path.join(build, 'nair_windows.node'), 'native');
  const plan = prepare();
  const directory = copyBridgePackage(plan, resources);
  const environment = { NAIR_WINDOWS_ADDON: 'build-path-override' };
  configurePackagedBridgeEnvironment(resources, metadata(plan), environment);
  expect(environment.NAIR_WINDOWS_ADDON).toBe(path.join(directory, 'nair_windows.node'));
  put(environment.NAIR_WINDOWS_ADDON, 'modified');
  expect(() => configurePackagedBridgeEnvironment(resources, metadata(plan), environment)).toThrow(/hash/);
});

test('stage refuses junction roots rather than replacing files outside the stage', () => {
  const link = path.join(fixture, 'linked');
  fs.mkdirSync(resources, { recursive: true });
  fs.symlinkSync(resources, link, 'junction');
  expect(() => withDevelopmentStage({ build, runtime, source, resources: link }, jest.fn())).toThrow(/symlink/);
  expect(fs.readdirSync(resources)).toEqual([]);
});
