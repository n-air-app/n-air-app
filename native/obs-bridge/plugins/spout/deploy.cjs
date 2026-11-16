'use strict';
const path = require('node:path');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const official = require('../../official/obs-bridge-official');
const receipt = require('../common/asset-receipt');

function prepare({ inputsDirectory }, { output, runtime, provenance }) {
  const pinsPath = path.join(__dirname, 'inputs.json');
  const pins = official.validateSpoutInputs(common.json(pinsPath));
  official.verifySpoutSource(inputsDirectory);
  const source = path.join(inputsDirectory, 'spout-source');
  const sdk = path.join(source, pins.sdkSource.path);
  const plan = pins.files.map(pin => ({ pin, source: path.join(pin.origin === 'license' ? __dirname : pin.origin === 'sdk' ? sdk : source, pin.source),
    destination: path.join(runtime, pin.destination) }));
  return {
    plan,
    reserved: ['bin/64bit/spout-provenance.json', pins.compiledPlugin],
    record() {
      receipt.main(['create-node-spout-deploy-receipt', pinsPath, __filename, provenance.obsSha256, path.join(output, 'spout-provenance.json')]);
      official.verifyOfficialSpout(runtime, provenance.obsSha256, pinsPath, __filename, { prepared: true });
    },
  };
}
module.exports = { prepare };
