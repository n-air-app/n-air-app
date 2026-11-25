const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { supportsNodeVersion, describeNodePolicy } = require('../native/obs-bridge/scripts/node-runtime-policy.cjs');

function parseStartupArgs(args) {
  const options = {};
  const electronArgs = [];
  const values = ['profile-path', 'build-directory', 'node-directory'];
  const switches = ['check-only', 'refresh-stage', 'windows-native'];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--') {
      electronArgs.push(...args.slice(index + 1));
      break;
    }
    const [flag, ...parts] = argument.split('=');
    const name = flag.slice(2);
    if (!flag.startsWith('--') || ![...values, ...switches].includes(name)) {
      electronArgs.push(argument);
      continue;
    }
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate startup option: ${flag}`);
    if (switches.includes(name)) {
      if (parts.length) throw new Error(`Startup switch does not accept a value: ${flag}`);
      options[name] = true;
    } else {
      const value = parts.length ? parts.join('=') : args[++index];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for startup option: ${flag}`);
      options[name] = path.resolve(value);
    }
  }
  return { options, electronArgs };
}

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
  if (channel && !['stable', 'unstable'].includes(channel)) throw new Error(`Unsupported start channel: ${channel}`);
  const { options, electronArgs } = parseStartupArgs(args);
  if (options['node-directory']) {
    const executable = path.join(options['node-directory'], 'node.exe');
    if (!fs.statSync(executable).isFile()) throw new Error(`Node executable is missing: ${executable}`);
    if (path.resolve(executable).toLowerCase() !== path.resolve(process.execPath).toLowerCase()) {
      const forwarded = Object.entries(options).filter(([name]) => name !== 'node-directory')
        .flatMap(([name, value]) => typeof value === 'boolean' ? [`--${name}`] : [`--${name}`, value]);
      const env = { ...environment, PATH: `${options['node-directory']}${path.delimiter}${environment.PATH || ''}` };
      const result = spawnSync(executable, [__filename, ...(channel ? [channel] : []), ...forwarded, '--', ...electronArgs], {
        env, stdio: 'inherit', windowsHide: true,
      });
      if (result.error) throw result.error;
      return result.status ?? 1;
    }
  }
  if (!supportsNodeVersion(process.versions.node)) {
    throw new Error(`${describeNodePolicy()} is required (current: ${process.versions.node})`);
  }
  const env = { ...environment };
  delete env.NAIR_CACHE_DIR;
  delete env.NAIR_OBS_BRIDGE_BACKEND;
  delete env.NAIR_OBS_BRIDGE_RUNTIME;
  delete env.NAIR_WINDOWS_ADDON;
  if (options['profile-path']) env.NAIR_CACHE_DIR = options['profile-path'];
  const stageOptions = { reuseExisting: !options['refresh-stage'], requireSelection: true,
    verifyInElectron: !options['check-only'] };
  if (options['build-directory']) stageOptions.build = options['build-directory'];
  // spawnSync keeps the stage lease until Electron exits; no pnpm start recursion.
  return withDevelopmentStage(stageOptions, stage => {
    if (options['check-only']) {
      console.log('Startup prerequisites verified; Electron was not launched.');
      return 0;
    }
    return launchElectron({ ...env, ...stage.environment }, electronArgs, channel);
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const channel = ['stable', 'unstable'].includes(args[0]) ? args.shift() : undefined;
  process.exitCode = startBridge(args, process.env, channel);
}

module.exports = { launchElectron, startBridge, parseStartupArgs };
