const path = require('node:path');
const { prepareBridgePackage, copyBridgePackage, configurePackagedBridgeEnvironment } = require('./obs-bridge-package');

const args = process.argv.slice(2).filter(argument => argument !== '--');
const [operation, destination] = args;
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
