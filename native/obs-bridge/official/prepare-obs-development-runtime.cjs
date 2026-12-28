'use strict';

const fs = require('node:fs');
const path = require('node:path');
const common = require('../scripts/obs-bridge-setup-common.cjs');
const config = require('./obs-official-config.cjs');

// A mutable development copy is not proof of historical runtime provenance.
// Never verify/rewrite the strict runtime's receipts to accommodate new recipes.
function verifyBasicRuntime(runtime) {
  common.assertNoLinks(runtime);
  if (!fs.lstatSync(runtime).isDirectory()) throw new Error(`Required runtime directory: ${runtime}`);
  const marker = path.join(runtime, 'bin', '64bit', 'official-runtime-provenance.json');
  const record = common.json(marker);
  if (record.schemaVersion !== 1 || record.supplier !== 'official' || record.version !== config.version
    || record.releaseReady !== false) throw new Error(`Development runtime requires official OBS ${config.version} with releaseReady false`);
  for (const relative of ['bin/64bit/obs.dll', 'data/libobs/default.effect']) {
    const file = path.join(runtime, relative);
    common.assertNoLinks(file); common.requireFile(file);
  }
  return runtime;
}

function prepareDevelopmentRuntime({ binaryDirectory }) {
  if (typeof binaryDirectory !== 'string' || !path.isAbsolute(binaryDirectory)) throw new Error('Absolute build directory required');
  const runtime = path.join(binaryDirectory, 'development-runtime');
  const stage = `${runtime}.stage`;
  for (const file of [binaryDirectory, runtime, stage]) common.assertNoLinks(file);
  if (fs.existsSync(stage)) throw new Error('Incomplete development runtime initialization preserved');
  if (fs.existsSync(runtime)) return verifyBasicRuntime(runtime);
  const original = verifyBasicRuntime(path.join(binaryDirectory, 'official-runtime'));
  console.log('[native:compile] 開発用ランタイムを初回コピーしています...');
  fs.cpSync(original, stage, {
    recursive: true, errorOnExist: true, force: false, dereference: false,
    filter(source) {
      common.assertNoLinks(source);
      const name = path.basename(source);
      return name === 'official-runtime-provenance.json' || !/(?:provenance|receipt|origin|owner)/i.test(name);
    },
  });
  verifyBasicRuntime(stage);
  // Deliberately no common.move: it would scan the entire copied tree again.
  if (fs.existsSync(runtime)) throw new Error('Development runtime destination appeared; initialization preserved');
  fs.renameSync(stage, runtime);
  console.log('[native:compile] 開発用ランタイムの初回コピーが完了しました');
  return runtime;
}

module.exports = { prepareDevelopmentRuntime, verifyBasicRuntime };
