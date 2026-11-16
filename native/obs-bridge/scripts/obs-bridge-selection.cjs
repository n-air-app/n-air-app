'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../official/obs-official-config.cjs');

function selectionPath(root) {
  return path.join(path.resolve(root), '.local', 'obs-bridge-selection.json');
}

function assertNoLinks(file) {
  let current = path.resolve(file);
  for (;;) {
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Refusing reparse point: ${current}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function assertSelectionRecord(selection, file, owner) {
  const keys = ['schemaVersion', 'owner', 'presetName', 'binaryDirectory', 'supplier', 'version'];
  if (!selection || Object.keys(selection).length !== keys.length || keys.some(key => !Object.hasOwn(selection, key)) ||
      selection.schemaVersion !== 1 || selection.owner !== owner ||
      typeof selection.presetName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(selection.presetName) ||
      typeof selection.binaryDirectory !== 'string' || !path.isAbsolute(selection.binaryDirectory) ||
      [...selection.binaryDirectory].some(character => character.charCodeAt(0) < 32) ||
      typeof selection.version !== 'string' || !selection.version ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(selection.version) ||
      !['current', 'streamlabs', 'upstream', 'official'].includes(selection.supplier)) {
    throw new Error(`Invalid bridge selection: ${file}. Run native:setup again.`);
  }
}

function assertSelection(selection, file) {
  assertSelectionRecord(selection, file, 'setup-obs-bridge.cjs');
}

function assertOfficialSelection(selection) {
  if (selection.supplier !== 'official' || selection.presetName !== 'obs-bridge-official' ||
      selection.version !== config.version ||
      path.basename(selection.binaryDirectory.replace(/[\\/]+$/, '')) !== config.buildBasename) {
    throw new Error('Obsolete or unsupported bridge selection. Run pnpm run native:setup for official prebuilt OBS.');
  }
}

function readSelectionRecord(root) {
  const file = selectionPath(root);
  assertNoLinks(file);
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('Bridge selection is missing. Run pnpm run native:setup first; no portable fallback is permitted.', { cause: error });
  }
  let selection;
  try {
    // Read immutable historical JSON without rewriting its bytes.
    selection = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Invalid bridge selection JSON: ${file}. Run native:setup again.`);
  }
  return selection;
}

function readSelection(root) {
  const selection = readSelectionRecord(root);
  assertSelection(selection, selectionPath(root));
  assertOfficialSelection(selection);
  return selection;
}

function getSelectionHash(root) {
  const file = selectionPath(root);
  assertNoLinks(file);
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
  // ONLY setup's optimistic atomic replacement may inspect a legacy owner.
  // No reader/executor receives this historical selection as an executable product.
  const selection = readSelectionRecord(root);
  assertSelectionRecord(selection, file,
    selection?.owner === 'setup-obs-bridge.ps1' ? 'setup-obs-bridge.ps1' : 'setup-obs-bridge.cjs');
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function assertExpectedHash(root, expectedHash) {
  if (getSelectionHash(root).toUpperCase() !== expectedHash.toUpperCase()) {
    throw new Error('Bridge selection changed during setup; existing selection preserved.');
  }
}

function prepareSelectionWrite({ root, preset, binaryDirectory, supplier, version, expectedHash }) {
  const file = selectionPath(root);
  assertExpectedHash(root, expectedHash);
  const selection = {
    schemaVersion: 1, owner: 'setup-obs-bridge.cjs', presetName: preset,
    binaryDirectory: path.resolve(binaryDirectory), supplier, version,
  };
  assertSelection(selection, file);
  assertOfficialSelection(selection);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  assertNoLinks(file);
  const stage = `${file}.setup-stage`;
  assertNoLinks(stage);
  let descriptor;
  try {
    // Never truncate or clean up a staging file belonging to someone else.
    descriptor = fs.openSync(stage, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Unowned selection staging file exists: ${stage}`, { cause: error });
    throw error;
  }
  try {
    try {
      fs.writeFileSync(descriptor, JSON.stringify(selection, null, 2), 'utf8');
    } finally {
      fs.closeSync(descriptor);
    }
    assertExpectedHash(root, expectedHash);
  } catch (error) {
    fs.unlinkSync(stage);
    throw error;
  }
  return { path: file, stage };
}

function writeSelection(request) {
  const prepared = prepareSelectionWrite(request);
  const owned = fs.lstatSync(prepared.stage);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(prepared.stage)).digest('hex');
  const assertOwned = () => {
    assertNoLinks(prepared.stage);
    const current = fs.lstatSync(prepared.stage);
    if (current.dev !== owned.dev || current.ino !== owned.ino ||
        crypto.createHash('sha256').update(fs.readFileSync(prepared.stage)).digest('hex') !== hash) {
      throw new Error('Selection staging ownership changed; staging file preserved.');
    }
  };
  try {
    assertExpectedHash(request.root, request.expectedHash);
    assertNoLinks(prepared.path);
    assertOwned();
    // Windows rename replaces the destination atomically. No delete/retry fallback.
    fs.renameSync(prepared.stage, prepared.path);
  } catch (error) {
    assertOwned();
    fs.unlinkSync(prepared.stage);
    throw error;
  }
  return readSelection(request.root);
}

module.exports = { readSelection, assertSelection, assertOfficialSelection, getSelectionHash, prepareSelectionWrite, writeSelection };
