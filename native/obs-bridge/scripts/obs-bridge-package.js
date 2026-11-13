const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifyOfficialRuntime, matchesManifestHash, assertPlain } = require('./obs-bridge-official');
const config = require('./obs-official-config.cjs');

const root = path.resolve(__dirname, '../../..');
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
  assertPlain(selectionFile);
  const selection = readJson(requireFile(selectionFile));
  if (selection.schemaVersion !== 1 || selection.owner !== 'setup-obs-bridge.cjs'
    || selection.presetName !== 'obs-bridge-official' || selection.version !== config.version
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

// Development uses existing deployed products, not packaging provenance checks.
// The official marker is preserved for the renderer's fixed OBS validator; it
// is descriptive metadata here, never evidence of trusted packaging inputs.
function prepareDevelopmentPackage(options) {
  const build = selectedBuild(options);
  const runtimeRoot = path.join(build, 'development-runtime');
  if (!fs.existsSync(runtimeRoot)) {
    throw new Error('Bridge stage: development-runtime is missing; run pnpm run native:compile');
  }
  assertPlain(build, true);
  assertPlain(runtimeRoot, true);
  const marker = path.join(runtimeRoot, 'bin', '64bit', 'official-runtime-provenance.json');
  assertPlain(marker);
  const provenance = readJson(marker);
  if (provenance.supplier !== 'official' || provenance.version !== config.version) {
    throw new Error('Bridge stage: only the official development runtime is supported; run pnpm run native:compile');
  }
  const assets = [];
  const add = (from, to) => assets.push({ from: requireFile(from), path: to,
    sha256: hash(fs.readFileSync(from)) });
  add(path.join(build, 'obs_bridge.node'), 'obs_bridge.node');
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'bin', '64bit', 'obs_backend.exe'));
  add(path.join(build, 'nair_windows.node'), 'nair_windows.node');
  // Walk only the development deployment once; never scan SDK/source trees or
  // interpret plugin origin receipts. Keep plugin binaries, data and licenses.
  for (const file of walk(runtimeRoot)) {
    const name = path.basename(file).toLowerCase();
    if (file === path.join('bin', '64bit', 'obs_backend.exe')) continue;
    if (name !== 'official-runtime-provenance.json'
      && /(?:provenance|receipt|origin).*\.json$/.test(name)) continue;
    if (deployRuntimeAsset(file)) add(path.join(runtimeRoot, file), path.join('runtime', file));
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  const manifest = { version: 1, backend: 'bridge', supplier: 'official', development: true,
    runtimeDirectory: 'runtime/bin/64bit',
    sdk: { repository: config.pins.source.repository, tag: provenance.version,
      sdkSourceCommit: provenance.sdkSourceCommit, provenance },
    licenseReview: { releaseReady: false, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

// Configuration paths are discovery hints, NOT ownership receipts. The caller
// must still verify the build owner and the complete input/runtime/source origin.
function configuredInputs(build, runtime) {
  const unsafe = value => /[;"$]/.test(value) || [...value].some(character => character.charCodeAt(0) < 32);
  const absolute = value => {
    if (typeof value !== 'string' || !path.isAbsolute(value) || unsafe(value)) {
      throw new Error('Bridge package: invalid absolute configured input path');
    }
    return path.resolve(value);
  };
  const samePath = (left, right) => process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase() : left === right;
  const read = file => {
    assertPlain(file);
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  };
  const cacheFile = path.join(build, 'CMakeCache.txt');
  let inputsFile;
  let presetInputs;
  let cacheValues;
  if (fs.existsSync(cacheFile)) {
    const lines = read(cacheFile).split(/\r?\n/);
    cacheValues = key => {
      const entries = lines.filter(line => line.startsWith(`${key}:`));
      if (entries.length !== 1 || !new RegExp(`^${key}:(?:FILEPATH|PATH|STRING)=`).test(entries[0])) {
        throw new Error(`Bridge package: invalid CMake cache input ${key}`);
      }
      return absolute(entries[0].slice(entries[0].indexOf('=') + 1));
    };
    inputsFile = cacheValues('OBS_BRIDGE_INPUTS_FILE');
  } else {
    // A setup-only tree may not yet have a cache. Never use another build's
    // currently selected inputs (explicit packaging/E2E builds are independent).
    const presetFile = path.join(root, 'native', 'obs-bridge', 'CMakeUserPresets.json');
    const document = JSON.parse(read(presetFile));
    const nativeRoot = path.dirname(presetFile);
    const presets = (document.configurePresets || []).filter(preset => {
      const binary = preset.binaryDir;
      if (typeof binary !== 'string') return false;
      const expanded = binary.replace(/^\$\{sourceDir\}/, nativeRoot);
      return path.isAbsolute(expanded) && !unsafe(expanded)
        && samePath(path.resolve(expanded), build);
    });
    const preset = presets[0];
    const vendor = preset?.vendor?.['n-air-app/obs-bridge-setup/1'];
    const official = preset?.vendor?.['n-air-app/obs-official-setup/1'];
    if (presets.length !== 1 || preset.name !== 'obs-bridge-official'
      || preset.inherits !== 'obs-bridge-official-base' || preset.generator !== 'Ninja'
      || vendor?.owner !== 'setup-obs-bridge.cjs' || vendor.generation !== 'node-v1'
      || vendor.generator !== 'setup-obs-bridge.cjs'
      || official?.owner !== 'setup-obs-official.cjs' || official.generation !== 'node-v1'
      || official.generator !== 'setup-obs-official.cjs') {
      throw new Error('Bridge package: no matching owned official input preset; specify source or run pnpm run native:setup');
    }
    require('./obs-bridge-setup-common.cjs').assertRecipe(official.generatorRecipe, 'setup');
    presetInputs = absolute(vendor.inputsDirectory);
    inputsFile = absolute(preset.cacheVariables?.OBS_BRIDGE_INPUTS_FILE);
    const toolchain = JSON.parse(read(path.join(presetInputs, 'toolchain.json')));
    if (toolchain.schemaVersion !== 1 || toolchain.presetName !== preset.name
      || toolchain.generation !== 'node-v1'
      || !samePath(absolute(toolchain.inputsFile), inputsFile)) {
      throw new Error('Bridge package: configured input toolchain mismatch');
    }
    require('./obs-bridge-setup-common.cjs').assertRecipe(toolchain.generatorRecipe, 'setup');
  }
  const lines = read(inputsFile).split(/\r?\n/);
  const configuredPath = key => {
    const entries = lines.filter(line => new RegExp(`^\\s*set\\(\\s*${key}(?:\\s|\\))`).test(line));
    const match = entries.length === 1
      && new RegExp(`^set\\(${key} "([^"\\r\\n]+)" CACHE STRING "Pinned official input" FORCE\\)$`).exec(entries[0]);
    if (!match) throw new Error(`Bridge package: invalid generated input ${key}`);
    return absolute(match[1]);
  };
  const inputs = configuredPath('OBS_OFFICIAL_INPUTS_DIR');
  if (!samePath(inputsFile, path.join(inputs, 'inputs.cmake'))
    || (presetInputs && !samePath(presetInputs, inputs))
    || !samePath(configuredPath('OBS_SDK_ROOT'), path.join(inputs, 'sdk'))
    || !samePath(configuredPath('OBS_RUNTIME_DIR'), runtime)) {
    throw new Error('Bridge package: configured input/build layout mismatch');
  }
  if (cacheValues && ['OBS_OFFICIAL_INPUTS_DIR', 'OBS_SDK_ROOT', 'OBS_RUNTIME_DIR'].some(key =>
    !samePath(cacheValues(key), configuredPath(key)))) {
    throw new Error('Bridge package: cache/generated input mismatch');
  }
  return inputs;
}

function verifyNodeBuildOwner(build, inputsDirectory) {
  const owners = [path.join(inputsDirectory, 'setup-owner.json'), path.join(build, 'obs-official-node-build-owner.json')]
    .map(file => {
      assertPlain(file);
      return readJson(file);
    });
  for (const owner of owners) {
    if (owner.owner !== 'setup-obs-official.cjs' || owner.schemaVersion !== 2
      || !matchesManifestHash(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-official-inputs.json'), owner.manifestSha256)
      || !matchesManifestHash(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-inputs.json'), owner.commonManifestSha256)) {
      throw new Error('Bridge package: Node setup/build ownership mismatch; preserve old trees and run pnpm run native:setup');
    }
    require('./obs-bridge-setup-common.cjs').assertRecipe(owner.generatorRecipe, 'setup');
  }
  if (JSON.stringify(owners[0]) !== JSON.stringify(owners[1])) {
    throw new Error('Bridge package: Node build ownership mismatch with inputs setup identity');
  }
}

// Deployment subset only: never trim the fully verified input/build runtime or
// change its provenance. Keep dependencies, helper processes and legal notices.
function deployRuntimeAsset(relative) {
  const file = relative.replace(/\\/g, '/').toLowerCase();
  if (file === 'bin/64bit/obs64.exe') return false;
  if (/^(?:bin|data|obs-plugins)\/.*\.pdb$/.test(file)) return false;
  return file !== 'data/obs-studio/locale.ini'
    && !/^data\/obs-studio\/(?:images|locale|themes)\//.test(file);
}

function prepareOfficialPackage(build, runtime, options) {
  const runtimeRoot = path.join(build, 'official-runtime');
  if (runtime !== path.join(runtimeRoot, 'bin', '64bit')) throw new Error('Bridge package: invalid official runtime layout');
  const inputsFile = path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-official-inputs.json');
  assertPlain(build, true);
  const ownerFile = path.join(build, 'obs-official-build-owner.txt');
  assertPlain(ownerFile);
  const ownerHash = fs.readFileSync(ownerFile, 'utf8').trim();
  if (!matchesManifestHash(inputsFile, ownerHash)) throw new Error('Bridge package: official build ownership mismatch');
  const source = options.source || process.env.NAIR_OBS_BRIDGE_SDK_SOURCE;
  if (source && (typeof source !== 'string' || !path.isAbsolute(source)
    || path.basename(path.resolve(source)) !== 'obs-source'
    || /[;"$]/.test(source) || [...source].some(character => character.charCodeAt(0) < 32))) {
    throw new Error('Bridge package: invalid absolute official source path');
  }
  const inputsDirectory = source ? path.dirname(path.resolve(source)) : configuredInputs(build, runtime);
  verifyNodeBuildOwner(build, inputsDirectory);
  const verified = verifyOfficialRuntime(inputsDirectory, runtimeRoot);
  const assets = [];
  const add = (from, to, verifiedSha256) => assets.push({ from: requireFile(from), path: to,
    sha256: verifiedSha256 || hash(fs.readFileSync(from)) });
  add(path.join(build, 'obs_bridge.node'), 'obs_bridge.node');
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'bin', '64bit', 'obs_backend.exe'));
  add(path.join(build, 'nair_windows.node'), 'nair_windows.node');
  for (const file of verified.files) {
    if (deployRuntimeAsset(file.path)) add(file.from, path.join('runtime', file.path), file.sha256);
  }
  for (const file of ['obs-official-inputs.json', 'obs-upstream-preview-inputs.json']) {
    add(path.join(root, 'native', 'obs-bridge', 'scripts', file), path.join('licenses', 'build-inputs', file));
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
    licenseReview: { releaseReady: true, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

function requiredBridgeAssets(runtime) {
  return ['obs_bridge.node', 'nair_windows.node', path.join(runtime, 'obs_backend.exe'), path.join(runtime, 'obs.dll'),
    path.join(runtime, 'official-runtime-provenance.json')];
}

function verifyPackagedBridge(directory, manifestSha256) {
  return verifyStageBridge(directory, manifestSha256, false);
}

/** Development/E2E only; packaged and publication APIs remain strict. */
function verifyDevelopmentBridge(directory, manifestSha256) {
  return verifyStageBridge(directory, manifestSha256, true);
}

function verifyStageBridge(directory, manifestSha256, allowDevelopment) {
  const bytes = fs.readFileSync(requireFile(path.join(directory, 'package-manifest.json')));
  if (!/^[a-f0-9]{64}$/.test(manifestSha256) || hash(bytes) !== manifestSha256) {
    throw new Error('Bridge package: package manifest hash mismatch');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || manifest.backend !== 'bridge' || !Array.isArray(manifest.files)) {
    throw new Error('Bridge package: invalid package manifest');
  }
  if (manifest.development === true && !allowDevelopment) {
    throw new Error('Bridge package: development stages are not trusted packages');
  }
  if (manifest.development === true && manifest.licenseReview?.releaseReady !== false) {
    throw new Error('Bridge stage: development publication must remain blocked');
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
  for (const file of requiredBridgeAssets(runtime)) {
    if (!names.has(file)) throw new Error(`Bridge package: missing manifest asset ${file}`);
  }
  const actual = walk(directory).filter(file => file !== 'package-manifest.json');
  if (actual.length !== names.size || actual.some(file => !names.has(file))) {
    throw new Error('Bridge package: unexpected or missing packaged assets');
  }
  return manifest;
}

function copyBridgePackage(plan, resourcesPath) {
  if (plan.manifest.development === true || JSON.parse(plan.manifestBytes.toString('utf8')).development === true) {
    throw new Error('Bridge package: development plans are not trusted packages');
  }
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

function copyDevelopmentPackage(plan, directory) {
  const names = new Set(plan.manifest.files.map(file => file.path));
  for (const file of requiredBridgeAssets(plan.manifest.runtimeDirectory)) {
    if (!names.has(file)) throw new Error(`Bridge stage: missing development asset ${file}; run pnpm run native:compile`);
  }
  const manifestFile = path.join(directory, 'package-manifest.json');
  const previous = fs.existsSync(manifestFile) ? readJson(requireFile(manifestFile)) : { files: [] };
  if (!Array.isArray(previous.files)) throw new Error('Bridge stage: invalid existing manifest');
  const previousHashes = new Map(previous.files.map(file => [file.path, file.sha256]));
  fs.mkdirSync(directory, { recursive: true });
  for (const asset of plan.assets) {
    const target = safePath(directory, asset.path);
    if (previousHashes.get(asset.path) === asset.sha256 && fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(requireFile(asset.from), target);
  }
  for (const file of previous.files) {
    if (!names.has(file.path)) fs.rmSync(safePath(directory, file.path), { force: true });
  }
  // Commit the manifest last. A failed copy leaves a mismatching stage which
  // startup rejects, rather than accepting partially updated runtime bytes.
  fs.writeFileSync(manifestFile, plan.manifestBytes);
  // No second input hash pass. Startup/configuration still verifies all staged
  // bytes against this manifest, including when reusing an existing stage.
  for (const file of requiredBridgeAssets(plan.manifest.runtimeDirectory)) requireFile(safePath(directory, file));
  return directory;
}

/** Call in Electron main before creating any windows; child processes inherit these paths. */
function configurePackagedBridgeEnvironment(resourcesPath, metadata, environment = process.env) {
  return configureStageBridgeEnvironment(resourcesPath, metadata, environment, false);
}

function configureStageBridgeEnvironment(resourcesPath, metadata, environment, allowDevelopment) {
  if (environment.NAIR_OBS_BACKEND && environment.NAIR_OBS_BACKEND !== 'bridge') throw new Error('Bridge package: only the official bridge is supported');
  if (metadata.nairObsBackend !== 'bridge') throw new Error('Bridge package: official bridge metadata is required');
  if (metadata.nairObsBridge?.directory !== 'obs-bridge') throw new Error('Bridge package: invalid package metadata');
  const directory = path.join(resourcesPath, 'obs-bridge');
  const manifest = verifyStageBridge(directory, metadata.nairObsBridge.manifestSha256,
    allowDevelopment && metadata.development === true);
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

function acquireStageLease(resources) {
  const lock = path.join(resources, '.obs-bridge-lease');
  try {
    return fs.openSync(lock, 'wx');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (process.platform !== 'win32') {
    throw new Error(`Bridge stage: lease already exists; inspect the owner before removing ${lock}`);
  }
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'recover-stage-lease.ps1'),
    '-Resources', resources, '-Electron', require('electron'),
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (result.error) throw new Error(`Bridge stage: cannot inspect the existing lease: ${result.error.message}`, { cause: result.error });
  if (result.status !== 0) {
    throw new Error(`Bridge stage: cannot recover the existing lease: ${(result.stderr || result.stdout).trim()}`);
  }
  try {
    const descriptor = fs.openSync(lock, 'wx');
    console.warn('Bridge stage: recovered an abandoned lease; startup can continue.');
    return descriptor;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Bridge stage: another process acquired the stage; close it before retrying.', { cause: error });
  }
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
  const descriptor = acquireStageLease(resources);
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
        configureStageBridgeEnvironment(resources, {
          development: true,
          nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: receipt.manifestSha256 },
        }, environment, true);
        return action({ directory, environment, manifestSha256: receipt.manifestSha256 });
      }
    }
    const plan = prepareDevelopmentPackage(options);
    // Compile-time reuse compares the CURRENT development assets, not just their path.
    // Keep startup's receipt-only reuse separate: it intentionally needs no build.
    if (options.reuseMatchingBuild && fs.existsSync(directory) && fs.existsSync(receiptPath)) {
      const receipt = readJson(requireFile(receiptPath));
      if (receipt.version === 1 && receipt.build === options.build && receipt.manifestSha256 === plan.manifestSha256) {
        const environment = {};
        configureStageBridgeEnvironment(resources, {
          development: true,
          nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
        }, environment, true);
        return action({ directory, environment, manifestSha256: plan.manifestSha256 });
      }
    }
    copyDevelopmentPackage(plan, directory);
    fs.writeFileSync(receiptPath, JSON.stringify({ version: 1, build: options.build, manifestSha256: plan.manifestSha256 }));
    const environment = {};
    configureStageBridgeEnvironment(resources, {
      development: true,
      nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
    }, environment, true);
    return action({ directory, environment, manifestSha256: plan.manifestSha256 });
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

function assertPublicationReady(plan = prepareBridgePackage()) {
  if (plan.manifest.development === true || plan.manifest.supplier !== 'official' || plan.manifest.licenseReview?.releaseReady !== true) {
    throw new Error('Official OBS bridge publication is blocked: licenseReview.releaseReady must be true; use package:local for local validation');
  }
}

module.exports = { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, verifyDevelopmentBridge, configurePackagedBridgeEnvironment, withDevelopmentStage, assertPublicationReady };
