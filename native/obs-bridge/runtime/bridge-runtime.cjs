'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const requireFile = file => {
  if (!fs.lstatSync(file).isFile()) throw new Error(`Bridge package: missing file or forbidden symlink ${file}`);
  return file;
};

function walk(directory, prefix = '') {
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Bridge package: invalid directory or forbidden symlink ${directory}`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Bridge package: symlink forbidden ${relative}`);
    if (entry.isDirectory()) return walk(path.join(directory, entry.name), relative);
    if (!entry.isFile()) throw new Error(`Bridge package: unsupported entry ${relative}`);
    return [relative];
  }).sort();
}

function safePath(directory, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
    || relative.includes(':') || relative.split(/[\\/]/).includes('..')) {
    throw new Error('Bridge package: unsafe manifest path');
  }
  const resolved = path.resolve(directory, relative);
  if (!resolved.startsWith(path.resolve(directory) + path.sep)) throw new Error('Bridge package: escaping manifest path');
  return resolved;
}

function requiredBridgeAssets(runtime) {
  return ['obs_bridge.node', 'nair_windows.node', path.join(runtime, 'obs_backend.exe'), path.join(runtime, 'obs.dll'),
    path.join(runtime, 'official-runtime-provenance.json')];
}

function verifyPackagedBridge(directory, manifestSha256) {
  const manifest = readBridgeManifest(directory, manifestSha256);
  if (manifest.development === true) {
    throw new Error('Bridge package: development stages are not trusted packages');
  }
  return verifyBridgeAssets(directory, manifest);
}

function readBridgeManifest(directory, manifestSha256) {
  const bytes = fs.readFileSync(requireFile(path.join(directory, 'package-manifest.json')));
  if (!/^[a-f0-9]{64}$/.test(manifestSha256) || hash(bytes) !== manifestSha256) {
    throw new Error('Bridge package: package manifest hash mismatch');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || manifest.backend !== 'bridge' || !Array.isArray(manifest.files)) {
    throw new Error('Bridge package: invalid package manifest');
  }
  return manifest;
}

function verifyBridgeAssets(directory, manifest) {
  if (manifest.supplier !== 'official' || manifest.runtimeDirectory !== 'runtime/bin/64bit') {
    throw new Error('Bridge package: only official runtime packages are supported; run pnpm run native:setup and refresh the stage');
  }
  const names = new Set();
  for (const file of manifest.files) {
    const target = safePath(directory, file.path);
    if (names.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256)
      || hash(fs.readFileSync(requireFile(target))) !== file.sha256) {
      throw new Error(`Bridge package: asset hash mismatch ${file.path}`);
    }
    names.add(file.path);
  }
  for (const file of requiredBridgeAssets(manifest.runtimeDirectory)) {
    if (!names.has(file)) throw new Error(`Bridge package: missing manifest asset ${file}`);
  }
  const actual = walk(directory).filter(file => file !== 'package-manifest.json');
  if (actual.length !== names.size || actual.some(file => !names.has(file))) {
    throw new Error('Bridge package: unexpected or missing packaged assets');
  }
  return manifest;
}

function configureBridgeEnvironment(resourcesPath, metadata, environment) {
  validateBridgeEnvironmentMetadata(metadata, environment);
  const directory = path.join(resourcesPath, 'obs-bridge');
  const manifest = verifyPackagedBridge(directory, metadata.nairObsBridge.manifestSha256);
  return configureVerifiedBridgeEnvironment(resourcesPath, metadata.nairObsBridge.manifestSha256, manifest, environment);
}

function validateBridgeEnvironmentMetadata(metadata, environment) {
  if (environment.NAIR_OBS_BACKEND && environment.NAIR_OBS_BACKEND !== 'bridge') throw new Error('Bridge package: only the official bridge is supported');
  if (metadata.nairObsBackend !== 'bridge') throw new Error('Bridge package: official bridge metadata is required');
  if (metadata.nairObsBridge?.directory !== 'obs-bridge') throw new Error('Bridge package: invalid package metadata');
}

function configureVerifiedBridgeEnvironment(resourcesPath, manifestSha256, manifest, environment) {
  const directory = path.join(resourcesPath, 'obs-bridge');
  const runtime = path.join(directory, manifest.runtimeDirectory);
  if (environment.NDI_RUNTIME_DIR_V5 === undefined) {
    const ndi = path.join(environment.ProgramFiles || 'C:/Program Files', 'NDI', 'NDI 6 Runtime', 'v6');
    if (fs.existsSync(path.join(ndi, 'Processing.NDI.Lib.x64.dll'))) environment.NDI_RUNTIME_DIR_V5 = ndi;
  }
  Object.assign(environment, {
    NAIR_OBS_BACKEND: 'bridge',
    NAIR_WINDOWS_ADDON: path.join(directory, 'nair_windows.node'),
    NAIR_OBS_BRIDGE_ADDON: path.join(directory, 'obs_bridge.node'),
    NAIR_OBS_BRIDGE_BACKEND: path.join(runtime, 'obs_backend.exe'),
    NAIR_OBS_BRIDGE_RUNTIME: runtime,
    NAIR_OBS_BRIDGE_PACKAGE_SHA256: manifestSha256,
  });
  return true;
}

function configurePackagedBridgeEnvironment(resourcesPath, metadata, environment = process.env) {
  return configureBridgeEnvironment(resourcesPath, metadata, environment);
}

function verifyDevelopmentBridge(directory, manifestSha256) {
  const manifest = readBridgeManifest(directory, manifestSha256);
  if (manifest.development === true && manifest.licenseReview?.releaseReady !== false) {
    throw new Error('Bridge stage: development publication must remain blocked');
  }
  return verifyBridgeAssets(directory, manifest);
}

function configureDevelopmentBridgeStartup(environment) {
  const addon = environment.NAIR_OBS_BRIDGE_ADDON;
  if (!addon || !path.isAbsolute(addon) || path.basename(addon) !== 'obs_bridge.node'
    || path.basename(path.dirname(addon)) !== 'obs-bridge') {
    throw new Error('Bridge stage: start requires an official staged addon path');
  }
  const directory = path.dirname(addon);
  const manifestSha256 = environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256;
  const manifest = verifyDevelopmentBridge(directory, manifestSha256);
  return configureVerifiedBridgeEnvironment(path.dirname(directory), manifestSha256, manifest, environment);
}

module.exports = {
  hash,
  requireFile,
  walk,
  safePath,
  requiredBridgeAssets,
  verifyPackagedBridge,
  verifyDevelopmentBridge,
  configureDevelopmentBridgeStartup,
  readBridgeManifest,
  verifyBridgeAssets,
  configurePackagedBridgeEnvironment,
  validateBridgeEnvironmentMetadata,
  configureVerifiedBridgeEnvironment,
};
