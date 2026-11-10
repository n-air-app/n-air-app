jest.mock('node:child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0 })) }));
jest.mock('electron', () => 'electron-fixture.exe');
jest.mock('./obs-bridge-package', () => ({ withDevelopmentStage: jest.fn() }));
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('./obs-bridge-package');
const { startBridge, launchElectron } = require('./start-bridge');

beforeEach(() => {
  jest.clearAllMocks();
  spawnSync.mockImplementation(() => ({ status: 0 }));
});

test('default startup launches Electron directly with literal arguments and holds the lease until exit', () => {
  let leased = false;
  const stageEnvironment = { NAIR_OBS_BRIDGE_RUNTIME: 'verified-stage', NAIR_WINDOWS_ADDON: 'verified-stage-addon' };
  withDevelopmentStage.mockImplementation((options, action) => {
    expect(options).toEqual({ reuseExisting: true, requireSelection: true });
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
