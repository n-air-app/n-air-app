const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const common = require('./obs-bridge-setup-common.cjs');
const { nativeInputSha256, recordNativeBuild, requireCurrentNativeBuild } = require('./native-build-fingerprint.cjs');
const { requiredBridgeAssets } = require('../runtime/bridge-runtime.cjs');
const { ensurePrebuilt, preparePrebuiltPackage, upload } = require('./obs-bridge-prebuilt.cjs');
const { withDevelopmentStage, developmentResources } = require('./obs-bridge-package');
const config = require('./obs-bridge-prebuilt.json');
const originalConfig = { ...config };
const nativeSha256 = nativeInputSha256();
const { repository, tag } = require('./obs-bridge-upload.json');

const windowsTest = process.platform === 'win32' ? test : test.skip;
let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-prebuilt-test-'));
});

afterEach(() => {
  delete config.nativeSha256;
  Object.assign(config, originalConfig);
  fs.rmSync(root, { recursive: true, force: true });
});

const notice = 'licenses/PACKAGING-NOTICES.md';
const strictMetadata = { sdk: { provenance: {} }, licenseReview: { releaseReady: true, notice } };

test('binds a successful build to native files and its products, not app edits or line endings', () => {
  const put = (relative, bytes) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  };
  for (const dir of ['common', 'windows-addon/src', 'obs-bridge/src', 'obs-bridge/vendor', 'obs-bridge/official', 'obs-bridge/plugins']) {
    fs.mkdirSync(path.join(root, 'native', dir), { recursive: true });
  }
  for (const file of ['windows-addon/CMakeLists.txt', 'obs-bridge/CMakeLists.txt', 'obs-bridge/CMakePresets.json',
    ...['compile-obs-bridge.cjs', 'native-build-fingerprint.cjs', 'obs-bridge-setup-common.cjs', 'obs-bridge-setup-inputs.json',
      'setup-obs-bridge.cjs', 'node-runtime-policy.cjs'].map(name => `obs-bridge/scripts/${name}`)]) put(`native/${file}`, 'input');
  const source = 'native/obs-bridge/src/backend.cpp';
  put(source, '// build\n');
  const fingerprint = nativeInputSha256(root);
  const build = path.join(root, 'build');
  for (const file of ['obs_bridge.node', 'obs_backend.exe', 'nair_windows.node', 'official-spout/win-spout.dll',
    'official-plugins/obs-ndi.dll', 'official-plugins/motion-transition.dll']) put(`build/${file}`, file);
  expect(() => requireCurrentNativeBuild(build, root)).toThrow(/missing native build fingerprint/);
  recordNativeBuild(build, fingerprint);
  put(source, '// build\r\n');
  put('app/app.ts', 'app-only edit');
  expect(requireCurrentNativeBuild(build, root)).toBe(fingerprint);
  put(source, '// changed\n');
  expect(() => requireCurrentNativeBuild(build, root)).toThrow(/sources or build products changed/);
  put(source, '// build\n');
  put('build/obs_backend.exe', 'different bytes');
  expect(() => requireCurrentNativeBuild(build, root)).toThrow(/sources or build products changed/);
});

function archiveFixture(id = '20261127-01', invalidManifest = false, strict = false) {
  const fixture = path.join(root, id);
  const directory = path.join(fixture, 'obs-bridge');
  const runtimeDirectory = 'runtime/bin/64bit';
  const files = [...requiredBridgeAssets(runtimeDirectory), ...(strict ? [path.normalize(notice)] : [])].map(relative => {
    const target = path.join(directory, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${id}:${relative}`);
    return { path: relative, sha256: common.digest(target) };
  });
  const manifest = path.join(directory, 'package-manifest.json');
  common.writeJson(manifest, { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory,
    ...(strict ? strictMetadata : {}),
    files: invalidManifest ? files.slice(1) : files });
  const archive = path.join(fixture, 'fixture.zip');
  common.run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', archive, '-C', fixture, 'obs-bridge']);
  const bytes = fs.readFileSync(archive);
  return { id, bytes, manifestSha256: common.digest(manifest),
    pin: { url: `https://example.test/prebuilt/${id}.zip`, sha256: common.hash(bytes), nativeSha256 } };
}

windowsTest.each([
  [true, ['--dry-run'], '20261127-000001234', false],
  [false, [], '20261127-000001234', false],
  [false, ['20261127-01'], '20261127-01', false],
  [false, [], '20261127-000001234', true],
])('validates the runtime ZIP and updates settings only on success (%s, %j, %s, failure: %s)', (dryRun, args, id, uploadFails) => {
  const runtimeDirectory = 'runtime/bin/64bit';
  const kept = [
    ...requiredBridgeAssets(runtimeDirectory),
    'runtime/data/obs-plugins/plugin/locale/en-US.ini',
    'runtime/licenses/obs-ndi/LICENSE',
    notice,
    'licenses/build-inputs/inputs.json',
    'runtime/licenses/obs-ndi/src/plugin-main.cpp',
    'runtime/bin/64bit/plugins-provenance.json',
  ];
  const assets = kept.map(relative => {
    const from = path.join(root, relative);
    fs.mkdirSync(path.dirname(from), { recursive: true });
    fs.writeFileSync(from, relative);
    return { from, path: path.normalize(relative), sha256: common.digest(from) };
  });
  const manifest = { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory, ...strictMetadata,
    files: assets.map(({ path, sha256 }) => ({ path, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  const filename = `obs-bridge-win-x64-${id}.zip`;
  const expectedUrl = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${filename}`;
  const configFile = path.join(root, 'obs-bridge-prebuilt.json');
  const previousConfig = { url: 'https://example.test/previous.zip', sha256: 'a'.repeat(64) };
  common.writeJson(configFile, previousConfig);
  const previousBytes = fs.readFileSync(configFile, 'utf8');
  let sentSha256;
  const run = jest.fn((executable, args) => {
    const archive = args[3];
    expect(executable).toBe('gh');
    expect(args).toEqual(['release', 'upload', tag, archive, '--repo', repository]);
    expect(path.basename(archive)).toBe(filename);
    sentSha256 = common.digest(archive);
    const entries = common.run(tar, ['-tf', archive]).trim().split(/\r?\n/).filter(file => !file.endsWith('/'));
    expect(entries.sort()).toEqual([...kept, 'package-manifest.json'].map(file => `obs-bridge/${file.replace(/\\/g, '/')}`).sort());
    expect(fs.readFileSync(configFile, 'utf8')).toBe(previousBytes);
    if (uploadFails) throw new Error('upload failed');
  });
  try {
    const execute = () => upload(args, {
      withPackage: action => action({ assets, manifest, manifestBytes, manifestSha256: common.hash(manifestBytes), nativeSha256 }),
      run,
      now: () => Date.parse('2026-11-26T15:00:01.234Z'),
      configFile,
    });
    if (uploadFails) {
      expect(execute).toThrow('upload failed');
      expect(run).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(configFile, 'utf8')).toBe(previousBytes);
      return;
    }
    execute();
    expect(run).toHaveBeenCalledTimes(dryRun ? 0 : 1);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({ dryRun, repository, tag,
      pin: { url: expectedUrl, sha256: dryRun ? expect.stringMatching(/^[a-f0-9]{64}$/) : sentSha256, nativeSha256 } });
    if (dryRun) expect(fs.readFileSync(configFile, 'utf8')).toBe(previousBytes);
    else expect(common.json(configFile)).toEqual({ url: expectedUrl, sha256: sentSha256, nativeSha256 });
  } finally {
    log.mockRestore();
  }
});

windowsTest('installs a verified ZIP in the normal startup stage without a native build', async () => {
  const { id, bytes, pin, manifestSha256 } = archiveFixture();
  Object.assign(config, pin);
  const fetchArchive = jest.fn(async () => new Response(bytes));
  await ensurePrebuilt({ root, pin, fetchArchive });
  await ensurePrebuilt({ root, pin, fetchArchive });
  expect(fetchArchive).toHaveBeenCalledTimes(1);
  expect(fetchArchive).toHaveBeenCalledWith(pin.url, expect.any(Object));
  const resources = developmentResources(root);
  const options = { resources, reuseExisting: true, requireSelection: true };
  withDevelopmentStage(options, ({ environment }) => {
    expect(environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256).toBe(manifestSha256);
    expect(environment.NAIR_OBS_BRIDGE_ADDON).toBe(path.join(resources, 'obs-bridge', 'obs_bridge.node'));
    expect(fs.readFileSync(environment.NAIR_OBS_BRIDGE_ADDON, 'utf8')).toBe(`${id}:obs_bridge.node`);
  });
  config.nativeSha256 = '0'.repeat(64);
  expect(() => withDevelopmentStage(options, jest.fn())).toThrow(/native 入力/);
  config.nativeSha256 = nativeSha256;
  config.sha256 = '0'.repeat(64);
  const launch = jest.fn();
  expect(() => withDevelopmentStage(options, launch)).toThrow(/does not match the current pin/);
  expect(launch).not.toHaveBeenCalled();
});

windowsTest.each([undefined, '0'.repeat(64)])('rejects missing or stale native fingerprint before downloading or packaging (%s)', async fingerprint => {
  const { pin } = archiveFixture();
  const stalePin = { ...pin, nativeSha256: fingerprint };
  const fetchArchive = jest.fn();
  await expect(ensurePrebuilt({ root, pin: stalePin, fetchArchive })).rejects.toThrow(/native 入力/);
  expect(fetchArchive).not.toHaveBeenCalled();
  expect(() => preparePrebuiltPackage({ root, pin: stalePin })).toThrow(/native 入力/);
});

windowsTest('updates the same stage only after verifying the new ZIP', async () => {
  const first = archiveFixture();
  const second = archiveFixture('20261127-02');
  await ensurePrebuilt({ root, pin: first.pin, fetchArchive: async () => new Response(first.bytes) });
  const addon = path.join(developmentResources(root), 'obs-bridge', 'obs_bridge.node');
  await expect(ensurePrebuilt({ root, pin: second.pin, fetchArchive: async () => new Response(first.bytes) })).rejects.toThrow(/ZIP SHA-256 mismatch/);
  expect(fs.readFileSync(addon, 'utf8')).toBe(`${first.id}:obs_bridge.node`);
  await ensurePrebuilt({ root, pin: second.pin, fetchArchive: async () => new Response(second.bytes) });
  expect(fs.readFileSync(addon, 'utf8')).toBe(`${second.id}:obs_bridge.node`);
});

windowsTest('rejects a ZIP with a correct checksum but incomplete manifest', async () => {
  const { bytes, pin } = archiveFixture('20261127-01', true);
  await expect(ensurePrebuilt({ root, pin, fetchArchive: async () => new Response(bytes) })).rejects.toThrow(/missing manifest asset/);
  expect(fs.existsSync(developmentResources(root))).toBe(false);
});

windowsTest('packages the same strict ZIP used for startup and rejects receipt changes that try to substitute staged files', async () => {
  const { pin, bytes, manifestSha256 } = archiveFixture('20261127-01', false, true);
  Object.assign(config, pin);
  const fetchArchive = jest.fn(async () => new Response(bytes));
  await ensurePrebuilt({ root, pin, fetchArchive });
  await ensurePrebuilt({ root, pin, fetchArchive, forPackage: true });
  expect(fetchArchive).toHaveBeenCalledTimes(1);
  const plan = preparePrebuiltPackage({ root, pin });
  const resources = developmentResources(root);
  withDevelopmentStage({ resources, reuseExisting: true, requireSelection: true }, stage => {
    expect(stage.manifestSha256).toBe(manifestSha256);
    expect(plan.manifestSha256).toBe(stage.manifestSha256);
  });
  const directory = path.join(resources, 'obs-bridge');
  const addon = path.join(directory, 'obs_bridge.node');
  fs.writeFileSync(addon, 'different addon');
  const manifestFile = path.join(directory, 'package-manifest.json');
  const manifest = common.json(manifestFile);
  manifest.files.find(file => file.path === 'obs_bridge.node').sha256 = common.digest(addon);
  common.writeJson(manifestFile, manifest, false);
  common.writeJson(path.join(resources, '.obs-bridge-stage.json'), {
    version: 1, archiveSha256: pin.sha256, manifestSha256: common.digest(manifestFile),
  }, false);
  expect(() => preparePrebuiltPackage({ root, pin })).toThrow(/manifest hash mismatch/);
});

windowsTest('refuses to package the old development ZIP without replacing the startup stage', async () => {
  const { pin, bytes } = archiveFixture();
  const fetchArchive = async () => new Response(bytes);
  await ensurePrebuilt({ root, pin, fetchArchive });
  const addon = path.join(developmentResources(root), 'obs-bridge', 'obs_bridge.node');
  const original = fs.readFileSync(addon);
  await expect(ensurePrebuilt({ root, pin, fetchArchive, forPackage: true }))
    .rejects.toThrow(/publication is blocked; run pnpm native:compile, then pnpm native:upload to update the pin/);
  expect(fs.readFileSync(addon)).toEqual(original);
});
