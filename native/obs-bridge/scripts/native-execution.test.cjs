'use strict';

// Standalone offline suite: no CMake, PowerShell, downloads, stages or tool probing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const common = require('./obs-bridge-setup-common.cjs');
const execution = require('./compile-obs-bridge.cjs');
const testing = require('./test-obs-bridge.cjs');

const PRESET = 'obs-bridge-official';
const SETUP_VENDOR = 'n-air-app/obs-bridge-setup/1';
const OFFICIAL_VENDOR = 'n-air-app/obs-official-setup/1';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-execution 日本語 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const native = path.join(root, 'native', 'obs-bridge');
  const binary = path.join(native, 'build-official-30.2.3-ninja');
  const inputs = path.join(root, '.local', 'obs-official-node-30.2.3-inputs');
  const tools = path.join(root, 'external tools');
  function write(file, content = 'fixture bytes') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  function json(file, value) { write(file, JSON.stringify(value)); }
  for (const directory of [binary, inputs, tools, path.join(native, 'official'),
    path.join(root, 'bin'), path.join(root, 'native', 'obs-bridge', 'scripts')]) fs.mkdirSync(directory, { recursive: true });
  for (const relative of ['native/obs-bridge/CMakePresets.json', 'native/obs-bridge/CMakeLists.txt',
    'native/windows-addon/CMakeLists.txt', 'native/obs-bridge/official/z.cmake',
    'native/obs-bridge/official/a.cmake', 'native/obs-bridge/scripts/obs-bridge-package-cli.js',
    'native/obs-bridge/official/obs-bridge-official.js', 'native/obs-bridge/scripts/obs-bridge-setup-inputs.json',
    'native/obs-bridge/official/obs-official-inputs.json', 'native/obs-bridge/plugins/rtvc/inputs.json', 'native/obs-bridge/scripts/setup-obs-bridge.cjs',
    'native/obs-bridge/official/setup-obs-official.cjs', 'native/obs-bridge/scripts/obs-bridge-setup-common.cjs',
    'native/obs-bridge/official/obs-official-config.cjs',
    'native/obs-bridge/scripts/node-runtime-policy.cjs',
    'native/obs-bridge/plugins/common/asset-receipt.js',
    'native/obs-bridge/plugins/rtvc/acquire.cjs', 'native/obs-bridge/plugins/rtvc/verify.cjs',
    'native/obs-bridge/plugins/rtvc/deploy.cjs', 'native/obs-bridge/plugins/rtvc/inputs.json',
    'native/obs-bridge/plugins/common/plugin-deploy-common.cjs', 'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/plugins/deploy-registry.json',
    'native/obs-bridge/plugins/common/plugin-source-common.cjs', 'native/obs-bridge/plugins/common/plugin-build-common.cmake',
    'native/obs-bridge/plugins/spout/deploy.cjs', 'native/obs-bridge/plugins/spout/inputs.json',
    'native/obs-bridge/plugins/spout/build.cmake',
    'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/plugins/plugins-build.cmake',
    'native/obs-bridge/plugins/ndi/inputs.json', 'native/obs-bridge/plugins/ndi/plugin.cjs',
    'native/obs-bridge/plugins/ndi/build.cmake', 'native/obs-bridge/plugins/ndi/README.md',
    'native/obs-bridge/plugins/motion/inputs.json', 'native/obs-bridge/plugins/motion/plugin.cjs',
    'native/obs-bridge/plugins/motion/build.cmake', 'native/obs-bridge/plugins/motion/README.md',
    'native/obs-bridge/plugins/motion/source/LICENSE',
    'native/obs-bridge/plugins/motion/source/helper.c', 'native/obs-bridge/plugins/motion/source/helper.h',
    'native/obs-bridge/plugins/motion/source/motion-transition.c',
    'native/obs-bridge/plugins/motion/source/data/locale/en-US.ini',
    'native/obs-bridge/plugins/motion/source/data/locale/zh-TW.ini',
    ...common.recipePaths('setup')]) write(path.join(root, relative));
  for (const name of ['cmake.exe', 'ctest.exe', 'ninja.exe', 'cl.exe', 'node.exe']) write(path.join(tools, name));
  write(path.join(inputs, 'inputs.cmake'));
  const selection = {
    schemaVersion: 1, owner: 'setup-obs-bridge.cjs', presetName: PRESET,
    binaryDirectory: binary, supplier: 'official', version: '30.2.3',
  };
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  json(selectionFile, selection);
  const environment = { INCLUDE: 'include', LIB: 'lib', LIBPATH: 'libpath', PATH: tools };
  const generatorRecipe = common.recipe('setup', root);
  const owner = { owner: 'setup-obs-official.cjs', schemaVersion: 2, generatorRecipe,
    manifestSha256: common.manifestHash(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json')),
    commonManifestSha256: common.manifestHash(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-setup-inputs.json')) };
  json(path.join(inputs, 'setup-owner.json'), owner);
  json(path.join(binary, 'obs-official-node-build-owner.json'), owner);
  const vendor = {
    [SETUP_VENDOR]: { owner: 'setup-obs-bridge.cjs', generation: 'node-v1', generator: 'setup-obs-bridge.cjs', inputsDirectory: inputs },
    [OFFICIAL_VENDOR]: { owner: 'setup-obs-official.cjs', generation: 'node-v1', generator: 'setup-obs-official.cjs', generatorRecipe },
  };
  const document = {
    version: 3,
    // eslint-disable-next-line no-template-curly-in-string
    configurePresets: [{ name: PRESET, binaryDir: '${sourceDir}/build-official-30.2.3-ninja', vendor, environment }],
    buildPresets: [{ name: PRESET, configurePreset: PRESET, vendor }],
    testPresets: [{ name: PRESET, configurePreset: PRESET, vendor }],
  };
  const presetFile = path.join(native, 'CMakeUserPresets.json');
  json(presetFile, document);
  const toolchain = {
    schemaVersion: 1, presetName: PRESET, generation: 'node-v1', generatorRecipe, inputsFile: path.join(inputs, 'inputs.cmake'),
    cmake: path.join(tools, 'cmake.exe'), ninja: path.join(tools, 'ninja.exe'),
    compiler: path.join(tools, 'cl.exe'), nodeExecutable: path.join(tools, 'node.exe'), environment,
  };
  const toolchainFile = path.join(inputs, 'toolchain.json');
  json(toolchainFile, toolchain);
  document.configurePresets[0].cacheVariables = {
    OBS_BRIDGE_INPUTS_FILE: toolchain.inputsFile, CMAKE_C_COMPILER: toolchain.compiler,
    CMAKE_CXX_COMPILER: toolchain.compiler, CMAKE_MAKE_PROGRAM: toolchain.ninja,
  };
  json(presetFile, document);
  const calls = [];
  const logs = [];
  const preparations = [];
  const deps = execution.createDependencies({
    runtime: { version: '24.14.0', arch: 'x64', platform: 'win32' },
    nodeExecutable: path.join(tools, 'node.exe'), env: { PATH: 'caller path', KEEP: 'caller value' },
    log: message => logs.push(message),
    nativeInputSha256: () => 'a'.repeat(64),
    recordNativeBuild(directory, fingerprint) {
      assert.equal(directory, binary);
      assert.equal(fingerprint, 'a'.repeat(64));
      write(path.join(binary, '.nair-native-build.json'), fingerprint);
    },
    prepareDevelopmentRuntime(options) { preparations.push(options); },
    spawnSync(executable, args, options) {
      calls.push({ executable, args, options });
      if (args[0] === '--preset' && executable === toolchain.cmake) {
        write(path.join(binary, 'CMakeCache.txt'), 'configured cache');
        write(path.join(binary, 'build.ninja'), 'configured ninja');
      }
      return { status: 0 };
    },
  });
  function state() { return execution.getConfigureState(root, toolchain.cmake, PRESET, deps); }
  function memo() {
    write(path.join(binary, 'CMakeCache.txt'), 'cache');
    write(path.join(binary, 'build.ninja'), 'ninja');
    execution.saveConfigureState(state(), deps);
    assert.equal(state().reuse, true);
  }
  return { root, native, binary, inputs, tools, selection, selectionFile, document, presetFile,
    toolchain, toolchainFile, deps, calls, logs, preparations, write, json, state, memo };
}

test('Node guard accepts exactly supported Windows x64 versions', () => {
  for (const version of ['24.14.0', '24.22.1', '24.99.0', '26.0.0', '26.12.0']) {
    execution.assertNode({ version, platform: 'win32', arch: 'x64' });
  }
  for (const version of ['24.13.99', '22.99.0', '25.0.0', '27.0.0', '26.0.0-rc.1', 'bad']) {
    assert.throws(() => execution.assertNode({ version, platform: 'win32', arch: 'x64' }), /Windows x64 Node/);
  }
  for (const runtime of [{ version: '26.0.0', platform: 'linux', arch: 'x64' },
    { version: '26.0.0', platform: 'win32', arch: 'arm64' }]) {
    assert.throws(() => execution.assertNode(runtime), /Windows x64 Node/);
  }
});

test('does not record or stage a native build when sources change during compilation', t => {
  const f = fixture(t);
  const fingerprints = ['a'.repeat(64), 'b'.repeat(64)];
  f.deps.nativeInputSha256 = () => fingerprints.shift();
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /inputs changed during the build/);
  assert.equal(fs.existsSync(path.join(f.binary, '.nair-native-build.json')), false);
  assert.equal(f.calls.some(call => call.args.includes('development-stage')), false);
});

test('compile defaults to official selection; prepare/configure/build/save/development stage order and cwd', t => {
  const f = fixture(t);
  const original = process.cwd();
  const spawn = f.deps.spawnSync;
  f.deps.spawnSync = (executable, args, options) => {
    assert.deepEqual(f.preparations, [{ binaryDirectory: f.binary }]);
    const marker = path.join(f.binary, '.nair-configure-state.json');
    assert.equal(fs.existsSync(marker), args[1] === 'development-stage');
    assert.equal(fs.existsSync(path.join(f.binary, '.nair-native-build.json')), args[1] === 'development-stage');
    return spawn(executable, args, options);
  };
  execution.invokeCompile({ root: f.root }, f.deps);
  assert.equal(process.cwd(), original);
  assert.equal(fs.existsSync(path.join(f.binary, 'development-runtime')), false);
  assert.deepEqual(f.calls.map(call => call.args), [
    ['--preset', PRESET, '-DOBS_BRIDGE_DEVELOPMENT=ON'], ['--build', '--preset', PRESET],
    [path.join(f.root, 'native', 'obs-bridge', 'scripts', 'obs-bridge-package-cli.js'), 'development-stage', f.binary],
  ]);
  assert.deepEqual(f.calls.map(call => call.options.cwd), [f.native, f.native, f.root]);
  assert.equal(f.calls[2].executable, f.deps.nodeExecutable);
  for (const call of f.calls) {
    assert.equal(call.options.shell, false);
    assert.equal(call.options.stdio, 'inherit');
    assert.equal(call.options.env, f.deps.env);
  }
  assert.equal(f.state().reuse, true);
  assert.deepEqual(f.logs.slice(0, -1), [
    '[native:compile] setupの選択・Node.js・ツールチェーンを確認',
    `[native:compile] CMake構成の変更を確認: ${PRESET}`,
    '[native:compile] CMake構成を生成',
    '[native:compile] OBSバックエンド・ブリッジ・Windows addonをビルド',
    '[native:compile] ビルド成果物を開発用ランタイムに配置',
  ]);
  assert.match(f.logs.at(-1), /built; development stage refreshed/);
  f.calls.length = 0;
  f.logs.length = 0;
  f.deps.spawnSync = spawn;
  execution.invokeCompile({ root: f.root }, f.deps);
  assert.deepEqual(f.preparations, [{ binaryDirectory: f.binary }, { binaryDirectory: f.binary }]);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].args[0], '--build');
  assert.equal(f.logs[2], '[native:compile] CMake構成は変更なし: 既存の構成を再利用');
});

test('BOM JSON, schema 3..10, and case-insensitive selected Windows directory are supported', t => {
  const f = fixture(t);
  f.document.version = 10;
  f.document.configurePresets[0].binaryDir = f.binary.toUpperCase();
  f.write(f.presetFile, `\uFEFF${JSON.stringify(f.document)}`);
  f.write(f.toolchainFile, `\uFEFF${JSON.stringify(f.toolchain)}`);
  assert.equal(execution.getCompileToolchain(f.root, PRESET, f.deps).cmake, f.toolchain.cmake);
});

test('validation order is selection before Node before preset/toolchain, with no commands', t => {
  const f = fixture(t);
  f.deps.runtime.version = '22.0.0';
  fs.unlinkSync(f.selectionFile);
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /ネイティブ環境が未セットアップ.*pnpm run native:setup/u);
  f.json(f.selectionFile, f.selection);
  fs.unlinkSync(f.presetFile);
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /Windows x64 Node/);
  f.deps.runtime.version = '26.0.0';
  assert.throws(() => execution.invokeCompile({ root: f.root, presetName: 'other' }, f.deps), /Preset must match/);
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /Required file missing/);
  assert.equal(f.calls.length, 0);
});

test('official/preset/toolchain/environment ownership validations fail closed', async t => {
  const cases = [
    ['legacy selection owner', f => { f.selection.owner = 'setup-obs-bridge.ps1'; f.json(f.selectionFile, f.selection); }, /Invalid bridge selection/],
    ['legacy bridge owner', f => { f.document.configurePresets[0].vendor[SETUP_VENDOR].owner = 'setup-obs-bridge.ps1'; }, /obsolete preset/],
    ['legacy official owner', f => { f.document.configurePresets[0].vendor[OFFICIAL_VENDOR].owner = 'setup-obs-official.ps1'; }, /not owned by official/],
    ['missing bridge generation', f => { delete f.document.buildPresets[0].vendor[SETUP_VENDOR].generation; }, /obsolete preset/],
    ['toolchain generation', f => { delete f.toolchain.generation; f.json(f.toolchainFile, f.toolchain); }, /toolchain does not match/],
    ['old input owner', f => { f.json(path.join(f.inputs, 'setup-owner.json'), { owner: 'setup-obs-official.ps1', schemaVersion: 1 }); }, /ownership mismatch/],
    ['old build owner', f => { f.json(path.join(f.binary, 'obs-official-node-build-owner.json'), { owner: 'setup-obs-official.ps1', schemaVersion: 1 }); }, /ownership mismatch/],
    ['saved owners mismatch', f => {
      const file = path.join(f.binary, 'obs-official-node-build-owner.json');
      const owner = JSON.parse(fs.readFileSync(file));
      owner.generatorRecipe = { changed: true }; f.json(file, owner);
    }, /ownership does not match/],
    ...[['official', 'obs-official-inputs.json'], ['scripts', 'obs-bridge-setup-inputs.json']].map(([directory, name]) => [
      `changed manifest ${name}`, f => { fs.appendFileSync(path.join(f.root, 'native', 'obs-bridge', directory, name), 'changed'); }, /manifest mismatch/,
    ]),
    ['obsolete supplier', f => { f.selection.supplier = 'streamlabs'; f.json(f.selectionFile, f.selection); }, /Obsolete/],
    ['wrong version', f => { f.selection.version = '30.2.4'; f.json(f.selectionFile, f.selection); }, /Obsolete/],
    ['missing configure preset', f => { f.document.configurePresets = []; }, /Preset .* is missing/],
    ['schema below range', f => { f.document.version = 2; }, /Incompatible/],
    ['schema above range', f => { f.document.version = 11; }, /Incompatible/],
    ['schema not integer', f => { f.document.version = 3.5; }, /Incompatible/],
    ['collection not array', f => { f.document.testPresets = {}; }, /expected array/],
    ['duplicate configure', f => { f.document.configurePresets.push(f.document.configurePresets[0]); }, /Duplicate/],
    ['duplicate build', f => { f.document.buildPresets.push(f.document.buildPresets[0]); }, /Duplicate/],
    ['duplicate test', f => { f.document.testPresets.push(f.document.testPresets[0]); }, /Duplicate/],
    ['configure user-owned', f => { delete f.document.configurePresets[0].vendor; }, /user-owned/],
    ['build user-owned', f => { f.document.buildPresets[0].vendor = {}; }, /user-owned/],
    ['test user-owned', f => { f.document.testPresets[0].vendor = {}; }, /user-owned/],
    ['not official-owned', f => { delete f.document.configurePresets[0].vendor[OFFICIAL_VENDOR]; }, /not owned by official/],
    ['wrong official owner', f => { f.document.configurePresets[0].vendor[OFFICIAL_VENDOR].owner = 'other'; }, /not owned by official/],
    ['binary mismatch', f => { f.document.configurePresets[0].binaryDir = path.join(f.native, 'other'); }, /does not match/],
    ['missing binary', f => { delete f.document.configurePresets[0].binaryDir; }, /directory is missing/],
    ['missing inputs', f => { delete f.document.configurePresets[0].vendor[SETUP_VENDOR].inputsDirectory; }, /inputs are missing/],
    ['missing toolchain', f => { fs.unlinkSync(f.toolchainFile); }, /Required file missing/],
    ['toolchain schema', f => { f.toolchain.schemaVersion = 2; f.json(f.toolchainFile, f.toolchain); }, /toolchain does not match/],
    ['toolchain preset', f => { f.toolchain.presetName = 'other'; f.json(f.toolchainFile, f.toolchain); }, /toolchain does not match/],
    ['toolchain inputs directory mismatch', f => {
      f.toolchain.inputsFile = path.join(f.root, 'other-inputs.cmake');
      f.write(f.toolchain.inputsFile); f.json(f.toolchainFile, f.toolchain);
      f.document.configurePresets[0].cacheVariables.OBS_BRIDGE_INPUTS_FILE = f.toolchain.inputsFile;
    }, /inputsFile does not match/],
    ...['OBS_BRIDGE_INPUTS_FILE', 'CMAKE_C_COMPILER', 'CMAKE_CXX_COMPILER', 'CMAKE_MAKE_PROGRAM'].flatMap(name => [
      [`cache mismatch ${name}`, f => {
        f.document.configurePresets[0].cacheVariables[name] = path.join(f.tools, 'other.exe');
      }, /cache variable mismatch/],
      [`cache missing ${name}`, f => { delete f.document.configurePresets[0].cacheVariables[name]; }, /cache variable mismatch/],
      [`cache empty ${name}`, f => { f.document.configurePresets[0].cacheVariables[name] = ''; }, /cache variable mismatch/],
      [`typed cache mismatch ${name}`, f => {
        f.document.configurePresets[0].cacheVariables[name] = { type: 'FILEPATH', value: path.join(f.tools, 'other.exe') };
      }, /cache variable mismatch/],
    ]),
    ...['inputsFile', 'cmake', 'ninja', 'compiler', 'nodeExecutable'].map(name => [
      `missing ${name}`, f => { fs.unlinkSync(f.toolchain[name]); }, /Required file missing/,
    ]),
    ...['INCLUDE', 'LIB', 'LIBPATH', 'PATH'].flatMap(name => [
      [`environment mismatch ${name}`, f => {
        f.document.configurePresets[0].environment = { ...f.toolchain.environment, [name]: 'changed' };
      }, /environment mismatch/],
      [`environment empty ${name}`, f => {
        f.toolchain.environment[name] = ''; f.json(f.toolchainFile, f.toolchain);
      }, /environment mismatch/],
    ]),
  ];
  for (const [name, mutate, expected] of cases) {
    await t.test(name, child => {
      const f = fixture(child);
      mutate(f);
      f.json(f.presetFile, f.document);
      assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), expected);
      assert.throws(() => testing.invokeTest({ root: f.root }, f.deps), expected);
      assert.equal(f.calls.length, 0);
    });
  }
});

test('actual build/test presets exist exactly once and point to the selected configure preset', async t => {
  for (const [collection, invoke] of [['buildPresets', execution.invokeCompile], ['testPresets', testing.invokeTest]]) {
    for (const [name, mutate, expected] of [
      ['missing collection', document => { delete document[collection]; }, /preset .* is missing/],
      ['missing named preset', document => { document[collection][0].name = 'other'; }, /preset .* is missing/],
      ['duplicate', document => { document[collection].push(document[collection][0]); }, /Duplicate/],
      ['missing configurePreset', document => { delete document[collection][0].configurePreset; }, /configurePreset must match/],
      ['nonexistent configurePreset', document => { document[collection][0].configurePreset = 'missing'; }, /configurePreset must match/],
      ['other existing configurePreset', document => {
        document.configurePresets.push({ ...document.configurePresets[0], name: 'other' });
        document[collection][0].configurePreset = 'other';
      }, /configurePreset must match/],
      ['duplicate selected configure', document => { document.configurePresets.push(document.configurePresets[0]); }, /Duplicate/],
    ]) {
      await t.test(`${collection}: ${name}`, child => {
        const f = fixture(child);
        // Even a valid existing memo cannot bypass execution-preset validation.
        f.memo(); mutate(f.document); f.json(f.presetFile, f.document);
        assert.throws(() => invoke({ root: f.root }, f.deps), expected);
        assert.equal(f.calls.length, 0);
      });
    }
  }
});

test('typed cache paths and Windows path casing match the toolchain', t => {
  const f = fixture(t);
  const cache = f.document.configurePresets[0].cacheVariables;
  for (const name of Object.keys(cache)) cache[name] = { type: 'FILEPATH', value: cache[name].toUpperCase() };
  f.json(f.presetFile, f.document);
  assert.equal(execution.getCompileToolchain(f.root, PRESET, f.deps).compiler, f.toolchain.compiler);
});

test('configure signatures deterministic across enumeration order, and preserve raw byte hashes', t => {
  const f = fixture(t);
  const first = f.state().signature;
  const reversedFs = {
    ...fs, readdirSync: (...args) => fs.readdirSync(...args).reverse(),
  };
  const second = execution.getConfigureState(f.root, f.toolchain.cmake, PRESET,
    execution.createDependencies({ ...f.deps, fs: reversedFs })).signature;
  assert.equal(first, second);
  assert.ok(first.split('\n').includes('OBS_BRIDGE_DEVELOPMENT=ON'));
  assert.ok(first.includes(`${f.toolchain.nodeExecutable}=`));
  f.write(path.join(f.native, 'CMakeLists.txt'), 'line\r\n');
  const crlf = f.state().signature;
  f.write(path.join(f.native, 'CMakeLists.txt'), 'line\n');
  assert.notEqual(f.state().signature, crlf);
});

test('configure memo tracks official CMake recipes; strict CMake tracks plugin recipes', t => {
  const f = fixture(t);
  const cmake = fs.readFileSync(path.join(__dirname, '..', 'official',
    'official-runtime.cmake'), 'utf8');
  const signature = f.state().signature;
  for (const [directory, name] of [
    ['scripts', 'setup-obs-bridge.cjs'], ['official', 'setup-obs-official.cjs'],
    ['scripts', 'obs-bridge-setup-common.cjs'], ['official', 'obs-official-config.cjs'],
    ['scripts', 'node-runtime-policy.cjs'],
  ]) {
    assert.equal(signature.includes(`${path.join(f.root, 'native', 'obs-bridge', directory, name)}=`), false);
    // eslint-disable-next-line no-template-curly-in-string
    assert.ok(cmake.includes('"${CMAKE_CURRENT_LIST_DIR}/../' + directory + '/' + name + '"'));
  }
  assert.equal(signature.includes(`${path.join(f.native, 'plugins', 'rtvc', 'acquire.cjs')}=`), true);
  for (const name of ['rtvc/deploy.cjs', 'spout/deploy.cjs', 'ndi/build.cmake', 'motion/build.cmake',
    'common/plugin-build-common.cmake', 'plugins-build.cmake']) {
    assert.ok(signature.includes(`${path.join(f.native, 'plugins', name)}=`));
  }
  // eslint-disable-next-line no-template-curly-in-string
  assert.ok(cmake.includes('"${CMAKE_CURRENT_LIST_DIR}/../plugins/rtvc/acquire.cjs"'));
  // The recursive plugin glob covers plugin manifests, code, and build recipes.
  assert.match(cmake, /file\(GLOB_RECURSE official_plugin_recipe_dependencies CONFIGURE_DEPENDS/);
  assert.match(cmake, /"\$\{CMAKE_CURRENT_LIST_DIR\}\/\.\.\/plugins\/\*\.json"/);
  assert.match(cmake, /"\$\{CMAKE_CURRENT_LIST_DIR\}\/\.\.\/plugins\/\*\.cmake"/);
  assert.match(cmake, /"\$\{CMAKE_CURRENT_LIST_DIR\}\/\.\.\/plugins\/\*\.cjs"/);
  // The official-directory globs cover only CMake recipes, verifier, and pinned inputs.
  assert.match(cmake, /file\(GLOB official_recipe_dependencies CONFIGURE_DEPENDS\s+"\$\{CMAKE_CURRENT_LIST_DIR\}\/\*\.cmake"/);
  assert.match(cmake, /"\$\{CMAKE_CURRENT_LIST_DIR\}\/obs-bridge-official\.js"/);
  assert.match(cmake, /"\$\{CMAKE_CURRENT_LIST_DIR\}\/\*-inputs\.json"/);
  assert.match(cmake, /list\(APPEND official_input_dependencies \$\{official_recipe_dependencies\}/);
  assert.match(cmake, /DEPENDS \$\{official_input_dependencies\}/);
  assert.doesNotMatch(cmake, /UPSTREAM_POWERSHELL|\.ps1/);
});

test('setup recipe drift and removed recipe metadata reuse saved development inputs', async t => {
  for (const [name, mutate] of [
    ['changed setup recipe', f => {
      fs.appendFileSync(path.join(f.root, 'native/obs-bridge/official/setup-obs-official.cjs'), 'changed');
    }],
    ['toolchain recipe metadata', f => {
      delete f.toolchain.generatorRecipe; f.json(f.toolchainFile, f.toolchain);
    }],
    ['preset recipe metadata', f => {
      delete f.document.testPresets[0].vendor[OFFICIAL_VENDOR].generatorRecipe;
      f.json(f.presetFile, f.document);
    }],
  ]) {
    await t.test(name, child => {
      const f = fixture(child);
      mutate(f); f.memo();
      execution.invokeCompile({ root: f.root }, f.deps);
      assert.equal(f.state().reuse, true);
      assert.equal(f.calls.length, 2);
      assert.equal(f.calls[0].args[0], '--build');
      testing.invokeTest({ root: f.root }, f.deps);
      assert.equal(f.calls.length, 3);
    });
  }
});

test('missing Node setup recipes do not block development configure reuse', async t => {
  for (const [directory, name] of [
    ['scripts', 'setup-obs-bridge.cjs'], ['official', 'setup-obs-official.cjs'],
    ['scripts', 'obs-bridge-setup-common.cjs'], ['official', 'obs-official-config.cjs'],
    ['scripts', 'node-runtime-policy.cjs'],
  ]) {
    await t.test(name, child => {
      const f = fixture(child);
      f.memo(); fs.unlinkSync(path.join(f.root, 'native', 'obs-bridge', directory, name));
      execution.invokeCompile({ root: f.root }, f.deps);
      assert.equal(f.state().reuse, true);
      assert.equal(f.calls.length, 2);
      assert.equal(f.calls[0].args[0], '--build');
    });
  }
});

test('memo invalidates build recipes/inputs and external tool bytes', async t => {
  const relatives = [
    'native/obs-bridge/CMakeUserPresets.json', 'native/obs-bridge/CMakePresets.json',
    '.local/obs-official-node-30.2.3-inputs/toolchain.json', '.local/obs-official-node-30.2.3-inputs/inputs.cmake',
    'native/obs-bridge/CMakeLists.txt', 'native/windows-addon/CMakeLists.txt',
    'native/obs-bridge/official/a.cmake',
    'native/obs-bridge/plugins/rtvc/deploy.cjs',
    'native/obs-bridge/plugins/spout/deploy.cjs',
    'native/obs-bridge/plugins/plugins-build.cmake',
    'native/obs-bridge/plugins/common/plugin-build-common.cmake',
    'native/obs-bridge/plugins/ndi/build.cmake',
    'native/obs-bridge/plugins/motion/build.cmake',
    'external tools/cmake.exe', 'external tools/ninja.exe',
    'external tools/cl.exe', 'external tools/node.exe',
  ];
  for (const relative of relatives) {
    await t.test(relative, child => {
      const f = fixture(child);
      f.memo();
      fs.appendFileSync(path.join(f.root, relative), '\n');
      assert.equal(f.state().reuse, false);
    });
  }
  for (const [name, action] of [
    ['cache tamper', f => f.write(path.join(f.binary, 'CMakeCache.txt'), 'tampered')],
    ['missing ninja', f => fs.unlinkSync(path.join(f.binary, 'build.ninja'))],
    ['missing cache', f => fs.unlinkSync(path.join(f.binary, 'CMakeCache.txt'))],
    ['missing marker', f => fs.unlinkSync(path.join(f.binary, '.nair-configure-state.json'))],
    ['malformed marker', f => f.write(path.join(f.binary, '.nair-configure-state.json'), '{')],
    ['wrong memo schema', f => {
      const marker = path.join(f.binary, '.nair-configure-state.json');
      const saved = JSON.parse(fs.readFileSync(marker)); saved.schema = 2; f.json(marker, saved);
    }],
    ['signature tamper', f => {
      const marker = path.join(f.binary, '.nair-configure-state.json');
      const saved = JSON.parse(fs.readFileSync(marker)); saved.signature += 'tampered'; f.json(marker, saved);
    }],
    ['add recipe', f => f.write(path.join(f.native, 'official', 'new.cmake'))],
    ['remove recipe', f => fs.unlinkSync(path.join(f.native, 'official', 'a.cmake'))],
    ['add plugin deploy recipe', f => f.write(path.join(f.native, 'plugins', 'spout', 'deploy-new.cjs'))],
    ['remove plugin deploy recipe', f => fs.unlinkSync(path.join(f.native, 'plugins', 'spout', 'deploy.cjs'))],
  ]) {
    await t.test(name, child => {
      const f = fixture(child);
      f.memo(); action(f);
      assert.equal(f.state().reuse, false);
    });
  }
});

test('memo ignores setup scripts, manifests, bin verifiers and tests', async t => {
  for (const relative of [
    'native/obs-bridge/scripts/setup-obs-bridge.cjs', 'native/obs-bridge/official/setup-obs-official.cjs',
    'native/obs-bridge/scripts/obs-bridge-setup-common.cjs',
    'native/obs-bridge/official/obs-official-config.cjs',
    'native/obs-bridge/scripts/node-runtime-policy.cjs',
    'native/obs-bridge/official/obs-official-inputs.json', 'native/obs-bridge/scripts/obs-bridge-setup-inputs.json',
    'native/obs-bridge/plugins/rtvc/inputs.json',
    'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/official/obs-bridge-official.js', 'native/obs-bridge/scripts/obs-bridge-package-cli.js',
    'native/obs-bridge/plugins/common/asset-receipt.js',
    'native/obs-bridge/scripts/native-execution.test.cjs', 'native/obs-bridge/official/obs-bridge-official.test.js',
  ]) {
    await t.test(relative, child => {
      const f = fixture(child);
      f.write(path.join(f.root, relative)); f.memo();
      fs.appendFileSync(path.join(f.root, relative), '\n');
      assert.equal(f.state().reuse, true);
    });
  }
});

function junction(link, target) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

test('external tool junction (nvm) allowed; reached-byte and target changes invalidate memo', t => {
  const f = fixture(t);
  const link = path.join(f.root, 'nvm nodejs');
  junction(link, f.tools);
  f.toolchain.nodeExecutable = path.join(link, 'node.exe');
  f.json(f.toolchainFile, f.toolchain);
  execution.getCompileToolchain(f.root, PRESET, f.deps);
  f.memo();
  f.write(path.join(f.tools, 'node.exe'), 'new node bytes');
  assert.equal(f.state().reuse, false);
  f.memo();
  const newVersion = path.join(f.root, 'nvm version26');
  f.write(path.join(newVersion, 'node.exe'), 'node26 bytes');
  fs.unlinkSync(link);
  junction(link, newVersion);
  assert.equal(f.state().reuse, false);
  execution.getCompileToolchain(f.root, PRESET, f.deps);
});

test('owned parent junctions fail closed, including memo/cache/ninja paths', async t => {
  for (const relative of ['.local/obs-official-node-30.2.3-inputs', 'native/obs-bridge/official',
    'native/obs-bridge/plugins',
    'native/obs-bridge/build-official-30.2.3-ninja', 'native/obs-bridge/scripts']) {
    await t.test(relative, child => {
      const f = fixture(child);
      const source = path.join(f.root, relative);
      const target = `${source}-retained`;
      fs.renameSync(source, target);
      junction(source, target);
      if (relative === 'native/obs-bridge/scripts') {
        assert.throws(() => execution.getCompileToolchain(f.root, PRESET, f.deps), /Refusing reparse point/);
      } else {
        assert.throws(() => f.state(), /Refusing reparse point/);
      }
      assert.equal(f.calls.length, 0);
    });
  }
  for (const leaf of ['.nair-configure-state.json', 'CMakeCache.txt', 'build.ninja']) {
    await t.test(`linked ${leaf}`, child => {
      const f = fixture(child);
      // DI simulates file reparse attributes without Windows symlink privileges.
      const linked = path.join(f.binary, leaf);
      f.deps.fs = { ...fs, lstatSync(file) {
        if (file === linked) return { isSymbolicLink: () => true };
        return fs.lstatSync(file);
      } };
      assert.throws(() => f.state(), /Refusing reparse point/);
      if (leaf !== 'build.ninja') {
        assert.throws(() => execution.saveConfigureState({ marker: path.join(f.binary, '.nair-configure-state.json'),
          cache: path.join(f.binary, 'CMakeCache.txt') }, f.deps), /Refusing reparse point/);
      }
    });
  }
});

test('missing/non-file hash inputs and unreadable files do not reuse memo', t => {
  const f = fixture(t);
  f.memo();
  fs.unlinkSync(f.toolchain.compiler);
  assert.throws(() => f.state(), /Required file missing/);
  fs.mkdirSync(f.toolchain.compiler);
  assert.throws(() => f.state(), /Required file missing/);
  f.deps.fs = { ...fs, statSync(file) {
    if (file.endsWith('.nair-configure-state.json')) {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    }
    return fs.statSync(file);
  } };
  fs.rmdirSync(f.toolchain.compiler); f.write(f.toolchain.compiler);
  assert.throws(() => f.state(), /denied/);
});

test('owned leaf recipes/preset/toolchain/inputs cannot be links, even when bytes exist', async t => {
  for (const relative of ['native/obs-bridge/CMakeUserPresets.json',
    '.local/obs-official-node-30.2.3-inputs/toolchain.json', '.local/obs-official-node-30.2.3-inputs/inputs.cmake',
    'native/windows-addon/CMakeLists.txt', 'native/obs-bridge/official/a.cmake',
    'native/obs-bridge/plugins/rtvc/deploy.cjs',
    'native/obs-bridge/plugins/spout/deploy.cjs',
    'native/obs-bridge/official/obs-official-inputs.json', 'native/obs-bridge/scripts/obs-bridge-setup-inputs.json']) {
    await t.test(relative, child => {
      const f = fixture(child);
      const linked = path.join(f.root, relative);
      f.deps.fs = { ...fs, lstatSync(file) {
        if (file === linked) return { isSymbolicLink: () => true };
        return fs.lstatSync(file);
      } };
      if (relative.startsWith('native/obs-bridge/scripts/')) {
        assert.throws(() => execution.getCompileToolchain(f.root, PRESET, f.deps), /Refusing reparse point/);
      } else {
        assert.throws(() => f.state(), /Refusing reparse point/);
      }
      if (relative.endsWith('CMakeUserPresets.json') || relative.endsWith('toolchain.json') ||
          relative.endsWith('inputs.cmake')) {
        assert.throws(() => execution.getCompileToolchain(f.root, PRESET, f.deps), /Refusing reparse point/);
      }
      assert.equal(f.calls.length, 0);
    });
  }
});

test('all external tool paths may pass through junctions without weakening owned guards', t => {
  const f = fixture(t);
  const link = path.join(f.root, 'tool junction');
  junction(link, f.tools);
  for (const name of ['cmake', 'ninja', 'compiler', 'nodeExecutable']) {
    f.toolchain[name] = path.join(link, path.basename(f.toolchain[name]));
  }
  f.json(f.toolchainFile, f.toolchain);
  Object.assign(f.document.configurePresets[0].cacheVariables, {
    CMAKE_C_COMPILER: f.toolchain.compiler, CMAKE_CXX_COMPILER: f.toolchain.compiler,
    CMAKE_MAKE_PROGRAM: f.toolchain.ninja,
  });
  f.json(f.presetFile, f.document);
  execution.getCompileToolchain(f.root, PRESET, f.deps);
  f.memo();
  assert.equal(f.state().reuse, true);
});

test('each command failure stops pipeline, preserves cwd and returns exact child status', async t => {
  for (const stageIndex of [0, 1, 2]) {
    await t.test(['configure', 'build', 'stage'][stageIndex], child => {
      const f = fixture(child);
      const original = process.cwd();
      const spawn = f.deps.spawnSync;
      f.deps.spawnSync = (...args) => {
        const result = spawn(...args);
        return f.calls.length === stageIndex + 1 ? { status: 17 } : result;
      };
      const errors = [];
      const code = execution.runCli(options => execution.invokeCompile({ ...options, root: f.root }, f.deps),
        [], false, f.deps, { stderr: { write: text => errors.push(text) } });
      assert.equal(code, 17);
      assert.equal(f.calls.length, stageIndex + 1);
      assert.match(errors.join(''), /failed with exit code 17/);
      assert.equal(process.cwd(), original);
      assert.equal(fs.existsSync(path.join(f.binary, '.nair-configure-state.json')), stageIndex === 2);
      assert.equal(f.logs.length, stageIndex + 3);
      assert.equal(f.logs.some(message => message.includes('built; development stage refreshed')), false);
    });
  }
});

test('memo save failure prevents staging; reused memo build failure does not rewrite marker', t => {
  const f = fixture(t);
  f.memo();
  const marker = path.join(f.binary, '.nair-configure-state.json');
  const before = fs.readFileSync(marker);
  f.deps.spawnSync = () => ({ status: 9 });
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /Native build/);
  assert.deepEqual(fs.readFileSync(marker), before);
  const calls = [];
  f.deps.spawnSync = (...args) => { calls.push(args); return { status: 0 }; };
  f.deps.fs = { ...fs, writeFileSync() { throw new Error('memo save denied'); } };
  assert.throws(() => execution.invokeCompile({ root: f.root }, f.deps), /memo save denied/);
  assert.equal(calls.length, 1);
  assert.deepEqual(fs.readFileSync(marker), before);
});

test('command spawn errors/signals/null status propagate without changing cwd', () => {
  const original = process.cwd();
  for (const result of [{ error: new Error('spawn ENOENT'), status: null },
    { status: null, signal: 'SIGTERM' }, { status: null }, { status: 5 }]) {
    const deps = execution.createDependencies({ spawnSync: () => result });
    assert.throws(() => execution.invokeCommand('fixture.exe', [], original, 'Example stage', deps), error => {
      assert.match(error.message, /Example stage failed/);
      assert.equal(error.exitCode, result.status || 1);
      assert.equal(error.cause, result.error);
      return true;
    });
    assert.equal(process.cwd(), original);
  }
});

test('CTest only: serial, fail if no tests, failure output, regex passed verbatim', t => {
  const f = fixture(t);
  // No CMakeCache/build.ninja needed by this wrapper; CTest reports missing builds.
  const testRegex = '^transport$|日本語 with spaces';
  testing.invokeTest({ root: f.root, testRegex }, f.deps);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].executable, path.join(f.tools, 'ctest.exe'));
  assert.deepEqual(f.calls[0].args, ['--preset', PRESET, '--output-on-failure', '--no-tests=error',
    '--parallel', '1', '--tests-regex', testRegex]);
  assert.equal(f.calls[0].options.cwd, f.native);
  assert.equal(fs.existsSync(path.join(f.binary, '.nair-configure-state.json')), false);
  f.calls.length = 0;
  testing.invokeTest({ root: f.root }, f.deps);
  assert.equal(f.calls[0].args.includes('--tests-regex'), false);
  f.deps.spawnSync = () => ({ status: 8 });
  assert.throws(() => testing.invokeTest({ root: f.root }, f.deps), error => {
    assert.equal(error.exitCode, 8); assert.match(error.message, /run pnpm run native:compile first/); return true;
  });
  fs.unlinkSync(path.join(f.tools, 'ctest.exe'));
  assert.throws(() => testing.invokeTest({ root: f.root }, f.deps), /Required file missing.*ctest/);
});

test('CLI kebab-case, explicit PowerShell aliases, equals, errors, and no NativeOnly mode', () => {
  assert.deepEqual(execution.parseArgs([]), {});
  for (const flag of ['--preset-name', '-PresetName', '--PresetName']) {
    assert.deepEqual(execution.parseArgs([flag, PRESET]), { presetName: PRESET });
  }
  for (const flag of ['--test-regex', '-TestRegex', '--TestRegex']) {
    assert.deepEqual(execution.parseArgs([`${flag}=^a b$`], true), { testRegex: '^a b$' });
  }
  assert.deepEqual(execution.parseArgs(['--test-regex='], true), { testRegex: '' });
  for (const args of [['--preset-name'], ['--preset-name='], ['--preset-name', '--test-regex'],
    ['--test-regex'], ['--NativeOnly'], ['-NativeOnly'], ['--unknown'],
    ['--preset-name', PRESET, '-PresetName', PRESET]]) {
    assert.throws(() => execution.parseArgs(args, true));
  }
  assert.throws(() => execution.parseArgs(['--test-regex', 'a']), /Unknown argument/);
  const messages = [];
  let invoked = false;
  assert.equal(execution.runCli(() => { invoked = true; }, ['--bad'], false, undefined,
    { stderr: { write: text => messages.push(text) } }), 1);
  assert.equal(invoked, false);
  assert.match(messages.join(''), /Unknown argument/);
  assert.equal(execution.runCli(() => {}, []), 0);
});
