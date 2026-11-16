'use strict';
const fs = require('node:fs');
const path = require('node:path');
const common = require('./obs-bridge-setup-common.cjs');
const config = require('../official/obs-official-config.cjs');

const targets = [
  config.defaultInputsDirectory,
  '.local/obs-official-node-build',
  '.local/obs-bridge-stage',
  '.local/obs-bridge-e2e',
  '.local/obs-bridge-selection.json',
  'native/obs-bridge/CMakeUserPresets.json',
];
const leases = [
  '.local/obs-bridge-stage/resources/.obs-bridge-lease',
  '.local/obs-bridge-e2e/resources/.obs-bridge-lease',
];

function clearNative({ root = common.root, dryRun = false } = {}) {
  for (const file of leases) {
    if (fs.existsSync(path.join(root, file))) throw new Error(`Stop native processes and inspect lease: ${file}`);
  }
  const remove = targets.map(file => path.join(root, file));
  for (const file of remove) common.assertNoLinks(file);
  for (const file of remove) {
    if (!fs.existsSync(file)) continue;
    console.log(`削除: ${file}`);
    if (!dryRun) fs.rmSync(file, { recursive: true, force: true });
  }
}

function main(args) {
  try {
    if (args.length > 1 || args.some(arg => arg !== '--dry-run')) throw new Error('Usage: native:clear [--dry-run]');
    clearNative({ dryRun: args.includes('--dry-run') });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { clearNative, main };
if (require.main === module) main(process.argv.slice(2));
