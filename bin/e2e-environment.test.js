const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { createE2eEnvironment } = require('./e2e-environment');
const { verifyPackagedBridge } = require('../native/obs-bridge/scripts/obs-bridge-package');

let directory;
let environment;
let manifest;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function writeManifest() {
  const bytes = Buffer.from(JSON.stringify(manifest));
  fs.writeFileSync(path.join(directory, 'package-manifest.json'), bytes);
  environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256 = hash(bytes);
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-e2e-environment-'));
  const runtime = path.join(directory, 'runtime', 'bin', '64bit');
  fs.mkdirSync(runtime, { recursive: true });
  const files = ['obs_bridge.node', 'nair_windows.node', 'runtime/bin/64bit/obs_backend.exe', 'runtime/bin/64bit/obs.dll',
    'runtime/bin/64bit/official-runtime-provenance.json'].map(file => path.normalize(file));
  for (const file of files) fs.writeFileSync(path.join(directory, file), file);
  environment = { NAIR_OBS_BACKEND: 'bridge', NAIR_OBS_BRIDGE_ADDON: path.join(directory, 'obs_bridge.node'),
    NAIR_WINDOWS_ADDON: path.join(directory, 'nair_windows.node'),
    NAIR_OBS_BRIDGE_BACKEND: path.join(runtime, 'obs_backend.exe'), NAIR_OBS_BRIDGE_RUNTIME: runtime };
  manifest = { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory: 'runtime/bin/64bit',
    files: files.map(file => ({ path: file, sha256: hash(Buffer.from(file)) })) };
  writeManifest();
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

test('unconfigured default fails instead of loading OSN', () => {
  expect(() => createE2eEnvironment({}, 'test-profile')).toThrow('NAIR_OBS_BRIDGE_ADDON');
});

test('default backend is the verified official bridge', () => {
  const inherited = { ...environment };
  delete inherited.NAIR_OBS_BACKEND;
  expect(createE2eEnvironment(inherited, 'test-profile'))
    .toEqual({ ...environment, NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile' });
});

test('E2E accepts verified development stages while packaged verification rejects them', () => {
  manifest.development = true;
  manifest.licenseReview = { releaseReady: false };
  writeManifest();
  expect(createE2eEnvironment(environment, 'test-profile'))
    .toEqual({ ...environment, NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile' });
  expect(() => verifyPackagedBridge(directory, environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256))
    .toThrow(/development stages are not trusted packages/);
  fs.writeFileSync(environment.NAIR_OBS_BRIDGE_BACKEND, 'modified');
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/asset hash/);
});

test('E2E rejects development stages marked ready for publication', () => {
  manifest.development = true;
  manifest.licenseReview = { releaseReady: true };
  writeManifest();
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/publication must remain blocked/);
});

test('bridge forwards only explicit runtime configuration, not credentials or a normal profile', () => {
  expect(createE2eEnvironment({ ...environment, NAIR_CACHE_DIR: 'normal-profile', SECRET: 'ignored',
    ELECTRON_RUN_AS_NODE: '1', NAIR_OBS_BRIDGE_STDERR_PATH: 'private-log',
    NAIR_OBS_BRIDGE_CRASH_DIR: 'private-dumps', NAIR_WINDOWS_ADDON: 'ignored' }, 'test-profile'))
    .toEqual({ ...environment, NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile' });
});

test.each([undefined, '', '0', 'unverified-build-addon'])('E2E derives the Windows addon from the verified package, not %s', inherited => {
  const input = { ...environment, NAIR_WINDOWS_ADDON: inherited };
  expect(createE2eEnvironment(input, 'test-profile').NAIR_WINDOWS_ADDON).toBe(path.join(directory, 'nair_windows.node'));
  expect(input.NAIR_WINDOWS_ADDON).toBe(inherited);
});

test.each(['missing', 'modified', 'unlisted', 'omitted'])('E2E rejects %s Windows addon without inherited fallback', mode => {
  const addon = path.join(directory, 'nair_windows.node');
  if (mode === 'missing' || mode === 'omitted') fs.unlinkSync(addon);
  if (mode === 'modified') fs.writeFileSync(addon, 'modified');
  if (mode === 'unlisted' || mode === 'omitted') {
    manifest.files = manifest.files.filter(file => file.path !== 'nair_windows.node');
    writeManifest();
  }
  environment.NAIR_WINDOWS_ADDON = 'unverified-build-addon';
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/nair_windows\.node/);
});

test.each(['streamlabs', 'upstream', undefined])('explicit E2E paths reject unsupported supplier %s', supplier => {
  manifest.supplier = supplier;
  writeManifest();
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/only official runtime packages/);
});

test.each(['NAIR_OBS_BRIDGE_ADDON', 'NAIR_OBS_BRIDGE_BACKEND', 'NAIR_OBS_BRIDGE_RUNTIME'])('E2E rejects a non-package path for %s', name => {
  environment[name] += '.override';
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/verified official package/);
});

test('E2E rejects modified staged binaries and invalid manifest hashes', () => {
  environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256 = 'not-a-hash';
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/manifest hash/);
  writeManifest();
  fs.writeFileSync(environment.NAIR_OBS_BRIDGE_BACKEND, 'modified');
  expect(() => createE2eEnvironment(environment, 'test-profile')).toThrow(/asset hash/);
});

test('Windows system and temporary directories survive the isolated environment', () => {
  expect(createE2eEnvironment({ ...environment, SYSTEMROOT: 'C:\\Windows', windir: 'C:\\Windows',
    TEMP: 'C:\\Temp', TMP: 'C:\\Temp', PATH: 'ignored', SECRET: 'ignored' }, 'test-profile'))
    .toEqual({ ...environment, NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile',
      SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', TEMP: 'C:\\Temp', TMP: 'C:\\Temp' });
});

test('incomplete bridge configuration and unknown selection fail without OSN fallback', () => {
  expect(() => createE2eEnvironment({ NAIR_OBS_BACKEND: 'bridge' }, 'test-profile')).toThrow('NAIR_OBS_BRIDGE_ADDON');
  expect(() => createE2eEnvironment({ NAIR_OBS_BACKEND: 'osn' }, 'test-profile')).toThrow('only the official bridge');
  expect(() => createE2eEnvironment({ NAIR_OBS_BACKEND: 'unknown' }, 'test-profile')).toThrow('Unknown E2E OBS backend');
});
