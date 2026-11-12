'use strict';
const fs = require('node:fs');
const path = require('node:path');
const common = require('../scripts/obs-bridge-setup-common.cjs');
const rtvc = require('../scripts/obs-bridge-rtvc');
const receipt = require('../scripts/obs-bridge-asset-receipt');

function validateRuntime(inputsDirectory, outputDir) {
  const output = path.resolve(outputDir);
  if (path.basename(output) !== '64bit' || path.basename(path.dirname(output)) !== 'bin') throw new Error('Deploy requires bin/64bit layout');
  const runtime = path.dirname(path.dirname(output));
  common.separate(runtime, inputsDirectory); common.assertTree(inputsDirectory); common.assertTree(runtime);
  const pins = common.json(path.join(common.root, 'native', 'obs-bridge', 'scripts', 'obs-official-inputs.json'));
  const provenance = common.json(path.join(output, 'official-runtime-provenance.json'));
  if (provenance.schemaVersion !== 1 || provenance.releaseReady !== false || provenance.supplier !== 'official'
    || provenance.version !== pins.source.tag || provenance.sdkSourceCommit !== pins.source.commit
    || provenance.runtimeArchiveSha256 !== pins.runtime.sha256 || provenance.obsSha256 !== common.digest(path.join(output, 'obs.dll'))
    || provenance.muxHelperSha256 !== common.digest(path.join(output, 'obs-ffmpeg-mux.exe'))) throw new Error('Deploy requires pinned official provenance');
  return { output, runtime, provenance };
}
function validatePlan(runtime, plan, reserved) {
  const destinations = new Map(reserved.map(item => [common.relative(item).toLowerCase(), item]));
  for (const entry of plan) {
    const relative = common.relative(path.relative(runtime, entry.destination));
    if (destinations.has(relative.toLowerCase())) throw new Error('Duplicate deploy destination');
    destinations.set(relative.toLowerCase(), relative);
    common.assertDownload(entry.source, entry.pin.sha256, entry.pin.size);
  }
  for (const [name, relative] of destinations) {
    if ([...destinations.keys()].some(other => other.startsWith(name + '/'))) throw new Error('Deploy path overlap');
    let target = path.join(runtime, relative); common.assertNoLinks(target);
    if (fs.existsSync(target)) throw new Error(`Deploy destination must be absent: ${target}`);
    for (target = path.dirname(target); target !== runtime; target = path.dirname(target)) {
      if (fs.existsSync(target) && !fs.lstatSync(target).isDirectory()) throw new Error('Deploy parent collision');
    }
  }
}
function copyPlan(plan) {
  for (const { source, destination, pin } of plan) {
    common.assertDownload(source, pin.sha256, pin.size); common.assertNoLinks(destination);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    common.assertDownload(destination, pin.sha256, pin.size);
  }
}
function deploy({ inputsDirectory, outputDir }) {
  const { output, runtime, provenance } = validateRuntime(inputsDirectory, outputDir);
  const pinsPath = path.join(common.root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json');
  const base = path.join(inputsDirectory, 'rtvc-assets');
  const pins = rtvc.verifyRtvcInput(base, pinsPath);
  const plan = pins.files.map(pin => ({ pin, source: path.join(base, common.relative(pin.source)),
    destination: path.join(common.relative(pin.destination).startsWith('obs-plugins/') ? runtime : output, common.relative(pin.destination)) }));
  validatePlan(runtime, plan, ['bin/64bit/rtvc-provenance.json']); copyPlan(plan);
  receipt.main(['create-node-rtvc-deploy-receipt', pinsPath, __filename, provenance.obsSha256, path.join(output, 'rtvc-provenance.json')]);
  rtvc.verifyUpstreamRtvc(runtime, output, provenance.obsSha256, pinsPath, __filename);
}
module.exports = { deploy, validateRuntime, validatePlan, copyPlan };
if (require.main === module) {
  try {
    const options = common.parseArgs(process.argv.slice(2)); common.assertOptions(options, ['inputsDirectory', 'outputDir']); deploy(options);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
