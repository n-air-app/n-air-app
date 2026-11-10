const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { verifyOfficialRuntime, matchesManifestHash } = require('./obs-bridge-official');

const root = path.resolve(__dirname, '..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const requireFile = file => {
  if (!fs.lstatSync(file).isFile()) throw new Error(`Bridge package: missing file or forbidden symlink ${file}`);
  return file;
};

function walk(directory, prefix = '') {
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Bridge package: invalid directory or forbidden symlink ${directory}`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Bridge package: symlink forbidden ${relative}`);
    if (entry.isDirectory()) {
      return walk(path.join(directory, entry.name), relative);
    }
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

function selectedBuild(options) {
  const explicit = options.build || process.env.NAIR_OBS_BRIDGE_BUILD;
  if (explicit && !options.requireSelection) return path.resolve(explicit);
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  if (!fs.existsSync(selectionFile)) throw new Error('Bridge package: no selected build; run pnpm run native:setup first');
  const selection = readJson(requireFile(selectionFile));
  if (selection.schemaVersion !== 1 || selection.owner !== 'setup-obs-bridge.ps1'
    || selection.presetName !== 'obs-bridge-official' || selection.version !== '30.2.3'
    || selection.supplier !== 'official' || typeof selection.binaryDirectory !== 'string'
    || !path.isAbsolute(selection.binaryDirectory)) {
    throw new Error('Bridge package: unsupported or invalid selection; run pnpm run native:setup for the official runtime');
  }
  const selected = path.resolve(selection.binaryDirectory);
  if (explicit && path.resolve(explicit) !== selected) throw new Error('Bridge package: build must match the official selection');
  return selected;
}

/** Prepare only existing build products; never build, download or change the legacy OSN. */
function prepareBridgePackage(options = {}) {
  const build = selectedBuild(options);
  const runtimePath = path.join(build, 'bridge-runtime-path.txt');
  const configuredRuntime = fs.existsSync(runtimePath) ? fs.readFileSync(requireFile(runtimePath), 'utf8').trim() : undefined;
  const selectedRuntime = options.runtime || process.env.NAIR_OBS_BRIDGE_RUNTIME || configuredRuntime;
  if (!selectedRuntime || !path.isAbsolute(selectedRuntime)) {
    throw new Error('Bridge package: official runtime must be explicit or CMake-configured and absolute; run pnpm run native:setup');
  }
  const runtime = path.resolve(selectedRuntime);
  if (!fs.existsSync(path.join(runtime, 'official-runtime-provenance.json'))) {
    throw new Error('Bridge package: only official runtime provenance is supported; run pnpm run native:setup');
  }
  return prepareOfficialPackage(build, runtime, options);
}

function prepareOfficialPackage(build, runtime, options) {
  const inputsDirectory = path.dirname(path.resolve(options.source || process.env.NAIR_OBS_BRIDGE_SDK_SOURCE
    || path.join(root, '.local', 'obs-official-30.2.3-inputs', 'obs-source')));
  const runtimeRoot = path.join(build, 'official-runtime');
  if (runtime !== path.join(runtimeRoot, 'bin', '64bit')) throw new Error('Bridge package: invalid official runtime layout');
  const inputsFile = path.join(root, 'scripts', 'obs-official-inputs.json');
  const ownerHash = fs.readFileSync(requireFile(path.join(build, 'obs-official-build-owner.txt')), 'utf8').trim();
  if (!matchesManifestHash(inputsFile, ownerHash)) throw new Error('Bridge package: official build ownership mismatch');
  const verified = verifyOfficialRuntime(inputsDirectory, runtimeRoot);
  const assets = [];
  const add = (from, to, verifiedSha256) => assets.push({ from: requireFile(from), path: to,
    sha256: verifiedSha256 || hash(fs.readFileSync(from)) });
  add(path.join(build, 'obs_bridge.node'), 'obs_bridge.node');
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'bin', '64bit', 'obs_backend.exe'));
  add(path.join(build, 'nair_windows.node'), 'nair_windows.node');
  for (const file of verified.files) add(file.from, path.join('runtime', file.path), file.sha256);
  for (const file of ['obs-official-inputs.json', 'obs-upstream-preview-inputs.json']) {
    add(path.join(root, 'scripts', file), path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json'), path.join('licenses', 'build-inputs', 'rtvc-inputs.json'));
  for (const file of ['spout-inputs.json', 'plugins-inputs.json', 'motion-stock.patch.json', 'ndi-safety.patch.json']) {
    add(path.join(root, 'native', 'obs-bridge', 'official', file), path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  const manifest = { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory: 'runtime/bin/64bit',
    sdk: { repository: verified.pins.source.repository, tag: verified.pins.source.tag,
      sdkSourceCommit: verified.pins.source.commit, provenance: verified.provenance },
    licenseReview: { releaseReady: false, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

function verifyPackagedBridge(directory, manifestSha256) {
  const bytes = fs.readFileSync(requireFile(path.join(directory, 'package-manifest.json')));
  if (!/^[a-f0-9]{64}$/.test(manifestSha256) || hash(bytes) !== manifestSha256) {
    throw new Error('Bridge package: package manifest hash mismatch');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || manifest.backend !== 'bridge' || !Array.isArray(manifest.files)) {
    throw new Error('Bridge package: invalid package manifest');
  }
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
  const runtime = manifest.runtimeDirectory;
  for (const file of ['obs_bridge.node', 'nair_windows.node', path.join(runtime, 'obs_backend.exe'), path.join(runtime, 'obs.dll'),
    path.join(runtime, 'official-runtime-provenance.json')]) {
    if (!names.has(file)) throw new Error(`Bridge package: missing manifest asset ${file}`);
  }
  const actual = walk(directory).filter(file => file !== 'package-manifest.json');
  if (actual.length !== names.size || actual.some(file => !names.has(file))) {
    throw new Error('Bridge package: unexpected or missing packaged assets');
  }
  return manifest;
}

function copyBridgePackage(plan, resourcesPath) {
  const directory = path.join(resourcesPath, 'obs-bridge');
  if (fs.existsSync(directory)) throw new Error('Bridge package: destination already exists');
  fs.mkdirSync(directory, { recursive: true });
  for (const asset of plan.assets) {
    if (hash(fs.readFileSync(requireFile(asset.from))) !== asset.sha256) throw new Error(`Bridge package: build input changed ${asset.path}`);
    const target = safePath(directory, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(asset.from, target);
  }
  fs.writeFileSync(path.join(directory, 'package-manifest.json'), plan.manifestBytes);
  verifyPackagedBridge(directory, plan.manifestSha256);
  return directory;
}

/** Call in Electron main before creating any windows; child processes inherit these paths. */
function configurePackagedBridgeEnvironment(resourcesPath, metadata, environment = process.env) {
  if (environment.NAIR_OBS_BACKEND && environment.NAIR_OBS_BACKEND !== 'bridge') throw new Error('Bridge package: only the official bridge is supported');
  if (metadata.nairObsBackend !== 'bridge') throw new Error('Bridge package: official bridge metadata is required');
  if (metadata.nairObsBridge?.directory !== 'obs-bridge') throw new Error('Bridge package: invalid package metadata');
  const directory = path.join(resourcesPath, 'obs-bridge');
  const manifest = verifyPackagedBridge(directory, metadata.nairObsBridge.manifestSha256);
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
    NAIR_OBS_BRIDGE_PACKAGE_SHA256: metadata.nairObsBridge.manifestSha256,
  });
  return true;
}

function withDevelopmentStage(options, action) {
  options = { ...options, build: selectedBuild(options) };
  const resources = path.resolve(options.resources || path.join(root, '.local', 'obs-bridge-stage', 'resources'));
  for (let ancestor = resources; ; ancestor = path.dirname(ancestor)) {
    if (fs.existsSync(ancestor) && !fs.lstatSync(ancestor).isDirectory()) {
      throw new Error('Bridge stage: invalid directory or forbidden symlink');
    }
    if (path.dirname(ancestor) === ancestor) break;
  }
  fs.mkdirSync(resources, { recursive: true });
  const lock = path.join(resources, '.obs-bridge-lease');
  // Keep the lease for the entire application lifetime. A stale lease fails closed after abnormal termination.
  const descriptor = fs.openSync(lock, 'wx');
  const directory = path.join(resources, 'obs-bridge');
  const pending = path.join(resources, '.obs-bridge-pending');
  const previous = path.join(resources, '.obs-bridge-previous');
  try {
    fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    if (fs.existsSync(pending) || fs.existsSync(previous)) throw new Error('Bridge stage: incomplete previous update; inspect staging directories');
    const receiptPath = path.join(resources, '.obs-bridge-stage.json');
    if (options.reuseExisting && fs.existsSync(directory) && fs.existsSync(receiptPath)) {
      const receipt = readJson(requireFile(receiptPath));
      if (receipt.version !== 1 || typeof receipt.build !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.manifestSha256)) {
        throw new Error('Bridge stage: invalid stage receipt; refresh the stage before launching');
      }
      if (receipt.build === path.resolve(options.build)) {
        const environment = {};
        configurePackagedBridgeEnvironment(resources, {
          nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: receipt.manifestSha256 },
        }, environment);
        return action({ directory, environment, manifestSha256: receipt.manifestSha256 });
      }
    }
    const plan = prepareBridgePackage(options);
    // Compile-time reuse compares the CURRENT verified build, not just its path.
    // Keep startup's receipt-only reuse separate: it intentionally needs no build.
    if (options.reuseMatchingBuild && fs.existsSync(directory) && fs.existsSync(receiptPath)) {
      const receipt = readJson(requireFile(receiptPath));
      if (receipt.version === 1 && receipt.build === options.build && receipt.manifestSha256 === plan.manifestSha256) {
        const environment = {};
        configurePackagedBridgeEnvironment(resources, {
          nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
        }, environment);
        return action({ directory, environment, manifestSha256: plan.manifestSha256 });
      }
    }
    copyBridgePackage(plan, pending);
    if (fs.existsSync(directory)) fs.renameSync(directory, previous);
    try { fs.renameSync(path.join(pending, 'obs-bridge'), directory); } catch (error) {
      throw new Error(`Bridge stage: installation failed (no launch): ${error.message}`, { cause: error });
    }
    fs.rmSync(pending, { recursive: true, force: true });
    fs.rmSync(previous, { recursive: true, force: true });
    fs.writeFileSync(receiptPath, JSON.stringify({ version: 1, build: options.build, manifestSha256: plan.manifestSha256 }));
    const environment = {};
    configurePackagedBridgeEnvironment(resources, {
      nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
    }, environment);
    return action({ directory, environment, manifestSha256: plan.manifestSha256 });
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

function assertPublicationReady(plan = prepareBridgePackage()) {
  if (plan.manifest.supplier !== 'official' || plan.manifest.licenseReview?.releaseReady !== true) {
    throw new Error('Official OBS bridge publication is blocked: licenseReview.releaseReady must be true; use package:local for local validation');
  }
}

module.exports = { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment, withDevelopmentStage, assertPublicationReady };
