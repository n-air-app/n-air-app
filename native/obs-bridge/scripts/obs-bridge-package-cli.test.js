const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function runCli(operation, flags = [], stageError) {
  const directory = path.resolve('verified-stage');
  const environment = { NAIR_WINDOWS_ADDON: path.join(directory, 'nair_windows.node') };
  const launchElectron = jest.fn(() => 0);
  const withDevelopmentStage = jest.fn((_options, action) => {
    if (stageError) throw stageError;
    return action({ directory, environment });
  });
  const fakeProcess = { argv: ['node', 'cli', operation, 'selected-build', ...flags],
    env: { NAIR_WINDOWS_ADDON: 'unverified-build-addon' }, exit: jest.fn() };
  const dependencies = {
    'node:path': path,
    '../../../bin/start-bridge': { launchElectron },
    '../../../bin/release/scripts/patchNote': { getVersionContext: () => ({ channel: 'stable' }) },
    './obs-bridge-package': { withDevelopmentStage },
    '../../../package.json': { version: '1.0.0' },
  };
  // Model process.exit without terminating Jest or executing the stage/verify CLI branch.
  const exited = new Error('fixture process exit');
  fakeProcess.exit.mockImplementation(() => { throw exited; });
  try {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'obs-bridge-package-cli.js'), 'utf8'), {
      require: name => {
        if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
        return dependencies[name];
      },
      process: fakeProcess,
      console: { log: jest.fn() },
    });
  } catch (error) {
    if (error !== exited) throw error;
  }
  return { launchElectron, withDevelopmentStage, environment };
}

test.each([[[]], [['--windows-native']]])('development start always forwards the verified Windows addon with flags %j', flags => {
  const result = runCli('development-start', flags);
  expect(result.withDevelopmentStage).toHaveBeenCalledWith({ build: 'selected-build', requireSelection: true, reuseExisting: true, reuseMatchingBuild: false }, expect.any(Function));
  expect(result.launchElectron).toHaveBeenCalledWith(result.environment, [], 'stable');
});

test.each(['development-stage', 'development-check'])('%s requires verified staging without launching Electron', operation => {
  const result = runCli(operation, ['--windows-native', '--refresh-stage']);
  expect(result.withDevelopmentStage.mock.calls[0][0].reuseExisting).toBe(false);
  expect(result.launchElectron).not.toHaveBeenCalled();
});

test.each([[['--windows-native', '--windows-native']], [['--unknown']]])('rejects invalid flags %j', flags => {
  expect(() => runCli('development-start', flags)).toThrow(/Usage/);
});

test('verification failure never reaches Electron or a build-directory fallback', () => {
  expect(() => runCli('development-start', [], new Error('missing nair_windows.node'))).toThrow(/missing nair_windows/);
});
