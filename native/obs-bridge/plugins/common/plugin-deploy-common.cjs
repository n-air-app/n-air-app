'use strict';
const fs = require('node:fs');
const path = require('node:path');
const common = require('../../scripts/obs-bridge-setup-common.cjs');

function validateRuntime(inputsDirectory, outputDir) {
  const output = path.resolve(outputDir);
  if (path.basename(output) !== '64bit' || path.basename(path.dirname(output)) !== 'bin') throw new Error('Deploy requires bin/64bit layout');
  const runtime = path.dirname(path.dirname(output));
  common.separate(runtime, inputsDirectory); common.assertTree(inputsDirectory); common.assertTree(runtime);
  const pins = common.json(path.join(common.root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'));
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

function planAssets(runtime, assets) {
  return assets.map(({ path: file, bytes, sha256, from }) => ({
    pin: { size: bytes, sha256 },
    source: from,
    destination: path.join(runtime, file),
  }));
}

module.exports = { validateRuntime, validatePlan, copyPlan, planAssets };
