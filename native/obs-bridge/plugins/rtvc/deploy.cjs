'use strict';
const path = require('node:path');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const rtvc = require('./verify.cjs');
const receipt = require('../common/asset-receipt');
function prepare({ inputsDirectory }, { output, runtime, provenance }) {
  const pinsPath = path.join(common.root, 'native', 'obs-bridge', 'plugins', 'rtvc', 'inputs.json');
  const base = path.join(inputsDirectory, 'rtvc-assets');
  const pins = rtvc.verifyRtvcInput(base, pinsPath);
  const plan = pins.files.map(pin => ({ pin, source: path.join(base, common.relative(pin.source)),
    destination: path.join(common.relative(pin.destination).startsWith('obs-plugins/') ? runtime : output, common.relative(pin.destination)) }));
  return {
    plan,
    reserved: ['bin/64bit/rtvc-provenance.json'],
    record() {
      receipt.main(['create-node-rtvc-deploy-receipt', pinsPath, __filename, provenance.obsSha256, path.join(output, 'rtvc-provenance.json')]);
      rtvc.verifyUpstreamRtvc(runtime, output, provenance.obsSha256, pinsPath, __filename);
    },
  };
}
module.exports = { prepare };
