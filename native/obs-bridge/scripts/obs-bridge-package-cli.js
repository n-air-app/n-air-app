const path = require('node:path');
const { launchElectron } = require('../../../bin/start-bridge');
const { getVersionContext } = require('../../../bin/release/scripts/patchNote');
const { prepareBridgePackage, copyBridgePackage, configurePackagedBridgeEnvironment, withDevelopmentStage } = require('./obs-bridge-package');

const args = process.argv.slice(2).filter(argument => argument !== '--');
const [operation, destination] = args;
if (['development-stage', 'development-start', 'development-check'].includes(operation)) {
  const build = destination;
  const flags = args.slice(2);
  // --windows-native is a compatibility no-op: the verified addon is always required.
  if (!build || flags.some(flag => !['--windows-native', '--refresh-stage'].includes(flag))
    || new Set(flags).size !== flags.length) {
    throw new Error('Usage: development-stage|development-start|development-check <build-directory> [--windows-native] [--refresh-stage]');
  }
  withDevelopmentStage({ build, requireSelection: true,
    reuseMatchingBuild: operation === 'development-stage' && !flags.includes('--refresh-stage'),
    reuseExisting: operation !== 'development-stage' && !flags.includes('--refresh-stage') }, result => {
    const environment = { ...process.env, ...result.environment };
    console.log(JSON.stringify(result, null, 2));
    if (operation === 'development-start') {
      process.exitCode = launchElectron(environment, [], getVersionContext(`v${require('../../../package.json').version}`).channel);
    }
  });
  process.exit(process.exitCode || 0);
}
if (!['verify', 'stage'].includes(operation) || args.length !== (operation === 'stage' ? 2 : 1)) {
  throw new Error('Usage: node native\\obs-bridge\\scripts\\obs-bridge-package-cli.js verify | stage <resources-directory>');
}
const plan = prepareBridgePackage();
if (operation === 'stage') {
  const resources = path.resolve(__dirname, '../../..', destination);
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
