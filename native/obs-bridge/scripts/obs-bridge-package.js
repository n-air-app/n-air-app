const fs = require('node:fs');
const path = require('node:path');
const { verifyOfficialRuntime, matchesManifestHash, assertPlain } = require('../official/obs-bridge-official');
const config = require('../official/obs-official-config.cjs');
const bridgeRuntime = require('../runtime/bridge-runtime.cjs');
const { hash, requireFile, walk, safePath, requiredBridgeAssets, verifyPackagedBridge,
  configurePackagedBridgeEnvironment, verifyDevelopmentBridge } = bridgeRuntime;

const root = path.resolve(__dirname, '../../..');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const developmentResources = (projectRoot = root) => path.join(projectRoot, '.local', 'obs-bridge-stage', 'resources');
const stageReceiptPath = resources => path.join(resources, '.obs-bridge-stage.json');

function readStageReceipt(resources) {
  const file = stageReceiptPath(resources);
  if (!fs.existsSync(file)) return undefined;
  const receipt = readJson(requireFile(file));
  const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (receipt?.version !== 1 || !isDigest(receipt.manifestSha256) || (receipt.archiveSha256 === undefined
    ? typeof receipt.build !== 'string'
    : receipt.build !== undefined || !isDigest(receipt.archiveSha256))) {
    throw new Error('Bridge stage: invalid stage receipt; run pnpm compile or pnpm run native:compile');
  }
  return receipt;
}

function configureDevelopmentBridgeEnvironment(resourcesPath, metadata, environment) {
  bridgeRuntime.validateBridgeEnvironmentMetadata(metadata, environment);
  const manifest = verifyDevelopmentBridge(path.join(resourcesPath, 'obs-bridge'), metadata.nairObsBridge.manifestSha256);
  return bridgeRuntime.configureVerifiedBridgeEnvironment(
    resourcesPath, metadata.nairObsBridge.manifestSha256, manifest, environment,
  );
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
  if (runtime === path.join(build, 'development-runtime', 'bin', '64bit')) {
    throw new Error('Bridge package: selected build is for development; build with OBS_BRIDGE_DEVELOPMENT=OFF or set NAIR_OBS_BRIDGE_BUILD to an existing strict build directory');
  }
  if (!fs.existsSync(path.join(runtime, 'official-runtime-provenance.json'))) {
    throw new Error('Bridge package: only official runtime provenance is supported; run pnpm run native:setup');
  }
  return prepareOfficialPackage(build, runtime, options);
}

// Development uses existing deployed products, not packaging provenance checks.
// The official marker is preserved for the renderer's fixed OBS validator; it
// is descriptive metadata here, never evidence of trusted packaging inputs.
function prepareDevelopmentPackage(options = {}) {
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
    if (file === 'development-runtime-deployed.stamp') continue;
    if (file === path.join('bin', '64bit', 'obs_backend.exe')) continue;
    if (name !== 'official-runtime-provenance.json'
      && /(?:provenance|receipt|origin).*\.json$/.test(name)) continue;
    if (deployRuntimeAsset(file)) add(path.join(runtimeRoot, file), path.join('runtime', file));
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  for (const file of ['LICENSES/libebur128-MIT.txt', 'libebur128/queue/sys/queue.h']) {
    add(path.join(root, 'native', 'obs-bridge', 'vendor', 'thirdparty', file),
      path.join('licenses', 'libebur128', path.basename(file)));
  }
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
function configuredInputs(build, runtime, cachedRuntime = runtime) {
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
  if (cacheValues && (!samePath(cacheValues('OBS_RUNTIME_DIR'), cachedRuntime)
    || ['OBS_OFFICIAL_INPUTS_DIR', 'OBS_SDK_ROOT'].some(key => !samePath(cacheValues(key), configuredPath(key))))) {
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
      || !matchesManifestHash(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'), owner.manifestSha256)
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
  const inputsDirectory = verifyPackageBuild(build, runtime, options);
  return officialPackagePlan(build, verifyOfficialRuntime(inputsDirectory, runtimeRoot));
}

function verifyPackageBuild(build, runtime, options, cachedRuntime = runtime) {
  const inputsFile = path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json');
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
  const inputsDirectory = source ? path.dirname(path.resolve(source)) : configuredInputs(build, runtime, cachedRuntime);
  verifyNodeBuildOwner(build, inputsDirectory);
  return inputsDirectory;
}

function withUploadPackage(action) {
  const build = selectedBuild({});
  const { requireCurrentNativeBuild } = require('./native-build-fingerprint.cjs');
  const nativeSha256 = requireCurrentNativeBuild(build);
  const uploadPlan = plan => {
    if (requireCurrentNativeBuild(build) !== nativeSha256) throw new Error('Native build changed during package preparation');
    return action({ ...plan, nativeSha256 });
  };
  const marker = path.join(build, 'bridge-runtime-path.txt');
  if (process.env.NAIR_OBS_BRIDGE_RUNTIME || !fs.existsSync(marker)) return uploadPlan(prepareBridgePackage({ build }));
  const configuredRuntime = fs.readFileSync(requireFile(marker), 'utf8').trim();
  const development = path.join(build, 'development-runtime');
  const developmentBin = path.join(development, 'bin', '64bit');
  if (!path.isAbsolute(configuredRuntime) || path.resolve(configuredRuntime) !== developmentBin) {
    return uploadPlan(prepareBridgePackage({ build }));
  }
  const official = path.join(build, 'official-runtime');
  const inputs = verifyPackageBuild(build, path.join(official, 'bin', '64bit'), {}, developmentBin);
  assertPlain(development, true);
  assertPlain(official, true);
  const temporary = fs.mkdtempSync(path.join(build, 'upload-runtime-'));
  try {
    verifyOfficialRuntime(inputs, official, { prepared: true, checkBuild: false });
    fs.cpSync(official, temporary, { recursive: true, dereference: false });
    const plugins = require('../plugins/obs-bridge-plugins');
    require('./obs-bridge-setup-common.cjs').run(process.execPath, [require.resolve('../official/obs-bridge-official'),
      'record-spout', inputs, temporary, path.join(build, 'official-spout', 'win-spout.dll')]);
    plugins.record(inputs, temporary);
    const verified = verifyOfficialRuntime(inputs, temporary);
    for (const file of [path.join('bin', '64bit', 'obs.dll'), path.join('obs-plugins', '64bit', 'win-spout.dll'),
      ...plugins.compiledPlugins().map(plugin => path.normalize(plugin.destination))]) {
      if (hash(fs.readFileSync(requireFile(path.join(development, file))))
        !== hash(fs.readFileSync(requireFile(path.join(temporary, file))))) {
        throw new Error(`Bridge package: development runtime differs from verified upload runtime: ${file}`);
      }
    }
    return uploadPlan(officialPackagePlan(build, verified));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function officialPackagePlan(build, verified) {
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
    add(path.join(root, 'native', 'obs-bridge', 'official', file), path.join('licenses', 'build-inputs', file));
  }
  for (const file of [
    'plugins/deploy-registry.json',
    'plugins/ndi/inputs.json',
    'plugins/motion/inputs.json',
    'plugins/motion/README.md',
    'plugins/ndi/README.md',
    'plugins/spout/README.md',
    'plugins/rtvc/inputs.json',
    'plugins/spout/inputs.json',
  ]) {
    const source = path.join(root, 'native', 'obs-bridge', file);
    add(source, path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  for (const file of ['LICENSES/libebur128-MIT.txt', 'libebur128/queue/sys/queue.h']) {
    add(path.join(root, 'native', 'obs-bridge', 'vendor', 'thirdparty', file),
      path.join('licenses', 'libebur128', path.basename(file)));
  }
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  const manifest = { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory: 'runtime/bin/64bit',
    sdk: { repository: verified.pins.source.repository, tag: verified.pins.source.tag,
      sdkSourceCommit: verified.pins.source.commit, provenance: verified.provenance },
    licenseReview: { releaseReady: true, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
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
  const existing = fs.existsSync(directory) ? new Set(walk(directory)) : new Set();
  fs.mkdirSync(directory, { recursive: true });
  for (const asset of plan.assets) {
    const target = safePath(directory, asset.path);
    if (existing.has(asset.path) && hash(fs.readFileSync(target)) === asset.sha256) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(requireFile(asset.from), target);
  }
  for (const file of existing) {
    if (file !== 'package-manifest.json' && !names.has(file)) fs.unlinkSync(safePath(directory, file));
  }
  fs.writeFileSync(manifestFile, plan.manifestBytes);
}

function withDevelopmentStage(options, action) {
  const resources = path.resolve(options.resources || developmentResources());
  for (let ancestor = resources; ; ancestor = path.dirname(ancestor)) {
    if (fs.existsSync(ancestor) && !fs.lstatSync(ancestor).isDirectory()) {
      throw new Error('Bridge stage: invalid directory or forbidden symlink');
    }
    if (path.dirname(ancestor) === ancestor) break;
  }
  const directory = path.join(resources, 'obs-bridge');
  const useStage = (manifestSha256, manifest) => {
    const environment = {};
    if (options.verifyInElectron) {
      // These are inputs to verification, not a claim that the stage is verified.
      environment.NAIR_OBS_BRIDGE_ADDON = path.join(directory, 'obs_bridge.node');
      environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256 = manifestSha256;
    } else if (manifest) {
      bridgeRuntime.configureVerifiedBridgeEnvironment(resources, manifestSha256, manifest, environment);
    } else {
      configureDevelopmentBridgeEnvironment(resources, {
        nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256 },
      }, environment);
    }
    return action({ directory, environment, manifestSha256 });
  };
  const receiptPath = stageReceiptPath(resources);
  const receipt = options.reuseExisting && fs.existsSync(directory) ? readStageReceipt(resources) : undefined;
  if (receipt?.archiveSha256 && !options.build && !process.env.NAIR_OBS_BRIDGE_BUILD) {
    const pin = require('./obs-bridge-prebuilt.json');
    if (pin.sha256 !== receipt.archiveSha256) {
      throw new Error('Bridge stage: prebuilt does not match the current pin; run pnpm compile');
    }
    require('./native-build-fingerprint.cjs').assertCurrentPrebuilt(pin);
    return useStage(receipt.manifestSha256);
  }
  options = { ...options, build: selectedBuild(options) };
  fs.mkdirSync(resources, { recursive: true });
  if (receipt?.build === options.build) return useStage(receipt.manifestSha256);
  const plan = prepareDevelopmentPackage(options);
  if (options.reuseMatchingBuild && fs.existsSync(directory) && fs.existsSync(receiptPath)) {
    let manifest;
    try {
      const receipt = readJson(requireFile(receiptPath));
      if (receipt.version === 1 && receipt.build === options.build && receipt.manifestSha256 === plan.manifestSha256) {
        manifest = verifyDevelopmentBridge(directory, plan.manifestSha256);
      }
    } catch (error) {
      if (error.code && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      // Rebuild invalid or incomplete generated stage contents below.
    }
    if (manifest) return useStage(plan.manifestSha256, manifest);
  }
  // An interrupted update must not leave a receipt pointing to a partial stage.
  if (fs.existsSync(receiptPath)) fs.unlinkSync(requireFile(receiptPath));
  copyDevelopmentPackage(plan, directory);
  const manifest = verifyDevelopmentBridge(directory, plan.manifestSha256);
  fs.writeFileSync(receiptPath, JSON.stringify({ version: 1, build: options.build, manifestSha256: plan.manifestSha256 }));
  return useStage(plan.manifestSha256, manifest);
}

function assertPublicationReady(plan = prepareBridgePackage()) {
  if (plan.manifest.development === true || plan.manifest.supplier !== 'official' || plan.manifest.licenseReview?.releaseReady !== true) {
    throw new Error('Official OBS bridge publication is blocked: licenseReview.releaseReady must be true; use package:local for local validation');
  }
}

module.exports = { prepareBridgePackage, withUploadPackage, prepareDevelopmentPackage, copyBridgePackage, verifyPackagedBridge, verifyDevelopmentBridge, configurePackagedBridgeEnvironment, withDevelopmentStage, assertPublicationReady, developmentResources, stageReceiptPath, readStageReceipt };
