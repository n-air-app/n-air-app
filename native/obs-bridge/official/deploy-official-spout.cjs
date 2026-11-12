'use strict';
const path = require('node:path');
const common = require('../scripts/obs-bridge-setup-common.cjs');
const official = require('../scripts/obs-bridge-official');
const receipt = require('../scripts/obs-bridge-asset-receipt');
const { validateRuntime, validatePlan, copyPlan } = require('./deploy-official-rtvc.cjs');

function deploy({ inputsDirectory, outputDir }) {
  const { output, runtime, provenance } = validateRuntime(inputsDirectory, outputDir);
  const pinsPath = path.join(__dirname, 'spout-inputs.json');
  const pins = official.validateSpoutInputs(common.json(pinsPath));
  official.verifySpoutSource(inputsDirectory);
  const source = path.join(inputsDirectory, 'spout-source');
  const sdk = path.join(source, pins.sdkSource.path);
  const plan = pins.files.map(pin => ({ pin, source: path.join(pin.origin === 'license' ? __dirname : pin.origin === 'sdk' ? sdk : source, pin.source),
    destination: path.join(runtime, pin.destination) }));
  validatePlan(runtime, plan, ['bin/64bit/spout-provenance.json', pins.compiledPlugin]); copyPlan(plan);
  receipt.main(['create-node-spout-deploy-receipt', pinsPath, __filename, provenance.obsSha256, path.join(output, 'spout-provenance.json')]);
  official.verifyOfficialSpout(runtime, provenance.obsSha256, pinsPath, __filename, { prepared: true });
}
module.exports = { deploy };
if (require.main === module) {
  try {
    const options = common.parseArgs(process.argv.slice(2)); common.assertOptions(options, ['inputsDirectory', 'outputDir']); deploy(options);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
