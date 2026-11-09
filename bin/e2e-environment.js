const path = require('node:path');
const { verifyPackagedBridge } = require('./obs-bridge-package');

const bridgeVariables = [
  'NAIR_OBS_BRIDGE_ADDON',
  'NAIR_OBS_BRIDGE_BACKEND',
  'NAIR_OBS_BRIDGE_RUNTIME',
  'NAIR_OBS_BRIDGE_PACKAGE_SHA256',
];

function createE2eEnvironment(environment, cacheDir) {
  const result = { NODE_ENV: 'test', NAIR_CACHE_DIR: cacheDir };
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    const key = Object.keys(environment).find(key => key.toLowerCase() === name.toLowerCase());
    if (key && environment[key]) result[name] = environment[key];
  }
  const backend = environment.NAIR_OBS_BACKEND || 'osn';
  if (!['osn', 'bridge'].includes(backend)) throw new Error(`Unknown E2E OBS backend: ${backend}`);
  result.NAIR_OBS_BACKEND = backend;
  if (backend === 'bridge') {
    for (const name of bridgeVariables) {
      const value = environment[name];
      if (!value || (name !== 'NAIR_OBS_BRIDGE_PACKAGE_SHA256' && !path.isAbsolute(value))) {
        throw new Error(`E2E bridge requires explicit ${name}`);
      }
      result[name] = value;
    }
    const directory = path.dirname(result.NAIR_OBS_BRIDGE_ADDON);
    const manifest = verifyPackagedBridge(directory, result.NAIR_OBS_BRIDGE_PACKAGE_SHA256);
    const runtime = path.join(directory, manifest.runtimeDirectory);
    if (result.NAIR_OBS_BRIDGE_ADDON !== path.join(directory, 'obs_bridge.node')
      || result.NAIR_OBS_BRIDGE_RUNTIME !== runtime
      || result.NAIR_OBS_BRIDGE_BACKEND !== path.join(runtime, 'obs_backend.exe')) {
      throw new Error('E2E bridge paths must use the verified official package');
    }
    result.NAIR_OBS_BRIDGE_STDERR_PATH = path.resolve(cacheDir, 'obs-backend-stderr.log');
  }
  return result;
}

module.exports = { createE2eEnvironment };
