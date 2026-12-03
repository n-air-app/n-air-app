'use strict';
const fs = require('node:fs');
const path = require('node:path');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const rtvc = require('./verify.cjs');
const receipt = require('../common/asset-receipt');

function acquire({ root = common.root, inputsDirectory, offline = false }) {
  const pinsPath = path.join(root, 'native', 'obs-bridge', 'plugins', 'rtvc', 'inputs.json');
  const pins = rtvc.validateRtvcInputs(common.json(pinsPath));
  common.assertTree(inputsDirectory);
  const directory = path.join(inputsDirectory, 'rtvc-assets');
  const stage = `${directory}.stage`; const cache = path.join(inputsDirectory, 'cache');
  for (const item of [directory, stage, cache]) common.assertNoLinks(item);
  common.assertTree(cache);
  if (fs.existsSync(stage)) throw new Error('Incomplete RTVC input preserved');
  if (fs.existsSync(directory)) {
    rtvc.verifyRtvcInput(directory, pinsPath);
    for (const spec of pins.inputIdentity.downloads) common.assertDownload(path.join(cache, spec.file), spec.sha256, spec.bytes);
    return directory;
  }
  const downloads = new Map(pins.inputIdentity.downloads.map(spec => [spec.url, common.download(spec, cache, { offline })]));
  fs.mkdirSync(stage);
  const expanded = path.join(stage, 'archive'); fs.mkdirSync(expanded);
  for (const spec of pins.inputIdentity.downloads) {
    if (spec.file.endsWith('.zip')) {
      // The immutable archive hash binds all members; selected DLLs have their
      // own pins. Match legacy behavior by permitting other safe flat DLLs.
      const archive = downloads.get(spec.url);
      const members = common.zipEntries(fs.readFileSync(archive), true);
      const expected = pins.files.filter(file => file.origin === spec.url).map(file => path.posix.basename(file.source.replace(/\\/g, '/'))).sort();
      if (expected.some(name => !members.some(member => member.name === name))) throw new Error('Missing RTVC ZIP inventory');
      const output = path.join(expanded, spec.file); fs.mkdirSync(output);
      common.extract(archive, output, { flatDll: true });
    }
  }
  for (const file of pins.files) {
    const spec = pins.inputIdentity.downloads.find(item => item.url === file.origin);
    const source = spec.file.endsWith('.zip') ? path.join(expanded, spec.file, path.posix.basename(common.relative(file.source))) : downloads.get(file.origin);
    common.assertDownload(source, file.sha256, file.size);
    const destination = path.join(stage, common.relative(file.source));
    common.assertNoLinks(destination); fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  }
  common.assertTree(expanded); fs.rmSync(expanded, { recursive: true });
  receipt.main(['create-input-receipt', pinsPath, path.join(stage, 'rtvc-input-provenance.json')]);
  rtvc.verifyRtvcInput(stage, pinsPath);
  common.move(stage, directory);
  return directory;
}
module.exports = { acquire };
if (require.main === module) {
  try {
    const options = common.parseArgs(process.argv.slice(2)); common.assertOptions(options, ['inputsDirectory', 'offline']); acquire(options);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
