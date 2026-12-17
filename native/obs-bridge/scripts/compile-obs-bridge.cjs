'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nativeInputSha256, recordNativeBuild } = require('./native-build-fingerprint.cjs');
const selectionApi = require('./obs-bridge-selection.cjs');
const { supportsNodeVersion, describeNodePolicy } = require('./node-runtime-policy.cjs');

// Execution-only: no acquisition or generation-recipe verification.
const SETUP_VENDOR = 'n-air-app/obs-bridge-setup/1';
const OFFICIAL_VENDOR = 'n-air-app/obs-official-setup/1';
const DEFAULT_ROOT = path.resolve(__dirname, '../../..');

function createDependencies(overrides = {}) {
  return {
    fs, spawnSync, readSelection: selectionApi.readSelection, nativeInputSha256, recordNativeBuild,
    prepareDevelopmentRuntime: require('../official/prepare-obs-development-runtime.cjs').prepareDevelopmentRuntime,
    runtime: { version: process.versions.node, arch: process.arch, platform: process.platform },
    nodeExecutable: process.execPath, env: process.env,
    log: message => process.stdout.write(`${message}\n`),
    ...overrides,
  };
}

function assertNoReparsePoint(file, deps = createDependencies()) {
  let current = path.resolve(file);
  for (;;) {
    try {
      if (deps.fs.lstatSync(current).isSymbolicLink()) {
        throw new Error(`Refusing reparse point: ${current}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function requireFile(file, deps = createDependencies()) {
  if (typeof file !== 'string' || !file) throw new Error(`Required file missing: ${file}`);
  try {
    if (deps.fs.statSync(file).isFile()) return;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  throw new Error(`Required file missing: ${file}`);
}

function readJson(file, deps) {
  return JSON.parse(deps.fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function hashFile(file, deps) {
  return crypto.createHash('sha256').update(deps.fs.readFileSync(file)).digest('hex').toUpperCase();
}

function getPresetDocument(file, presetName, deps = createDependencies()) {
  assertNoReparsePoint(file, deps);
  requireFile(file, deps);
  const document = readJson(file, deps);
  if (!Number.isInteger(document.version) || document.version < 3 || document.version > 10) {
    throw new Error('Incompatible CMakeUserPresets schema (supported: 3 through 10)');
  }
  for (const collection of ['configurePresets', 'buildPresets', 'testPresets']) {
    if (!Object.hasOwn(document, collection)) continue;
    if (!Array.isArray(document[collection])) throw new Error(`Incompatible ${collection}; expected array`);
    const matches = document[collection].filter(preset => preset?.name === presetName);
    if (matches.length > 1) throw new Error(`Duplicate preset: ${presetName}`);
    if (matches.length === 1) {
      const bridge = matches[0].vendor?.[SETUP_VENDOR];
      const official = matches[0].vendor?.[OFFICIAL_VENDOR];
      if (bridge?.owner !== 'setup-obs-bridge.cjs' || bridge.generation !== 'node-v1'
        || bridge.generator !== 'setup-obs-bridge.cjs') {
        throw new Error(`Refusing user-owned or obsolete preset: ${presetName} (${collection})`);
      }
      if (official?.owner !== 'setup-obs-official.cjs' || official.generation !== 'node-v1'
        || official.generator !== 'setup-obs-official.cjs') {
        throw new Error('Selected preset is not owned by official Node setup. Run native:setup again.');
      }
    }
  }
  return document;
}

function requireExecutionPreset(root, presetName, collection, deps = createDependencies()) {
  const file = path.join(root, 'native', 'obs-bridge', 'CMakeUserPresets.json');
  const document = getPresetDocument(file, presetName, deps);
  const matches = document[collection]?.filter(preset => preset.name === presetName) || [];
  if (matches.length !== 1) {
    throw new Error(`${collection} preset ${presetName} is missing. Run pnpm run native:setup first.`);
  }
  const configure = document.configurePresets?.filter(preset => preset.name === presetName) || [];
  if (configure.length !== 1 || matches[0].configurePreset !== presetName) {
    throw new Error(`${collection} configurePreset must match the selected configure preset ${presetName}.`);
  }
}

function presetBinary(root, preset) {
  if (typeof preset.binaryDir !== 'string' || !preset.binaryDir) {
    throw new Error('Preset build directory is missing. Run pnpm run native:setup first.');
  }
  const native = path.join(root, 'native', 'obs-bridge');
  // CMake expands this literal; it is not a JavaScript template expression.
  // eslint-disable-next-line no-template-curly-in-string
  return path.resolve(native, preset.binaryDir.replaceAll('${sourceDir}', native));
}

function sameDirectory(left, right) {
  // Execution is Windows-only, where path comparisons are case-insensitive.
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function getCompileToolchain(root, presetName, deps = createDependencies()) {
  const selection = deps.readSelection(root);
  selectionApi.assertSelection(selection, path.join(root, '.local', 'obs-bridge-selection.json'));
  selectionApi.assertOfficialSelection(selection);
  if (presetName !== selection.presetName) {
    throw new Error('Preset must match the official setup selection. Run pnpm run native:setup first.');
  }
  const file = path.join(root, 'native', 'obs-bridge', 'CMakeUserPresets.json');
  const document = getPresetDocument(file, presetName, deps);
  const preset = document.configurePresets?.find(item => item.name === presetName);
  if (!preset) throw new Error(`Preset ${presetName} is missing. Run pnpm run native:setup first.`);
  const binary = presetBinary(root, preset);
  if (!sameDirectory(binary, selection.binaryDirectory)) {
    throw new Error('Preset build directory does not match the setup selection.');
  }
  assertNoReparsePoint(binary, deps);
  const inputs = preset.vendor[SETUP_VENDOR].inputsDirectory;
  if (typeof inputs !== 'string' || !inputs) {
    throw new Error('Setup inputs are missing. Run pnpm run native:setup first.');
  }
  const toolchainFile = path.join(inputs, 'toolchain.json');
  assertNoReparsePoint(toolchainFile, deps);
  requireFile(toolchainFile, deps);
  const toolchain = readJson(toolchainFile, deps);
  if (toolchain.schemaVersion !== 1 || toolchain.presetName !== presetName || toolchain.generation !== 'node-v1') {
    throw new Error('Setup toolchain does not match the selected preset. Run native:setup again.');
  }
  const owners = [path.join(inputs, 'setup-owner.json'), path.join(binary, 'obs-official-node-build-owner.json')].map(ownerFile => {
    assertNoReparsePoint(ownerFile, deps); requireFile(ownerFile, deps);
    return readJson(ownerFile, deps);
  });
  for (const owner of owners) {
    if (owner.owner !== 'setup-obs-official.cjs' || owner.schemaVersion !== 2) {
      throw new Error('Node setup ownership mismatch; run native:setup.');
    }
  }
  for (const [field, directory, name] of [
    ['manifestSha256', 'official', 'obs-official-inputs.json'],
    ['commonManifestSha256', 'scripts', 'obs-bridge-setup-inputs.json'],
  ]) {
    const manifest = path.join(root, 'native', 'obs-bridge', directory, name);
    assertNoReparsePoint(manifest, deps); requireFile(manifest, deps);
    const expected = crypto.createHash('sha256').update(Buffer.from(deps.fs.readFileSync(manifest, 'utf8').replace(/\r\n/g, '\n'))).digest('hex').toUpperCase();
    if (owners.some(owner => owner[field] !== expected)) throw new Error('Node setup manifest mismatch; preserve old trees and run native:setup with fresh inputs/build.');
  }
  if (JSON.stringify(owners[0]) !== JSON.stringify(owners[1])) {
    throw new Error('Node build ownership does not match the setup inputs.');
  }
  for (const name of ['inputsFile', 'cmake', 'ninja', 'compiler', 'nodeExecutable']) {
    requireFile(toolchain[name], deps);
  }
  // Owned inputs are not external tools: never follow their reparse points.
  assertNoReparsePoint(toolchain.inputsFile, deps);
  if (!sameDirectory(toolchain.inputsFile, path.join(inputs, 'inputs.cmake'))) {
    throw new Error('Setup toolchain inputsFile does not match the setup inputs directory. Run native:setup again.');
  }
  for (const [name, expected] of Object.entries({
    OBS_BRIDGE_INPUTS_FILE: toolchain.inputsFile,
    CMAKE_C_COMPILER: toolchain.compiler,
    CMAKE_CXX_COMPILER: toolchain.compiler,
    CMAKE_MAKE_PROGRAM: toolchain.ninja,
  })) {
    const entry = preset.cacheVariables?.[name];
    const value = typeof entry === 'object' && entry !== null ? entry.value : entry;
    if (typeof value !== 'string' || !value || !sameDirectory(value, expected)) {
      throw new Error(`Setup cache variable mismatch (${name}). Run native:setup again.`);
    }
  }
  for (const name of ['INCLUDE', 'LIB', 'LIBPATH', 'PATH']) {
    if (typeof toolchain.environment?.[name] !== 'string' || !toolchain.environment[name] ||
        toolchain.environment[name] !== preset.environment?.[name]) {
      throw new Error(`Setup environment mismatch (${name}). Run native:setup again.`);
    }
  }
  return toolchain;
}

function assertNode(runtime = createDependencies().runtime) {
  if (runtime.platform !== 'win32' || runtime.arch !== 'x64' ||
      !supportsNodeVersion(runtime.version)) {
    throw new Error(`Use Windows x64 ${describeNodePolicy()} for setup and builds`);
  }
}

function sortedUnique(files) {
  // No locale/ICU or directory enumeration ordering in persistent signatures.
  return [...new Set(files)].sort((left, right) => {
    const a = left.toUpperCase();
    const b = right.toUpperCase();
    return a < b ? -1 : a > b ? 1 : left < right ? -1 : left > right ? 1 : 0;
  });
}

function matchingFiles(directory, pattern, deps) {
  const files = [];
  function collect(current) {
    assertNoReparsePoint(current, deps);
    for (const entry of deps.fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      assertNoReparsePoint(file, deps);
      if (entry.isDirectory()) collect(file);
      else if (pattern.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) files.push(file);
    }
  }
  collect(directory);
  return files;
}

function getConfigureState(root, cmake, presetName, deps = createDependencies()) {
  const native = path.join(root, 'native', 'obs-bridge');
  const presetFile = path.join(native, 'CMakeUserPresets.json');
  const document = getPresetDocument(presetFile, presetName, deps);
  const preset = document.configurePresets?.find(item => item.name === presetName);
  if (!preset) throw new Error(`Preset ${presetName} is missing. Run pnpm run native:setup first.`);
  const binary = presetBinary(root, preset);
  const inputs = preset.vendor[SETUP_VENDOR].inputsDirectory;
  const toolchainFile = path.join(inputs, 'toolchain.json');
  assertNoReparsePoint(toolchainFile, deps);
  requireFile(toolchainFile, deps);
  const toolchain = readJson(toolchainFile, deps);
  const files = [
    presetFile, path.join(native, 'CMakePresets.json'), toolchainFile, toolchain.inputsFile,
    path.join(native, 'CMakeLists.txt'), path.join(root, 'native', 'windows-addon', 'CMakeLists.txt'),
    ...matchingFiles(path.join(native, 'official'), /\.cmake$/i, deps),
    ...matchingFiles(path.join(native, 'plugins'), /\.(cmake|cjs)$/i, deps)
      .filter(file => !/\.test\./i.test(path.basename(file))),
  ];
  const lines = [presetName, path.resolve(native), path.resolve(binary), 'OBS_BRIDGE_DEVELOPMENT=ON'];
  for (const file of sortedUnique(files)) {
    assertNoReparsePoint(file, deps);
    requireFile(file, deps);
    lines.push(`${file}=${hashFile(file, deps)}`);
  }
  // nvm junctions and other external tool links are allowed. Hash reached bytes,
  // not link text, so switching nvm versions also invalidates the configure memo.
  for (const file of sortedUnique([cmake, toolchain.ninja, toolchain.compiler, toolchain.nodeExecutable])) {
    requireFile(file, deps);
    lines.push(`${file}=${hashFile(file, deps)}`);
  }
  const signature = lines.join('\n');
  const marker = path.join(binary, '.nair-configure-state.json');
  const cache = path.join(binary, 'CMakeCache.txt');
  const ninja = path.join(binary, 'build.ninja');
  for (const file of [marker, cache, ninja]) assertNoReparsePoint(file, deps);
  let reuse = false;
  try {
    if ([marker, cache, ninja].every(file => deps.fs.statSync(file).isFile())) {
      const saved = readJson(marker, deps);
      reuse = saved.schema === 1 && saved.signature === signature &&
        typeof saved.cacheSha256 === 'string' && saved.cacheSha256.toUpperCase() === hashFile(cache, deps);
    }
  } catch (error) {
    // Missing/corrupt compatibility memo means configure, not a provenance repair.
    if (error.code && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
  return { reuse, marker, cache, signature };
}

function saveConfigureState(state, deps = createDependencies()) {
  assertNoReparsePoint(state.marker, deps);
  assertNoReparsePoint(state.cache, deps);
  requireFile(state.cache, deps);
  deps.fs.writeFileSync(state.marker, JSON.stringify({
    schema: 1, signature: state.signature, cacheSha256: hashFile(state.cache, deps),
  }, null, 2), 'utf8');
}

function invokeCommand(executable, args, cwd, stage, deps = createDependencies()) {
  // Never process.chdir(): callers and failed children retain their original cwd.
  const result = deps.spawnSync(executable, args, { cwd, env: deps.env, stdio: 'inherit', shell: false });
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : result.signal
      ? `signal ${result.signal}` : `exit code ${result.status}`;
    const error = new Error(`${stage} failed with ${detail}`, { cause: result.error });
    error.exitCode = Number.isInteger(result.status) && result.status > 0 ? result.status : 1;
    error.stage = stage;
    throw error;
  }
}

function buildBridge(root, cmake, presetName, deps = createDependencies()) {
  const native = path.join(root, 'native', 'obs-bridge');
  const nativeSha256 = deps.nativeInputSha256(root);
  deps.log(`[native:compile] CMake構成の変更を確認: ${presetName}`);
  requireExecutionPreset(root, presetName, 'buildPresets', deps);
  const state = getConfigureState(root, cmake, presetName, deps);
  if (!state.reuse) {
    deps.log('[native:compile] CMake構成を生成');
    invokeCommand(cmake, ['--preset', presetName, '-DOBS_BRIDGE_DEVELOPMENT=ON'], native, 'Native configure', deps);
  } else {
    deps.log('[native:compile] CMake構成は変更なし: 既存の構成を再利用');
  }
  deps.log('[native:compile] OBSバックエンド・ブリッジ・Windows addonをビルド');
  invokeCommand(cmake, ['--build', '--preset', presetName], native, 'Native build', deps);
  // A failed build must not author a successful configure memo.
  saveConfigureState(state, deps);
  const document = getPresetDocument(path.join(native, 'CMakeUserPresets.json'), presetName, deps);
  const binary = presetBinary(root, document.configurePresets.find(item => item.name === presetName));
  if (deps.nativeInputSha256(root) !== nativeSha256) throw new Error('Native inputs changed during the build; rerun native:compile');
  deps.recordNativeBuild(binary, nativeSha256);
  deps.log('[native:compile] ビルド成果物を開発用ランタイムに配置');
  invokeCommand(deps.nodeExecutable, [path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-package-cli.js'),
    'development-stage', binary], root, 'Native stage', deps);
}

function prepareExecution(root, presetName, deps = createDependencies()) {
  root = path.resolve(root);
  // Validation order: selection, executing Node, preset/toolchain.
  const selection = deps.readSelection(root);
  selectionApi.assertSelection(selection, path.join(root, '.local', 'obs-bridge-selection.json'));
  selectionApi.assertOfficialSelection(selection);
  presetName = presetName || selection.presetName;
  assertNode(deps.runtime);
  const toolchain = getCompileToolchain(root, presetName, deps);
  return { root, presetName, toolchain };
}

function invokeCompile(options = {}, deps = createDependencies()) {
  deps.log('[native:compile] setupの選択・Node.js・ツールチェーンを確認');
  const { root, presetName, toolchain } = prepareExecution(options.root || DEFAULT_ROOT, options.presetName, deps);
  deps.prepareDevelopmentRuntime({ binaryDirectory: deps.readSelection(root).binaryDirectory });
  buildBridge(root, toolchain.cmake, presetName, deps);
  deps.log('Native bridge and Windows addon built; development stage refreshed. Build N Air assets separately with pnpm run compile before starting.');
}

function parseArgs(args, allowTestRegex = false) {
  const options = {};
  // Explicit compatibility aliases for the former PowerShell entry points.
  const flags = new Map([['--preset-name', 'presetName'], ['-PresetName', 'presetName'], ['--PresetName', 'presetName']]);
  if (allowTestRegex) {
    for (const flag of ['--test-regex', '-TestRegex', '--TestRegex']) flags.set(flag, 'testRegex');
  }
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    const equals = argument.indexOf('=');
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    const name = flags.get(flag);
    if (!name) throw new Error(`Unknown argument: ${argument}`);
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate argument: ${flag}`);
    const value = equals === -1 ? args[++index] : argument.slice(equals + 1);
    if (value === undefined || (name === 'presetName' && (!value || value.startsWith('-'))) ||
        (equals === -1 && flags.has(value))) throw new Error(`Missing value for ${flag}`);
    options[name] = value;
  }
  return options;
}

function runCli(invoke, args, allowTestRegex = false, deps = createDependencies(), output = process) {
  try {
    invoke(parseArgs(args, allowTestRegex), deps);
    return 0;
  } catch (error) {
    output.stderr.write(`${error.message}\n`);
    return error.exitCode || 1;
  }
}

module.exports = {
  createDependencies, assertNoReparsePoint, requireFile, getPresetDocument,
  requireExecutionPreset, getCompileToolchain, assertNode, getConfigureState, saveConfigureState,
  invokeCommand, buildBridge, prepareExecution, invokeCompile, parseArgs, runCli,
};

if (require.main === module) process.exitCode = runCli(invokeCompile, process.argv.slice(2));
