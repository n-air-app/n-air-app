jest.mock('node:child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0 })) }));
jest.mock('node:fs', () => ({ statSync: jest.fn(() => ({ isFile: () => true })) }));
jest.mock('electron', () => 'electron-fixture.exe');
jest.mock('../native/obs-bridge/scripts/obs-bridge-package', () => ({ withDevelopmentStage: jest.fn() }));
jest.mock('../native/obs-bridge/scripts/node-runtime-policy.cjs', () => ({
  ...jest.requireActual('../native/obs-bridge/scripts/node-runtime-policy.cjs'),
  supportsNodeVersion: jest.fn(),
}));
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { supportsNodeVersion, describeNodePolicy } = require('../native/obs-bridge/scripts/node-runtime-policy.cjs');
const { startBridge, launchElectron, parseStartupArgs } = require('./start-bridge');

beforeEach(() => {
  jest.clearAllMocks();
  spawnSync.mockImplementation(() => ({ status: 0 }));
  supportsNodeVersion.mockImplementation(jest.requireActual('../native/obs-bridge/scripts/node-runtime-policy.cjs').supportsNodeVersion);
});

test('unsupported execution Node fails with the shared policy before staging or spawning', () => {
  supportsNodeVersion.mockReturnValue(false);
  expect(() => startBridge([], {})).toThrow(`${describeNodePolicy()} is required (current: ${process.versions.node})`);
  expect(supportsNodeVersion).toHaveBeenCalledWith(process.versions.node);
  expect(withDevelopmentStage).not.toHaveBeenCalled();
  expect(spawnSync).not.toHaveBeenCalled();
});

test('default startup launches Electron directly with literal arguments and holds the lease until exit', () => {
  let leased = false;
  const stageEnvironment = { NAIR_OBS_BRIDGE_ADDON: 'staged-addon', NAIR_OBS_BRIDGE_PACKAGE_SHA256: 'a'.repeat(64) };
  withDevelopmentStage.mockImplementation((options, action) => {
    expect(options).toEqual({ reuseExisting: true, requireSelection: true, verifyInElectron: true });
    leased = true;
    try { return action({ environment: stageEnvironment }); } finally { leased = false; }
  });
  spawnSync.mockImplementation(() => {
    expect(leased).toBe(true);
    return { status: 9 };
  });
  expect(startBridge(['--argument=space and & literal'], {
    ELECTRON_RUN_AS_NODE: '1', NAIR_OBS_BRIDGE_RUNTIME: 'inherited', DEV_SERVER: 'http://localhost:8080',
    NAIR_WINDOWS_ADDON: 'unverified-build-addon',
  }, 'unstable')).toBe(9);
  expect(leased).toBe(false);
  expect(spawnSync).toHaveBeenCalledWith('electron-fixture.exe', ['.', '--argument=space and & literal'], {
    cwd: path.resolve(__dirname, '..'), stdio: 'inherit', windowsHide: true,
    env: { ...stageEnvironment, NAIR_OBS_BACKEND: 'bridge', NAIR_UNSTABLE: '1', DEV_SERVER: 'http://localhost:8080' },
  });
});

test('stable startup clears inherited unstable mode without mutating the original environment', () => {
  const environment = { NAIR_UNSTABLE: '1', ELECTRON_RUN_AS_NODE: '1' };
  launchElectron(environment, [], 'stable');
  expect(spawnSync.mock.calls[0][2].env).toEqual({ NAIR_OBS_BACKEND: 'bridge' });
  expect(environment).toEqual({ NAIR_UNSTABLE: '1', ELECTRON_RUN_AS_NODE: '1' });
});

test.each(['osn', 'unknown'])('rejects removed backend before staging or spawning: %s', backend => {
  expect(() => startBridge([], { NAIR_OBS_BACKEND: backend })).toThrow(/official OBS bridge/);
  expect(() => launchElectron({ NAIR_OBS_BACKEND: backend })).toThrow(/official OBS bridge/);
  expect(withDevelopmentStage).not.toHaveBeenCalled();
  expect(spawnSync).not.toHaveBeenCalled();
});

test('default startup includes the Windows addon without an inherited opt-in', () => {
  withDevelopmentStage.mockImplementation((_options, action) => action({ environment: { NAIR_WINDOWS_ADDON: 'verified-stage-addon' } }));
  startBridge([], {});
  expect(spawnSync.mock.calls[0][2].env.NAIR_WINDOWS_ADDON).toBe('verified-stage-addon');
});

test('verification failure never starts Electron', () => {
  withDevelopmentStage.mockImplementation(() => { throw new Error('stale provenance'); });
  expect(() => startBridge([], {})).toThrow('stale provenance');
  expect(spawnSync).not.toHaveBeenCalled();
});

test('spawn errors propagate through the lease callback and signal exits are failures', () => {
  let leased = false;
  withDevelopmentStage.mockImplementation((_options, action) => {
    leased = true;
    try { return action({ environment: {} }); } finally { leased = false; }
  });
  spawnSync.mockReturnValue({ error: new Error('cannot launch') });
  expect(() => startBridge([], {})).toThrow('cannot launch');
  expect(leased).toBe(false);
  spawnSync.mockReturnValue({ status: null, signal: 'SIGTERM' });
  expect(startBridge([], {})).toBe(1);
  expect(leased).toBe(false);
});

test('startup options are consumed while escaped Electron arguments remain literal', () => {
  expect(parseStartupArgs(['--profile-path=space & profile', '--refresh-stage', '--windows-native', '--', '--check-only']))
    .toEqual({ options: { 'profile-path': path.resolve('space & profile'), 'refresh-stage': true, 'windows-native': true },
      electronArgs: ['--check-only'] });
});

test.each([
  ['--profile-path'], ['--build-directory', '--check-only'], ['--node-directory='],
  ['--check-only=false'], ['--check-only', '--check-only'],
])('invalid startup options fail before staging: %j', (...args) => {
  expect(() => startBridge(args, {})).toThrow(/startup (option|switch)/i);
  expect(withDevelopmentStage).not.toHaveBeenCalled();
  expect(spawnSync).not.toHaveBeenCalled();
});

test('check-only verifies with refresh and selected build without launching or creating a profile', () => {
  withDevelopmentStage.mockImplementation((options, action) => {
    expect(options).toEqual({ reuseExisting: false, requireSelection: true, verifyInElectron: false,
      build: path.resolve('selected build') });
    return action({ environment: {} });
  });
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(startBridge(['--check-only', '--refresh-stage', '--build-directory', 'selected build', '--profile-path', 'profile'], {})).toBe(0);
    expect(spawnSync).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

test('profile is explicit only and the inherited environment is not mutated', () => {
  withDevelopmentStage.mockImplementation((_options, action) => action({ environment: {} }));
  const env = { NAIR_CACHE_DIR: 'inherited-profile' };
  startBridge([], env);
  expect(spawnSync.mock.calls[0][2].env.NAIR_CACHE_DIR).toBeUndefined();
  startBridge(['--profile-path', 'isolated profile'], env);
  expect(spawnSync.mock.calls[1][2].env.NAIR_CACHE_DIR).toBe(path.resolve('isolated profile'));
  expect(env.NAIR_CACHE_DIR).toBe('inherited-profile');
});

test('node-directory reexecutes once with channel and literal Electron arguments before staging', () => {
  spawnSync.mockReturnValue({ status: 7 });
  expect(startBridge(['--node-directory', 'other-node', '--check-only', '--', '--profile-path=literal'], {}, 'unstable')).toBe(7);
  expect(withDevelopmentStage).not.toHaveBeenCalled();
  expect(spawnSync).toHaveBeenCalledWith(path.resolve('other-node', 'node.exe'),
    [path.join(__dirname, 'start-bridge.js'), 'unstable', '--check-only', '--', '--profile-path=literal'], expect.any(Object));
});
