'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const official = require('../../official/obs-bridge-official');
const sourceCommon = require('../common/plugin-source-common.cjs');
const deployment = require('../common/plugin-deploy-common.cjs');

const inputsPath = path.join(__dirname, 'inputs.json');
const patchPath = path.join(__dirname, 'safety.patch.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const inventory = directory => official.spoutSourceInventory(directory);

function inputs() {
  const spec = common.json(inputsPath);
  if (spec.schema !== 1 || spec.name !== 'ndi' || spec.module !== 'obs-ndi'
    || spec.target !== 'obs_official_ndi' || !Array.isArray(spec.units) || !spec.units.length) {
    throw new Error('NDI plugin: invalid inputs');
  }
  return spec;
}

function verifySource(inputsDirectory, parentDirectory) {
  const spec = inputs();
  sourceCommon.verifyPlugin(inputsDirectory, parentDirectory, spec);
  return spec;
}

function acquireSource(inputsDirectory) {
  const spec = inputs();
  sourceCommon.acquire(inputsDirectory, `${spec.name}-source`, spec);
}

function patches(inputsDirectory) {
  const manifest = common.json(patchPath);
  return manifest.files.map(({ file, replacements }) => {
    const source = path.join(inputsDirectory, 'ndi-source', file);
    official.assertPlain(source);
    let bytes = fs.readFileSync(source, 'utf8');
    if (replacements.some(({ after }) => after && bytes.includes(after))) throw new Error(`NDI patch preimage mismatch: ${file}`);
    for (const { before, after } of replacements) {
      if (!before || bytes.split(before).length !== 2) throw new Error(`NDI patch preimage mismatch: ${file}`);
      bytes = bytes.replace(before, after);
    }
    return { file, bytes: Buffer.from(bytes) };
  });
}

function derivedFiles(inputsDirectory) {
  const changed = patches(inputsDirectory);
  return inventory(path.join(inputsDirectory, 'ndi-source')).map(entry => {
    const patch = changed.find(item => item.file === entry.path);
    return { ...entry, ...(patch ? { bytes: patch.bytes.length, sha256: hash(patch.bytes) } : {}) };
  });
}

function derive(inputsDirectory, binaryDirectory, create = true) {
  return sourceCommon.deriveOwnedSource({
    inputsDirectory,
    binaryDirectory,
    name: inputs().name,
    inputsSha256: hash(fs.readFileSync(inputsPath)),
    patchSha256: hash(fs.readFileSync(patchPath)),
    files: derivedFiles(inputsDirectory),
    patches: patches(inputsDirectory),
    create,
  });
}

function assets(inputsDirectory) {
  const manifest = inputs();
  const directory = path.join(inputsDirectory, 'ndi-source');
  return inventory(directory).flatMap(entry => {
    let destination;
    if (entry.path.startsWith('data/')) destination = `data/obs-plugins/${manifest.module}/${entry.path.slice(5)}`;
    else if (/(?:licen[cs]e|copying|copyright|notice)/i.test(path.basename(entry.path)) || entry.path.startsWith('lib/ndi/')) {
      destination = `licenses/${manifest.module}/${entry.path}`;
    }
    return destination ? [{ path: destination, bytes: entry.bytes, sha256: entry.sha256, from: path.join(directory, entry.path) }] : [];
  });
}

function prepare({ inputsDirectory }, { runtime, includeStock }) {
  const manifest = inputs();
  return {
    plan: includeStock ? deployment.planAssets(runtime, assets(inputsDirectory)) : [],
    reserved: [`obs-plugins/64bit/${manifest.module}.dll`],
  };
}

function compiled(binary) {
  const manifest = inputs();
  const built = path.join(binary, 'official-plugins', `${manifest.module}.dll`);
  official.assertPlain(built);
  const bytes = fs.readFileSync(built);
  official.normalizePe(bytes);
  return { module: manifest.module, path: `obs-plugins/64bit/${manifest.module}.dll`, bytes: bytes.length, sha256: hash(bytes), built };
}

module.exports = { inputs, verifySource, acquireSource, patches, derivedFiles, derive, assets, prepare, compiled, patchPath };
