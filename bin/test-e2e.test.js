jest.mock('node:child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0 })) }));
jest.mock('../native/obs-bridge/scripts/obs-bridge-package', () => ({ withDevelopmentStage: jest.fn() }));
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { parseArguments, main } = require('./test-e2e');

test.each([
  [undefined, undefined, true],
  ['synthetic-server', undefined, true],
  [undefined, 'synthetic-secret', true],
  ['synthetic-server', 'synthetic-secret', false],
])('streaming API test registers an explicit skip only when credentials are missing (%#)', (server, key, skipped) => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const ts = require('typescript');
  const register = jest.fn();
  register.skip = jest.fn();
  const consoleMock = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  const source = fs.readFileSync(require.resolve('../test/api/streaming.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  vm.runInNewContext(outputText, {
    exports: {},
    process: { env: { NAIR_TEST_STREAM_SERVER: server, NAIR_TEST_STREAM_KEY: key } },
    console: consoleMock,
    require: name => name === '../helpers/webdriver'
      ? { test: register, useWebdriver: jest.fn() }
      : {},
  });
  const streamingCalls = register.mock.calls.filter(([title]) => title === 'Streaming to server via API');
  expect(streamingCalls).toHaveLength(skipped ? 0 : 1);
  expect(register.skip.mock.calls).toEqual(skipped
    ? [['Streaming to server via API', expect.any(Function)]]
    : []);
  expect(register).toHaveBeenCalledWith('Recording via API', expect.any(Function));
  Object.values(consoleMock).forEach(log => expect(log).not.toHaveBeenCalled());
});

test('no selectors means all E2E/API files', () => {
  expect(parseArguments([])).toEqual({ backend: 'bridge', pattern: undefined, files: [] });
  expect(parseArguments(['bridge'])).toEqual({ backend: 'bridge', pattern: undefined, files: [] });
});

test.each(['--test-name-pattern', '--test-name-pattern=^Duplicate scene$'])('accepts focused selection with %s', option => {
  const selector = option.includes('=') ? [option] : [option, '^Duplicate scene$'];
  expect(parseArguments(['bridge', '--', ...selector, 'scenes.js']))
    .toEqual({ backend: 'bridge', pattern: '^Duplicate scene$', files: ['scenes.js'] });
});

test.each([
  ['osn'], ['bridge', '--unknown'], ['bridge', '--test-name-pattern'],
  ['bridge', '--test-name-pattern=['],
  ['bridge', '--test-name-pattern=a', '--test-name-pattern=b'],
  ['--test-shard'], ['--test-shard=0/4'], ['--test-shard=5/4'], ['--test-shard=1/0'],
  ['--test-shard=1/4', '--test-shard=2/4'],
])('rejects invalid arguments: %j', (...args) => {
  expect(() => parseArguments(args)).toThrow();
});

test('bridge preparation failure never runs tests or falls back to OSN', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  spawnSync.mockClear();
  withDevelopmentStage.mockImplementation(() => { throw new Error('run pnpm run native:setup'); });
  try {
    expect(() => main(['bridge', 'scenes.js'])).toThrow(/native:setup/);
    expect(spawnSync).not.toHaveBeenCalled();
  } finally { log.mockRestore(); }
});

test('bridge tests run exclusively with verified stage paths instead of inherited overrides', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const previousExit = process.exitCode;
  const previousRuntime = process.env.NAIR_OBS_BRIDGE_RUNTIME;
  const previousWindowsAddon = process.env.NAIR_WINDOWS_ADDON;
  process.env.NAIR_OBS_BRIDGE_RUNTIME = 'unsupported-inherited-runtime';
  process.env.NAIR_WINDOWS_ADDON = 'unsupported-inherited-addon';
  const environment = { NAIR_OBS_BRIDGE_RUNTIME: 'verified-stage-runtime', NAIR_OBS_BRIDGE_PACKAGE_SHA256: 'a'.repeat(64),
    NAIR_WINDOWS_ADDON: 'verified-stage-addon' };
  withDevelopmentStage.mockImplementation((_options, action) => action({ directory: 'verified-stage', environment }));
  try {
    main(['bridge', '--test-name-pattern=scene', 'scenes.js']);
    expect(spawnSync).toHaveBeenLastCalledWith(process.execPath,
      expect.arrayContaining(['--test-name-pattern=scene', 'scenes.js']),
      expect.objectContaining({ env: expect.objectContaining({ ...environment, NAIR_OBS_BACKEND: 'bridge' }) }));
  } finally {
    process.exitCode = previousExit;
    if (previousRuntime === undefined) delete process.env.NAIR_OBS_BRIDGE_RUNTIME;
    else process.env.NAIR_OBS_BRIDGE_RUNTIME = previousRuntime;
    if (previousWindowsAddon === undefined) delete process.env.NAIR_WINDOWS_ADDON;
    else process.env.NAIR_WINDOWS_ADDON = previousWindowsAddon;
    log.mockRestore();
  }
});

test('OSN is rejected without running tests or preparing a stage', () => {
  spawnSync.mockClear();
  withDevelopmentStage.mockClear();
  expect(() => main(['osn', 'scenes.js'])).toThrow(/OSN is unsupported/);
  expect(withDevelopmentStage).not.toHaveBeenCalled();
  expect(spawnSync).not.toHaveBeenCalled();
});

test('default E2E entry point forwards CI shards with the staged environment', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const previousExit = process.exitCode;
  let leased = false;
  withDevelopmentStage.mockImplementation((_options, action) => {
    leased = true;
    try { return action({ directory: 'stage', environment: {} }); } finally { leased = false; }
  });
  spawnSync.mockImplementation(() => {
    expect(leased).toBe(true);
    return { status: 7 };
  });
  try {
    main(['--test-shard', '2/4', 'scenes.js']);
    expect(spawnSync).toHaveBeenLastCalledWith(process.execPath,
      expect.arrayContaining(['--test-shard=2/4', 'scenes.js']),
      expect.objectContaining({ env: expect.objectContaining({ NAIR_OBS_BACKEND: 'bridge' }) }));
    expect(process.exitCode).toBe(7);
    expect(leased).toBe(false);
  } finally {
    spawnSync.mockImplementation(() => ({ status: 0 }));
    process.exitCode = previousExit;
    log.mockRestore();
  }
});
