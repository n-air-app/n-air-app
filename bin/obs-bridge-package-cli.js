const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { prepareBridgePackage, copyBridgePackage, configurePackagedBridgeEnvironment, withDevelopmentStage } = require('./obs-bridge-package');

const args = process.argv.slice(2).filter(argument => argument !== '--');
const [operation, destination] = args;
if (['development-stage', 'development-start', 'development-check'].includes(operation)) {
  const build = destination;
  const flags = args.slice(2);
  const windowsNative = flags.includes('--windows-native');
  if (!build || flags.some(flag => !['--windows-native', '--refresh-stage'].includes(flag))
    || new Set(flags).size !== flags.length) {
    throw new Error('Usage: development-stage|development-start|development-check <build-directory> [--windows-native] [--refresh-stage]');
  }
  withDevelopmentStage({ build, reuseExisting: operation !== 'development-stage' && !flags.includes('--refresh-stage') }, result => {
    if (windowsNative) {
      const fs = require('node:fs');
      result.environment.NAIR_WINDOWS_ADDON = path.join(result.directory, 'nair_windows.node');
      if (!fs.existsSync(result.environment.NAIR_WINDOWS_ADDON)) throw new Error('Bridge stage: Windows addon missing');
    }
    const environment = { ...process.env, ...result.environment };
    if (!windowsNative) delete environment.NAIR_WINDOWS_ADDON;
    console.log(JSON.stringify(result, null, 2));
    if (operation === 'development-start') {
      const launched = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'pnpm start'], {
        cwd: path.resolve(__dirname, '..'), env: environment, stdio: 'inherit', windowsHide: true,
      });
      if (launched.error) throw launched.error;
      if (launched.status !== 0) throw new Error(`N Air exited with code ${launched.status}`);
    }
  });
  process.exit(0);
}
if (!['verify', 'stage'].includes(operation) || args.length !== (operation === 'stage' ? 2 : 1)) {
  throw new Error('Usage: node bin\\obs-bridge-package-cli.js verify | stage <resources-directory>');
}
const plan = prepareBridgePackage();
if (operation === 'stage') {
  const resources = path.resolve(__dirname, '..', destination);
  const directory = copyBridgePackage(plan, resources);
  const environment = {};
  configurePackagedBridgeEnvironment(resources, {
    nairObsBackend: 'bridge',
    nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
  }, environment);
  console.log(JSON.stringify({ directory, environment, manifestSha256: plan.manifestSha256 }, null, 2));
}
console.log(JSON.stringify({
  operation,
  files: plan.assets.length,
  sdk: plan.manifest.sdk.commit,
  builtObsSha256: plan.manifest.sdk.provenance.builtObsSha256,
  manifestSha256: plan.manifestSha256,
  releaseReady: plan.manifest.licenseReview.releaseReady,
}, null, 2));
