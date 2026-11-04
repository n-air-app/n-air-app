const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function verifyUpstreamRtvc(runtimeRoot, runtime, obsSha256, inputsPath, deployScript) {
  const inputs = JSON.parse(fs.readFileSync(inputsPath, 'utf8'));
  const receipt = JSON.parse(fs.readFileSync(path.join(runtime, 'rtvc-provenance.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (receipt.schema !== inputs.schema || receipt.inputsSha256 !== digest(inputsPath)
    || receipt.deployScriptSha256 !== digest(deployScript) || receipt.builtObsSha256 !== obsSha256
    || receipt.baselinePackage !== inputs.baselinePackage || receipt.pluginVersion !== inputs.pluginVersion
    || receipt.runtimeVersion !== inputs.runtimeVersion || JSON.stringify(receipt.files) !== JSON.stringify(inputs.files)) {
    throw new Error('Bridge package: RTVC provenance mismatch');
  }
  for (const file of inputs.files) {
    if (path.isAbsolute(file.destination) || file.destination.includes(':') || file.destination.split(/[\\/]/).includes('..')) {
      throw new Error('Bridge package: unsafe RTVC asset path');
    }
    const directory = file.destination.startsWith('obs-plugins\\') ? runtimeRoot : runtime;
    const installed = path.join(directory, file.destination);
    const stat = fs.lstatSync(installed);
    if (!stat.isFile() || stat.size !== file.size || digest(installed) !== file.sha256) {
      throw new Error(`Bridge package: RTVC asset mismatch ${file.destination}`);
    }
  }
}

module.exports = { verifyUpstreamRtvc };
