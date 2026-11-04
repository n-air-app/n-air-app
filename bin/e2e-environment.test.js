const path = require('node:path');
const { createE2eEnvironment } = require('./e2e-environment');

test.each([undefined, 'osn'])('OSN keeps the isolated test profile and ignores bridge variables: %s', backend => {
  expect(createE2eEnvironment({ NAIR_OBS_BACKEND: backend, NAIR_OBS_BRIDGE_ADDON: 'ignored',
    NAIR_CACHE_DIR: 'normal-profile', NAIR_WINDOWS_ADDON: 'ignored' }, 'test-profile'))
    .toEqual({ NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile', NAIR_OBS_BACKEND: 'osn' });
});

test('bridge forwards only explicit runtime configuration, not credentials or a normal profile', () => {
  const environment = {
    NAIR_OBS_BACKEND: 'bridge',
    NAIR_OBS_BRIDGE_ADDON: path.resolve('stage', 'obs_bridge.node'),
    NAIR_OBS_BRIDGE_BACKEND: path.resolve('stage', 'runtime', 'obs_backend.exe'),
    NAIR_OBS_BRIDGE_RUNTIME: path.resolve('stage', 'runtime'),
    NAIR_OBS_BRIDGE_PACKAGE_SHA256: 'verified-hash',
  };
  expect(createE2eEnvironment({ ...environment, NAIR_CACHE_DIR: 'normal-profile', SECRET: 'ignored' }, 'test-profile'))
    .toEqual({ ...environment, NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile',
      NAIR_OBS_BRIDGE_STDERR_PATH: path.resolve('test-profile', 'obs-backend-stderr.log') });
});

test('Windows system and temporary directories survive the isolated environment', () => {
  expect(createE2eEnvironment({ SYSTEMROOT: 'C:\\Windows', windir: 'C:\\Windows',
    TEMP: 'C:\\Temp', TMP: 'C:\\Temp', PATH: 'ignored', SECRET: 'ignored' }, 'test-profile'))
    .toEqual({ NODE_ENV: 'test', NAIR_CACHE_DIR: 'test-profile', NAIR_OBS_BACKEND: 'osn',
      SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', TEMP: 'C:\\Temp', TMP: 'C:\\Temp' });
});

test('incomplete bridge configuration and unknown selection fail without OSN fallback', () => {
  expect(() => createE2eEnvironment({ NAIR_OBS_BACKEND: 'bridge' }, 'test-profile')).toThrow('NAIR_OBS_BRIDGE_ADDON');
  expect(() => createE2eEnvironment({ NAIR_OBS_BACKEND: 'unknown' }, 'test-profile')).toThrow('Unknown E2E OBS backend');
});
