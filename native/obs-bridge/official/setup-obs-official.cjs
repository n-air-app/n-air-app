'use strict';
const fs = require('node:fs');
const path = require('node:path');
const common = require('../scripts/obs-bridge-setup-common.cjs');
const { describeNodePolicy } = require('../scripts/node-runtime-policy.cjs');
const assets = require('../plugins/rtvc/acquire.cjs');
const config = require('./obs-official-config.cjs');
const official = require('./obs-bridge-official');
const plugins = require('../plugins/obs-bridge-plugins');

function presetDocument(file, name) {
  common.assertNoLinks(file);
  const document = fs.existsSync(file) ? common.json(file) : { version: 3, configurePresets: [] };
  if (!Number.isInteger(document.version) || document.version < 3 || document.version > 10) throw new Error('Incompatible CMakeUserPresets schema');
  for (const collection of ['configurePresets', 'buildPresets', 'testPresets']) {
    if (!Object.hasOwn(document, collection)) continue;
    if (!Array.isArray(document[collection])) throw new Error(`Incompatible ${collection}`);
    const entries = document[collection].filter(entry => entry.name === name);
    if (entries.length > 1) throw new Error(`Duplicate preset: ${name}`);
    for (const entry of entries) {
      const bridge = entry.vendor?.['n-air-app/obs-bridge-setup/1'];
      const supplier = entry.vendor?.['n-air-app/obs-official-setup/1'];
      const node = bridge?.owner === 'setup-obs-bridge.cjs' && bridge.generation === 'node-v1'
        && bridge.generator === 'setup-obs-bridge.cjs' && supplier?.owner === 'setup-obs-official.cjs'
        && supplier.generation === 'node-v1' && supplier.generator === 'setup-obs-official.cjs';
      // Known historical owners may be taken over ONLY by setup, after new
      // independent Node trees have succeeded. Execution never accepts them.
      const legacy = bridge?.owner === 'setup-obs-bridge.ps1' && supplier?.owner === 'setup-obs-official.ps1';
      if (!node && !legacy) throw new Error('Refusing user-owned/non-official preset');
    }
  }
  return document;
}
function assertIndependentLegacyTrees(document, presetName, root, inputsDirectory, binaryDirectory) {
  const legacy = ['configurePresets', 'buildPresets', 'testPresets'].some(collection => document[collection]?.some(entry =>
    entry.name === presetName && entry.vendor?.['n-air-app/obs-bridge-setup/1']?.owner === 'setup-obs-bridge.ps1'));
  if (!legacy) return;
  const previousPreset = document.configurePresets?.find(entry => entry.name === presetName);
  const previousInputs = previousPreset?.vendor?.['n-air-app/obs-bridge-setup/1']?.inputsDirectory;
  const previousBinary = previousPreset?.binaryDir;
  if (typeof previousInputs !== 'string' || !path.isAbsolute(previousInputs) ||
      typeof previousBinary !== 'string' || !previousBinary) throw new Error('Legacy preset paths are missing; refusing takeover');
  const native = path.join(root, 'native', 'obs-bridge');
  // eslint-disable-next-line no-template-curly-in-string
  const oldBinary = path.resolve(native, previousBinary.replaceAll('${sourceDir}', native));
  for (const fresh of [inputsDirectory, binaryDirectory]) {
    common.separate(fresh, previousInputs); common.separate(fresh, oldBinary);
  }
}
function atomicJson(file, document, expectedHash) {
  common.assertNoLinks(file);
  const stage = `${file}.obs-official-stage`;
  common.writeJson(stage, document);
  const owned = fs.lstatSync(stage);
  const ownedHash = common.digest(stage);
  const assertOwned = () => {
    common.assertNoLinks(stage);
    const current = fs.lstatSync(stage);
    if (current.dev !== owned.dev || current.ino !== owned.ino || common.digest(stage) !== ownedHash) throw new Error('Preset stage ownership changed; preserved');
  };
  // This stage is ours; foreign/preexisting stages are never truncated/deleted.
  try {
    const actual = fs.existsSync(file) ? common.digest(file) : '';
    if (actual !== expectedHash) throw new Error('Preset changed during setup; preserved');
    common.assertNoLinks(file); assertOwned(); fs.renameSync(stage, file);
  } catch (error) { assertOwned(); fs.unlinkSync(stage); throw error; }
}
function runtimeStage({ inputsDirectory, binaryDirectory }) {
  const runtime = path.join(binaryDirectory, 'official-runtime');
  const stage = `${runtime}.stage`;
  for (const item of [runtime, stage]) common.assertNoLinks(item);
  if (fs.existsSync(stage)) throw new Error('Incomplete runtime transaction preserved');
  if (fs.existsSync(runtime)) {
    // Verification requires current Node ownership/recipes. Old or altered
    // runtime bytes fail unchanged; setup never migrates or repairs them.
    official.verifyOfficialRuntime(inputsDirectory, runtime, { prepared: true });
    return runtime;
  }
  fs.mkdirSync(stage);
  official.prepareOfficialRuntime(inputsDirectory, stage, () => {
    plugins.deploy({ inputsDirectory, outputDir: path.join(stage, 'bin', '64bit') });
  });
  common.move(stage, runtime);
  return runtime;
}
function prepareCache({ root, inputsDirectory, pins, shared, preview, rtvc, offline }) {
  const cache = path.join(inputsDirectory, 'cache'); common.assertNoLinks(cache); fs.mkdirSync(cache, { recursive: true });
  const specs = [pins.runtime, pins.dependencies.prebuilt, pins.dependencies.qt6, shared.json,
    ...preview.files, ...rtvc.inputIdentity.downloads, ...plugins.downloadSpecs()];
  const version = shared.node.sdkVersion;
  const names = [...specs.map(spec => spec.file), `node-${version}-SHASUMS256.txt`, `node-${version}-node-v${version}-headers.tar.gz`, `node-${version}-win-x64-node.lib`];
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error('Duplicate official cache filename');
  const allowed = new Set(names.flatMap(name => [name, `${name}.download`, `${name}.headers.download`, `${name}.size.json`, `${name}.receipt.json`]));
  common.assertTree(cache);
  for (const name of fs.readdirSync(cache)) {
    if (!allowed.has(name) || !fs.lstatSync(path.join(cache, name)).isFile()) throw new Error(`Unknown cache entry: ${name}`);
    if (name.endsWith('.download')) throw new Error(`Incomplete cache entry preserved: ${name}`);
  }
  // Historical cache paths stay fixed, independent of the current OBS pin.
  // Immutable cache bytes only, no old extraction/receipt rewriting.
  const candidates = [path.join(root, '.local', 'obs-official-30.2.3-inputs', 'cache'), path.join(root, '.local', 'obs-upstream-30.2.3-inputs', 'cache')];
  for (const spec of specs) {
    const destination = path.join(cache, spec.file);
    if (fs.existsSync(destination)) continue;
    const sources = candidates.map(candidate => path.join(candidate, spec.file));
    if (spec.file === pins.runtime.file) sources.push(path.join(root, '.local', 'obs-official-investigation', spec.file));
    const source = sources.find(candidate => fs.existsSync(candidate));
    if (source) { common.assertDownload(source, spec.sha256, spec.bytes); fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL); }
  }
  // Node checksum receipts are accepted only after URL/size/hash validation.
  // Copy the immutable sums and SDK archives together with their exact sidecars.
  for (const candidate of candidates) {
    const sumsName = `node-${version}-SHASUMS256.txt`; const sums = path.join(candidate, sumsName);
    if (!fs.existsSync(sums) || fs.existsSync(path.join(cache, sumsName))) continue;
    const receipt = common.json(`${sums}.receipt.json`);
    if (receipt.url !== `${shared.node.distribution}/v${version}/SHASUMS256.txt` || receipt.bytes > 1048576 || receipt.bytes < 64) throw new Error('Old Node sums URL/size mismatch');
    common.assertDownload(sums, receipt.sha256, receipt.bytes);
    for (const name of [sumsName, `${sumsName}.receipt.json`]) {
      common.assertNoLinks(path.join(candidate, name)); fs.copyFileSync(path.join(candidate, name), path.join(cache, name), fs.constants.COPYFILE_EXCL);
    }
    for (const file of [`node-v${version}-headers.tar.gz`, 'win-x64/node.lib']) {
      const name = `node-${version}-${file.replace(/\//g, '-')}`;
      if (!fs.existsSync(path.join(candidate, name)) || fs.existsSync(path.join(cache, name))) continue;
      common.nodeDownload(version, file, candidate, shared.node.distribution, { offline: true });
      for (const item of [name, `${name}.size.json`]) {
        common.assertNoLinks(path.join(candidate, item)); fs.copyFileSync(path.join(candidate, item), path.join(cache, item), fs.constants.COPYFILE_EXCL);
      }
    }
    break;
  }
  for (const spec of specs) {
    console.log(`[native:setup] 取得・キャッシュ検証: ${spec.file}`);
    common.download(spec, cache, { offline });
    console.log(`[native:setup] 取得・キャッシュ検証完了: ${spec.file}`);
  }
  return cache;
}
function sourceTree({ root, inputsDirectory, pins, offline }) {
  const source = path.join(inputsDirectory, 'obs-source'); const receipt = `${source}.receipt.json`; const stage = `${source}.stage`;
  if (!fs.existsSync(source)) {
    if (fs.existsSync(receipt) || fs.existsSync(stage)) throw new Error('Partial official source preserved');
    const candidates = ['obs-official-30.2.3-inputs', 'obs-upstream-30.2.3-inputs'].map(name => path.join(root, '.local', name, 'obs-source'));
    const cached = candidates.find(directory => fs.existsSync(directory));
    if (cached) {
      common.assertSdkSource(cached, pins.source);
      // Copy .git and initialized submodules, not Git's local clone (which may
      // require network to initialize submodules even when --offline).
      fs.cpSync(cached, stage, { recursive: true, errorOnExist: true, force: false, dereference: false });
    } else {
      if (offline) throw new Error('Offline OBS source cache miss');
      common.git(root, ['-c', 'core.autocrlf=false', 'clone', '--config=core.symlinks=false', '--no-hardlinks', '--quiet', '--depth', '1', '--branch', pins.source.tag, pins.source.repository, stage]);
      common.git(stage, ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'submodule', 'update', '--init', '--recursive', '--depth', '1']);
      common.assertSdkSource(stage, pins.source);
      // Only fresh, validated checkouts may write initialized submodule metadata.
      common.git(stage, ['submodule', 'foreach', '--quiet', '--recursive', 'git config --local core.symlinks false']);
    }
    common.assertSdkSource(stage, pins.source); common.move(stage, source); common.writeJson(receipt, pins.source);
  }
  const record = common.json(receipt);
  if (record.commit !== pins.source.commit || record.repository !== pins.source.repository || record.tag !== pins.source.tag) throw new Error('SDK source acquisition receipt mismatch');
  common.assertSdkSource(source, pins.source);
  return source;
}
function spoutSource({ root, inputsDirectory, offline }) {
  const pins = official.validateSpoutInputs(common.json(path.join(root, 'native', 'obs-bridge', 'plugins', 'spout', 'inputs.json')));
  const source = path.join(inputsDirectory, 'spout-source'); const receipt = `${source}.receipt.json`; const stage = `${source}.stage`;
  if (!fs.existsSync(source)) {
    if (fs.existsSync(receipt) || fs.existsSync(stage)) throw new Error('Partial Spout source preserved');
    const cachedInputs = path.join(root, '.local', 'obs-official-30.2.3-inputs');
    const cached = path.join(cachedInputs, 'spout-source');
    if (fs.existsSync(cached)) {
      common.assertGitMetadata(cached);
      official.verifySpoutSource(cachedInputs);
      common.assertTree(cached);
      fs.cpSync(cached, stage, { recursive: true, errorOnExist: true, force: false, dereference: false });
    } else {
      if (offline) throw new Error('Offline Spout source cache miss');
      common.git(root, ['-c', 'core.autocrlf=false', 'clone', '--config=core.symlinks=false', '--no-checkout', pins.pluginSource.repository, stage]);
      common.git(stage, ['-c', 'core.autocrlf=false', 'checkout', '--detach', pins.pluginSource.revision]);
      common.git(stage, ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'submodule', 'update', '--init', '--recursive']);
      common.assertTree(stage);
      common.assertGitMetadata(stage);
      common.git(stage, ['submodule', 'foreach', '--quiet', '--recursive', 'git config --local core.symlinks false']);
    }
    common.assertGitMetadata(stage);
    common.move(stage, source);
    common.writeJson(receipt, { pluginSource: pins.pluginSource, sdkSource: pins.sdkSource, files: official.spoutSourceInventory(source) });
  }
  common.assertGitMetadata(source);
  official.verifySpoutSource(inputsDirectory);
}
function pluginSources({ root, inputsDirectory, offline }) {
  const names = plugins.sourceNames();
  if (names.every(name => fs.existsSync(path.join(inputsDirectory, name)))) {
    for (const name of names) common.assertGitMetadata(path.join(inputsDirectory, name));
    plugins.verifySources(inputsDirectory); return;
  }
  const cached = path.join(root, '.local', 'obs-official-30.2.3-inputs');
  if (names.every(name => fs.existsSync(path.join(cached, name)))) {
    for (const name of names) common.assertGitMetadata(path.join(cached, name));
    plugins.verifySources(cached);
    for (const name of names) {
      const destination = path.join(inputsDirectory, name); const stage = `${destination}.stage`; const receipt = `${destination}.receipt.json`;
      if (fs.existsSync(destination)) continue;
      if (fs.existsSync(stage) || fs.existsSync(receipt)) throw new Error('Partial plugin acquisition preserved');
      common.assertTree(path.join(cached, name));
      fs.cpSync(path.join(cached, name), stage, { recursive: true, errorOnExist: true, force: false, dereference: false });
      common.move(stage, destination);
      common.assertNoLinks(path.join(cached, `${name}.receipt.json`));
      fs.copyFileSync(path.join(cached, `${name}.receipt.json`), receipt, fs.constants.COPYFILE_EXCL);
    }
    plugins.verifySources(inputsDirectory);
  } else {
    if (offline) throw new Error('Offline plugin source cache miss');
    plugins.acquire(inputsDirectory);
  }
  for (const name of names) common.assertGitMetadata(path.join(inputsDirectory, name));
}
function emitPresets({ document, presetName, inputsDirectory, binaryDirectory, inputsFile, tools, pins, identity, environment }) {
  const vendor = { 'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.cjs', generation: 'node-v1', generator: 'setup-obs-bridge.cjs', inputsDirectory },
    'n-air-app/obs-official-setup/1': { owner: 'setup-obs-official.cjs', generation: 'node-v1', generator: 'setup-obs-official.cjs', generatorRecipe: identity.generatorRecipe } };
  const preset = { name: presetName, inherits: 'obs-bridge-official-base', displayName: `OBS bridge - official prebuilt ${pins.source.tag} (experimental, Node setup)`, generator: 'Ninja', binaryDir: binaryDirectory, vendor, environment,
    cacheVariables: { OBS_BRIDGE_INPUTS_FILE: inputsFile, CMAKE_BUILD_TYPE: 'RelWithDebInfo', CMAKE_C_COMPILER: tools.compiler, CMAKE_CXX_COMPILER: tools.compiler, CMAKE_MAKE_PROGRAM: tools.ninja, CMAKE_SYSTEM_VERSION: pins.toolchain.windowsSdkVersion } };
  for (const collection of ['configurePresets', 'buildPresets', 'testPresets']) {
    const entry = collection === 'configurePresets' ? preset : { name: presetName, configurePreset: presetName, vendor, configuration: 'RelWithDebInfo' };
    if (collection === 'testPresets') { entry.execution = { jobs: 1, noTestsAction: 'error' }; entry.output = { outputOnFailure: true }; }
    document[collection] = [...(document[collection] || []).filter(entry => entry.name !== presetName), entry];
  }
}
function reusePreparedInputs({ inputsDirectory, binaryDirectory, marker, manifest, sharedPath, shared, pins, components, document, presetName, presetFile, presetHash }) {
  if (!fs.existsSync(marker)) return false;
  const identity = common.json(marker);
  if (identity.owner !== 'setup-obs-official.cjs' || identity.schemaVersion !== 2
    || identity.manifestSha256 !== common.manifestHash(manifest)
    || identity.commonManifestSha256 !== common.manifestHash(sharedPath)) throw new Error('Official input owner/fixed manifest mismatch; preserved');
  if (!fs.existsSync(binaryDirectory)) return false;
  const owner = common.json(path.join(binaryDirectory, 'obs-official-node-build-owner.json'));
  // Compare the two saved authorities, not today's script recipe.
  if (JSON.stringify(owner) !== JSON.stringify(identity)) throw new Error('Build owner does not match saved input owner; preserved');
  const buildManifest = path.join(binaryDirectory, 'obs-official-build-owner.txt');
  common.assertNoLinks(buildManifest);
  if (fs.readFileSync(buildManifest, 'utf8').trim() !== identity.manifestSha256) throw new Error('Build manifest mismatch');
  const pluginSourceNames = plugins.sourceNames();
  const directories = [...components, 'rtvc-assets', 'obs-source', 'spout-source', ...pluginSourceNames];
  const files = [...components.map(name => `${name}.receipt.json`),
    ...['obs-source', 'spout-source', ...pluginSourceNames].map(name => `${name}.receipt.json`),
    'plugin-pthread.origin.json', 'toolchain.json', 'inputs.cmake', 'sdk/include/obs.h', 'sdk/lib/obs.lib',
    `node-sdk/node-v${shared.node.sdkVersion}/include/node/node_api.h`, 'node-sdk/node.lib', 'json/nlohmann/json.hpp',
    'plugin-pthread/w32-pthreads.lib', ...['avcodec', 'avformat', 'avutil'].map(name => `prebuilt/lib/${name}.lib`)];
  for (const relative of [...directories, ...files]) {
    const file = path.join(inputsDirectory, relative); common.assertNoLinks(file);
    if (!fs.existsSync(file)) return false;
    if (directories.includes(relative) ? !fs.lstatSync(file).isDirectory() : !fs.lstatSync(file).isFile()) throw new Error(`Invalid prepared input: ${file}`);
  }
  for (const download of plugins.downloadSpecs()) {
    const file = path.join(inputsDirectory, 'cache', download.file);
    common.assertNoLinks(file);
    if (!fs.existsSync(file)) return false;
    common.assertDownload(file, download.sha256, download.bytes);
  }
  const source = common.json(path.join(inputsDirectory, 'obs-source.receipt.json'));
  if (source.commit !== pins.source.commit || source.repository !== pins.source.repository || source.tag !== pins.source.tag
    || pins.source.tag !== config.version || pins.releaseReady !== false) throw new Error('Saved official source/fixed pin mismatch');
  const buildspec = common.json(path.join(inputsDirectory, 'obs-source', 'buildspec.json'));
  for (const name of ['prebuilt', 'qt6']) {
    if (buildspec.dependencies[name].version !== pins.dependencies[name].version
      || buildspec.dependencies[name].hashes['windows-x64'] !== pins.dependencies[name].sha256) throw new Error('Saved SDK dependency pin mismatch');
  }
  const runtime = path.join(binaryDirectory, 'official-runtime');
  if (!fs.existsSync(runtime)) return false;
  require('./prepare-obs-development-runtime.cjs').verifyBasicRuntime(runtime);
  plugins.derive(inputsDirectory, binaryDirectory);
  const inputsFile = path.join(inputsDirectory, 'inputs.cmake');
  const toolchainFile = path.join(inputsDirectory, 'toolchain.json');
  const tools = common.json(toolchainFile);
  const samePath = (left, right) => typeof left === 'string' && path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
  if (tools.schemaVersion !== 1 || tools.generation !== 'node-v1' || tools.presetName !== presetName || !samePath(tools.inputsFile, inputsFile)
    || tools.environment?.VCToolsVersion !== pins.toolchain.msvcVersion
    || tools.environment?.WindowsSDKVersion?.replace(/[\\/]+$/, '') !== pins.toolchain.windowsSdkVersion
    || typeof tools.environment?.PATH !== 'string' || typeof tools.nodeExecutable !== 'string'
    || !path.isAbsolute(tools.nodeExecutable)) throw new Error('Saved official toolchain mismatch');
  // No vswhere/devcmd probing or tool hashes: use the prepared toolchain.
  for (const key of ['devcmd', 'cmake', 'ninja', 'compiler']) {
    if (typeof tools[key] !== 'string' || !path.isAbsolute(tools[key])) throw new Error(`Invalid saved tool path: ${key}`);
    common.requireFile(tools[key]);
  }
  for (const name of ['dumpbin.exe', 'lib.exe']) common.requireFile(path.join(path.dirname(tools.compiler), name));
  const entries = ['configurePresets', 'buildPresets', 'testPresets'].map(collection => document[collection]?.find(entry => entry.name === presetName));
  for (const [index, entry] of entries.entries()) {
    if (!entry) continue;
    const bridge = entry.vendor?.['n-air-app/obs-bridge-setup/1'];
    const supplier = entry.vendor?.['n-air-app/obs-official-setup/1'];
    if (bridge?.owner !== 'setup-obs-bridge.cjs' || supplier?.owner !== 'setup-obs-official.cjs'
      || !samePath(bridge.inputsDirectory, inputsDirectory)
      || (index === 0 ? !samePath(entry.binaryDir, binaryDirectory) || !samePath(entry.cacheVariables?.OBS_BRIDGE_INPUTS_FILE, inputsFile)
        : entry.configurePreset !== presetName)) throw new Error('Saved owned preset paths mismatch; preserved');
    if (index === 0 && (entry.inherits !== 'obs-bridge-official-base' || entry.generator !== 'Ninja'
      || !samePath(entry.cacheVariables?.CMAKE_C_COMPILER, tools.compiler)
      || !samePath(entry.cacheVariables?.CMAKE_CXX_COMPILER, tools.compiler)
      || !samePath(entry.cacheVariables?.CMAKE_MAKE_PROGRAM, tools.ninja)
      || entry.cacheVariables?.CMAKE_SYSTEM_VERSION !== pins.toolchain.windowsSdkVersion)) throw new Error('Saved preset toolchain mismatch; preserved');
  }
  const nodeChanged = !samePath(tools.nodeExecutable, process.execPath) || tools.nodeVersion !== process.versions.node;
  let environment = tools.environment;
  if (nodeChanged) {
    common.requireFile(process.execPath);
    environment = { ...environment, PATH: `${path.dirname(process.execPath)};${environment.PATH.split(';').filter(item =>
      !samePath(item, path.dirname(tools.nodeExecutable))).join(';')}` };
    const text = fs.readFileSync(inputsFile, 'utf8');
    const pattern = /^set\(NODE_EXECUTABLE "[^"\r\n]*" CACHE STRING "Pinned official input" FORCE\)$/gm;
    if ([...text.matchAll(pattern)].length !== 1) throw new Error('Saved Node input configuration mismatch; preserved');
    fs.writeFileSync(inputsFile, text.replace(pattern, () => `set(NODE_EXECUTABLE "${common.cmakePath(process.execPath)}" CACHE STRING "Pinned official input" FORCE)`));
    common.writeJson(toolchainFile, { ...tools, nodeExecutable: process.execPath, nodeVersion: process.versions.node, environment }, false);
  }
  if (entries.some(entry => !entry)) {
    emitPresets({ document, presetName, inputsDirectory, binaryDirectory, inputsFile, tools, pins, identity, environment });
    atomicJson(presetFile, document, presetHash);
  } else if (nodeChanged) {
    entries[0].environment = environment;
    atomicJson(presetFile, document, presetHash);
  }
  console.log('[native:setup] 準備済み入力・toolchain・所有presetを再利用しました（入力の再取得なし、プラグインソースは検証済み）');
  return true;
}
function prepareOfficial(options = {}) {
  const root = options.root || common.root;
  const presetName = options.presetName || 'obs-bridge-official';
  const offline = !!options.offline;
  console.log('[native:setup] 入力・既存生成物を確認しています...');
  const inputsDirectory = path.resolve(options.inputsDirectory || path.join(root, config.defaultInputsDirectory));
  // Same leaf for selection/compile contracts, different parent preserves ALL
  // old build products and immutable provenance evidence.
  const binaryDirectory = path.resolve(options.binaryDirectory || path.join(root, config.defaultBuildDirectory));
  const manifest = path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json');
  const sharedPath = path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-inputs.json');
  const pins = common.json(manifest); const shared = common.json(sharedPath);
  if (process.platform !== 'win32' || process.arch !== 'x64' || !shared.node.supportedMajors.includes(Number(process.versions.node.split('.')[0]))
    || !common.versionAtLeast(process.versions.node, shared.node.minimumVersion)) throw new Error(`Official setup requires Windows x64 ${describeNodePolicy(shared.node)}`);
  const inputsName = path.basename(inputsDirectory);
  const inputsSuffix = inputsName.slice(config.inputsBasename.length);
  if (presetName !== 'obs-bridge-official' || !inputsName.startsWith(config.inputsBasename)
    || (inputsSuffix !== '' && !/^-[A-Za-z0-9_.-]+$/.test(inputsSuffix))
    || path.basename(binaryDirectory) !== config.buildBasename) throw new Error('Node setup requires independent official inputs/build names');
  common.separate(inputsDirectory, binaryDirectory);
  for (const item of [inputsDirectory, binaryDirectory]) common.assertNoLinks(item);
  const presetFile = path.join(root, 'native', 'obs-bridge', 'CMakeUserPresets.json');
  const document = presetDocument(presetFile, presetName);
  assertIndependentLegacyTrees(document, presetName, root, inputsDirectory, binaryDirectory);
  if (fs.existsSync(`${presetFile}.obs-official-stage`)) throw new Error('Unowned preset staging file preserved');
  const presetHash = fs.existsSync(presetFile) ? common.digest(presetFile) : '';
  const marker = path.join(inputsDirectory, 'setup-owner.json');
  const components = ['official-original', 'prebuilt', 'qt6', 'sdk', 'node-sdk', 'json', 'preview-resources', 'plugin-pthread'];
  if (reusePreparedInputs({ inputsDirectory, binaryDirectory, marker, manifest, sharedPath, shared, pins, components, document, presetName, presetFile, presetHash })) {
    return { presetName, binaryDirectory, supplier: 'official', version: pins.source.tag };
  }
  const identity = { owner: 'setup-obs-official.cjs', schemaVersion: 2, manifestSha256: common.manifestHash(manifest),
    commonManifestSha256: common.manifestHash(sharedPath), generatorRecipe: common.recipe('setup') };
  const allowed = new Set(['setup-owner.json', 'cache', 'inputs.cmake', 'toolchain.json', 'plugin-pthread.origin.json', 'rtvc-assets',
    ...components.flatMap(name => [name, `${name}.receipt.json`]), ...['obs-source', 'spout-source', ...plugins.sourceNames()]
      .flatMap(name => [name, `${name}.receipt.json`])]);
  if (fs.existsSync(inputsDirectory)) {
    common.assertTree(inputsDirectory);
    for (const name of fs.readdirSync(inputsDirectory)) {
      if (!allowed.has(name)) throw new Error(`Unknown/incomplete official input preserved: ${name}`);
    }
    if (fs.existsSync(marker)) {
      if (JSON.stringify(common.json(marker)) !== JSON.stringify(identity)) throw new Error('Official Node identity changed; preserve tree and use fresh inputs');
    } else if (fs.readdirSync(inputsDirectory).some(name => name !== 'cache' || !fs.lstatSync(path.join(inputsDirectory, name)).isDirectory())) throw new Error('Unowned official inputs');
  }
  if (fs.existsSync(binaryDirectory)) {
    common.assertTree(binaryDirectory);
    const owner = common.json(path.join(binaryDirectory, 'obs-official-node-build-owner.json'));
    if (JSON.stringify(owner) !== JSON.stringify(identity)) throw new Error('Unowned/differently generated build preserved');
    const buildManifest = path.join(binaryDirectory, 'obs-official-build-owner.txt');
    common.assertNoLinks(buildManifest);
    if (fs.readFileSync(buildManifest, 'utf8').trim() !== identity.manifestSha256) throw new Error('Build manifest mismatch');
  }
  console.log('[native:setup] VS・MSVC・Windows SDK・CMakeを確認しています...');
  const tools = common.pinnedTools(pins.toolchain);
  for (const tool of [tools.dumpbin, tools.librarian]) common.requireFile(tool);
  common.assertNoLinks(inputsDirectory); fs.mkdirSync(inputsDirectory, { recursive: true });
  if (!fs.existsSync(marker)) common.writeJson(marker, identity);
  const preview = common.json(path.join(root, 'native', 'obs-bridge', 'official', 'obs-upstream-preview-inputs.json'));
  const rtvc = common.json(path.join(root, 'native', 'obs-bridge', 'plugins', 'rtvc', 'inputs.json'));
  console.log('[native:setup] 必要ファイルを取得・検証しています...');
  const cache = prepareCache({ root, inputsDirectory, pins, shared, preview, rtvc, offline });
  console.log('[native:setup] RTVC資産を準備しています...');
  assets.acquire({ root, inputsDirectory, offline });
  console.log('[native:setup] 公式OBSを展開・検証しています...');
  const original = common.component(inputsDirectory, 'official-original', stage => common.extract(path.join(cache, pins.runtime.file), stage, pins.runtime));
  console.log('[native:setup] OBS依存ライブラリを展開・検証しています...');
  const deps = common.component(inputsDirectory, 'prebuilt', stage => common.extract(path.join(cache, pins.dependencies.prebuilt.file), stage, pins.dependencies.prebuilt));
  console.log('[native:setup] Qtを展開・検証しています...');
  const qt = common.component(inputsDirectory, 'qt6', stage => common.extract(path.join(cache, pins.dependencies.qt6.file), stage, pins.dependencies.qt6));
  console.log('[native:setup] OBSソースを取得・検証しています...');
  const source = sourceTree({ root, inputsDirectory, pins, offline });
  const buildspec = common.json(path.join(source, 'buildspec.json'));
  for (const name of ['prebuilt', 'qt6']) {
    if (buildspec.dependencies[name].version !== pins.dependencies[name].version || buildspec.dependencies[name].hashes['windows-x64'] !== pins.dependencies[name].sha256) throw new Error('Source buildspec dependency mismatch');
  }
  for (const name of ['avcodec', 'avformat', 'avutil']) common.requireFile(path.join(deps, 'lib', `${name}.lib`));
  console.log('[native:setup] Spoutソースを取得・検証しています...');
  spoutSource({ root, inputsDirectory, offline });
  console.log('[native:setup] NDI・モーションフィルターのソースを取得・検証しています...');
  pluginSources({ root, inputsDirectory, offline });
  console.log('[native:setup] pthreadインポートライブラリを準備しています...');
  common.component(inputsDirectory, 'plugin-pthread', stage => common.importLibrary(path.join(original, 'bin', '64bit', 'w32-pthreads.dll'), path.join(stage, 'w32-pthreads.lib'), tools));
  plugins.writePthreadReceipt(inputsDirectory);
  const version = shared.node.sdkVersion;
  console.log(`[native:setup] Node ${version} SDKを取得・検証しています...`);
  const headers = common.nodeDownload(version, `node-v${version}-headers.tar.gz`, cache, shared.node.distribution, { offline });
  const library = common.nodeDownload(version, 'win-x64/node.lib', cache, shared.node.distribution, { offline });
  const nodeSdk = common.component(inputsDirectory, 'node-sdk', stage => { common.extract(headers, stage); fs.copyFileSync(library, path.join(stage, 'node.lib'), fs.constants.COPYFILE_EXCL); });
  console.log('[native:setup] JSONヘッダー・プレビュー資産・OBS SDKを準備しています...');
  const jsonDirectory = common.component(inputsDirectory, 'json', stage => {
    fs.mkdirSync(path.join(stage, 'nlohmann')); fs.copyFileSync(path.join(cache, shared.json.file), path.join(stage, 'nlohmann', 'json.hpp'), fs.constants.COPYFILE_EXCL);
  });
  common.component(inputsDirectory, 'preview-resources', stage => {
    for (const spec of preview.files) { const target = path.join(stage, common.relative(spec.destination)); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(cache, spec.file), target, fs.constants.COPYFILE_EXCL); }
  });
  const sdk = common.component(inputsDirectory, 'sdk', stage => {
    const include = path.join(stage, 'include'); const lib = path.join(stage, 'lib'); fs.mkdirSync(include); fs.mkdirSync(lib);
    const headers = common.inventory(path.join(source, 'libobs')).filter(entry => /\.h$/.test(entry.path) && (!entry.path.includes('/') || /^(callback|graphics|media-io|util)\//.test(entry.path)));
    for (const entry of headers) {
      const target = path.join(include, entry.path); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(source, 'libobs', entry.path), target, fs.constants.COPYFILE_EXCL);
    }
    for (const name of ['pthread.h', 'sched.h', 'semaphore.h']) fs.copyFileSync(path.join(source, 'deps', 'w32-pthreads', name), path.join(include, name), fs.constants.COPYFILE_EXCL);
    // Some libobs versions include obsconfig.h in their root headers. Only
    // the freshly owned staging copy is replaced with the fixed SDK contract.
    const config = path.join(include, 'obsconfig.h');
    if (fs.existsSync(config)) fs.unlinkSync(config);
    fs.writeFileSync(path.join(include, 'obsconfig.h'), official.configHeader, { flag: 'wx' });
    common.importLibrary(path.join(original, 'bin', '64bit', 'obs.dll'), path.join(lib, 'obs.lib'), tools);
  });
  if (!fs.existsSync(binaryDirectory)) {
    fs.mkdirSync(binaryDirectory, { recursive: true }); common.writeJson(path.join(binaryDirectory, 'obs-official-node-build-owner.json'), identity);
    fs.writeFileSync(path.join(binaryDirectory, 'obs-official-build-owner.txt'), identity.manifestSha256 + '\n', { flag: 'wx' });
  }
  console.log('[native:setup] プラグインのビルド用ソースを準備しています...');
  plugins.derive(inputsDirectory, binaryDirectory);
  console.log('[native:setup] ランタイムを配置・検証しています...');
  const runtime = runtimeStage({ inputsDirectory, binaryDirectory });
  console.log('[native:setup] 入力設定・toolchain・CMake presetを保存しています...');
  const values = { NODE_INCLUDE_DIR: path.join(nodeSdk, `node-v${version}`, 'include', 'node'), NODE_LIBRARY: path.join(nodeSdk, 'node.lib'), NODE_EXECUTABLE: process.execPath,
    JSON_INCLUDE_DIR: jsonDirectory, OBS_SDK_ROOT: sdk, OBS_UPSTREAM_DEPS_DIR: deps, OBS_OFFICIAL_QT_DIR: qt,
    OBS_OFFICIAL_INPUTS_DIR: inputsDirectory, OBS_RUNTIME_DIR: path.join(runtime, 'bin', '64bit') };
  const inputsFile = path.join(inputsDirectory, 'inputs.cmake');
  const text = '# Generated official imported runtime; no OBS source build.\nset(OBS_USE_OFFICIAL_RUNTIME ON CACHE BOOL "Official runtime" FORCE)\nset(OBS_BUILD_UPSTREAM OFF CACHE BOOL "No source build" FORCE)\nset(OBS_ENABLE_MUX_SDK OFF CACHE BOOL "No fork patches" FORCE)\n'
    + Object.entries(values).map(([key, value]) => `set(${key} "${common.cmakePath(value)}" CACHE STRING "Pinned official input" FORCE)\n`).join('');
  common.assertNoLinks(inputsFile); fs.writeFileSync(inputsFile, text);
  const environment = { ...tools.environment, PATH: `${path.dirname(process.execPath)};${tools.environment.PATH}`, CMAKE_GENERATOR: 'Ninja', CMAKE_GENERATOR_TOOLSET: null, CMAKE_GENERATOR_PLATFORM: null };
  emitPresets({ document, presetName, inputsDirectory, binaryDirectory, inputsFile, tools, pins, identity, environment });
  common.writeJson(path.join(inputsDirectory, 'toolchain.json'), { schemaVersion: 1, visualStudio: tools.visualStudio, devcmd: tools.devcmd, cmake: tools.cmake, ninja: tools.ninja, compiler: tools.compiler,
    nodeExecutable: process.execPath, nodeVersion: process.versions.node, environment, inputsFile, presetName,
    generation: 'node-v1', generatorRecipe: identity.generatorRecipe }, false);
  atomicJson(presetFile, document, presetHash);
  console.log('Official inputs/runtime prepared and verified; no OBS compilation or runtime acceptance performed.');
  return { presetName, binaryDirectory, supplier: 'official', version: pins.source.tag };
}
function invokeSetup(options = {}) {
  common.assertOptions(options, ['root', 'supplier', 'inputsDirectory', 'binaryDirectory', 'presetName', 'offline']);
  if (options.supplier && options.supplier !== 'official') throw new Error('Unsupported official setup supplier');
  return prepareOfficial(options);
}
module.exports = { invokeSetup, presetDocument, assertIndependentLegacyTrees, atomicJson, runtimeStage, prepareCache, sourceTree, spoutSource, pluginSources };
if (require.main === module) {
  require('./setup-obs-bridge.cjs').main(process.argv.slice(2));
}
