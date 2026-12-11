'use strict';
const common = require('./obs-bridge-setup-common.cjs');
const selection = require('./obs-bridge-selection.cjs');

function invokeSetup(options = {}, dependencies = {}) {
  common.assertOptions(options, ['root', 'supplier', 'inputsDirectory', 'binaryDirectory', 'presetName', 'offline']);
  const root = options.root || common.root;
  if (options.supplier && options.supplier !== 'official') throw new Error(`Deprecated or unsupported OBS supplier: ${options.supplier}`);
  const expectedHash = selection.getSelectionHash(root);
  const write = dependencies.writeSelection || selection.writeSelection;
  if (typeof write !== 'function') throw new Error('Atomic selection writeSelection API is required; selection preserved');
  console.log(`[native:setup] 開始${options.offline ? '（オフライン）' : ''}`);
  const ready = (dependencies.setup || require('../official/setup-obs-official.cjs').invokeSetup)({ ...options, root });
  console.log('[native:setup] 構成の選択を保存しています...');
  write({ root, preset: ready.presetName, binaryDirectory: ready.binaryDirectory, supplier: ready.supplier, version: ready.version, expectedHash });
  console.log(`Selected OBS configuration: ${ready.supplier} (${ready.presetName})`);
  console.log('[native:setup] 完了（コンパイルは行っていません）');
  return ready;
}
function main(args) {
  try { invokeSetup(common.parseArgs(args)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { invokeSetup, main };
if (require.main === module) main(process.argv.slice(2));
