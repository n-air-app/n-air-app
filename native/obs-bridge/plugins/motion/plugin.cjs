'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const official = require('../../official/obs-bridge-official');
const deployment = require('../common/plugin-deploy-common.cjs');

const inputsPath = path.join(__dirname, 'inputs.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const inventory = directory => official.spoutSourceInventory(directory);

function inputs() {
  const spec = common.json(inputsPath);
  if (spec.schema !== 2 || spec.name !== 'motion' || spec.module !== 'motion-transition'
    || spec.source !== 'repository' || spec.target !== 'obs_official_motion'
    || !Array.isArray(spec.units) || !spec.units.length || !Array.isArray(spec.files)
    || spec.files.some(file => common.relative(file) !== file)
    || new Set(spec.files).size !== spec.files.length
    || spec.units.some(file => !spec.files.includes(file))) {
    throw new Error('Motion plugin: invalid inputs');
  }
  return spec;
}

function sourceDirectory() {
  return path.join(__dirname, 'source');
}

function verifySource() {
  const spec = inputs();
  const files = inventory(sourceDirectory());
  if (JSON.stringify(files.map(file => file.path).sort()) !== JSON.stringify([...spec.files].sort())) {
    throw new Error('Motion plugin: repository source inventory mismatch');
  }
  return spec;
}

function acquireSource() {
  verifySource();
}

function derive() {
  const spec = verifySource();
  return {
    owner: 'motion/plugin.cjs', plugin: spec.name, schema: 2, source: spec.source,
    inputsSha256: hash(fs.readFileSync(inputsPath)),
    files: inventory(sourceDirectory()),
  };
}

function assets() {
  const manifest = verifySource();
  const directory = sourceDirectory();
  return inventory(directory).flatMap(entry => {
    if (!entry.path.startsWith('data/')) {
      return [{ path: `licenses/${manifest.module}/${entry.path}`, bytes: entry.bytes, sha256: entry.sha256, from: path.join(directory, entry.path) }];
    }
    const destination = `data/obs-plugins/${manifest.module}/${entry.path.slice(5)}`;
    return [{ path: destination, bytes: entry.bytes, sha256: entry.sha256, from: path.join(directory, entry.path) }];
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

module.exports = { inputs, sourceDirectory, verifySource, acquireSource, derive, assets, prepare, compiled };
