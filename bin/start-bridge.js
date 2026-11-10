const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('./obs-bridge-package');

function launchElectron(environment, args = [], channel) {
  if (environment.NAIR_OBS_BACKEND && environment.NAIR_OBS_BACKEND !== 'bridge') {
    throw new Error('Only the official OBS bridge is supported');
  }
  if (channel && !['stable', 'unstable'].includes(channel)) throw new Error(`Unsupported start channel: ${channel}`);
  const env = { ...environment, NAIR_OBS_BACKEND: 'bridge' };
  if (channel === 'stable') delete env.NAIR_UNSTABLE;
  if (channel === 'unstable') env.NAIR_UNSTABLE = '1';
  // Do not inherit Node-mode from diagnostic shells.
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), ['.', ...args], {
    cwd: path.resolve(__dirname, '..'), env, stdio: 'inherit', windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function startBridge(args = [], environment = process.env, channel) {
  if (environment.NAIR_OBS_BACKEND && environment.NAIR_OBS_BACKEND !== 'bridge') {
    throw new Error('Only the official OBS bridge is supported');
  }
  // spawnSync keeps the stage lease until Electron exits; no pnpm start recursion.
  return withDevelopmentStage({ reuseExisting: true, requireSelection: true }, stage =>
    launchElectron({ ...environment, ...stage.environment }, args, channel));
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const channel = ['stable', 'unstable'].includes(args[0]) ? args.shift() : undefined;
  process.exitCode = startBridge(args, process.env, channel);
}

module.exports = { launchElectron, startBridge };
