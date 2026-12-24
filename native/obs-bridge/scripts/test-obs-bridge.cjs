'use strict';

const path = require('node:path');
const execution = require('./compile-obs-bridge.cjs');

function testBridge(root, ctest, presetName, testRegex = '', deps = execution.createDependencies()) {
  execution.requireExecutionPreset(root, presetName, 'testPresets', deps);
  const args = ['--preset', presetName, '--output-on-failure', '--no-tests=error', '--parallel', '1'];
  if (testRegex) args.push('--tests-regex', testRegex);
  execution.invokeCommand(ctest, args, path.join(root, 'native', 'obs-bridge'),
    'Native tests (run pnpm run native:compile first if build artifacts are missing)', deps);
}

function invokeTest(options = {}, deps = execution.createDependencies()) {
  const { root, presetName, toolchain } = execution.prepareExecution(
    options.root || path.resolve(__dirname, '../../..'), options.presetName, deps,
  );
  const ctest = path.join(path.dirname(toolchain.cmake), 'ctest.exe');
  execution.requireFile(ctest, deps);
  // Test never configures, builds, downloads or stages anything.
  testBridge(root, ctest, presetName, options.testRegex, deps);
}

module.exports = { testBridge, invokeTest };

if (require.main === module) {
  process.exitCode = execution.runCli(invokeTest, process.argv.slice(2), true);
}
