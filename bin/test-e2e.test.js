jest.mock('node:child_process', () => ({ spawnSync: jest.fn(() => ({ status: 0 })) }));
jest.mock('./obs-bridge-package', () => ({ withDevelopmentStage: jest.fn() }));
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('./obs-bridge-package');
const { parseArguments, main } = require('./test-e2e');

test('no selectors means all E2E/API files', () => {
  expect(parseArguments(['bridge'])).toEqual({ backend: 'bridge', pattern: undefined, files: [] });
});

test.each(['--test-name-pattern', '--test-name-pattern=^Duplicate scene$'])('accepts focused selection with %s', option => {
  const selector = option.includes('=') ? [option] : [option, '^Duplicate scene$'];
  expect(parseArguments(['bridge', '--', ...selector, 'scenes.js']))
    .toEqual({ backend: 'bridge', pattern: '^Duplicate scene$', files: ['scenes.js'] });
});

test.each([
  ['unknown'], ['bridge', '--unknown'], ['bridge', '--test-name-pattern'],
  ['bridge', '--test-name-pattern=['],
  ['bridge', '--test-name-pattern=a', '--test-name-pattern=b'],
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
  process.env.NAIR_OBS_BRIDGE_RUNTIME = 'unsupported-inherited-runtime';
  const environment = { NAIR_OBS_BRIDGE_RUNTIME: 'verified-stage-runtime', NAIR_OBS_BRIDGE_PACKAGE_SHA256: 'a'.repeat(64) };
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
    log.mockRestore();
  }
});

test('OSN runs without preparing a bridge stage', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const previousExit = process.exitCode;
  withDevelopmentStage.mockClear();
  try {
    main(['osn', 'scenes.js']);
    expect(withDevelopmentStage).not.toHaveBeenCalled();
    expect(spawnSync).toHaveBeenLastCalledWith(process.execPath, expect.any(Array),
      expect.objectContaining({ env: expect.objectContaining({ NAIR_OBS_BACKEND: 'osn' }) }));
  } finally {
    process.exitCode = previousExit;
    log.mockRestore();
  }
});
