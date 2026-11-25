'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { test } = require('node:test');
const manifest = require('../scripts/obs-bridge-setup-inputs.json');
const common = require('../scripts/obs-bridge-setup-common.cjs');
const official = require('../official/setup-obs-official.cjs');
const selectionApi = require('../scripts/obs-bridge-selection.cjs');
const windows = { skip: process.platform !== 'win32' };
function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-portable-setup 日本語 '));
  try { run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
function selectionFixture(directory) {
  const file = path.join(directory, '.local', 'obs-bridge-selection.json');
  const selection = { schemaVersion: 1, owner: 'setup-obs-bridge.cjs', presetName: 'obs-bridge-official',
    binaryDirectory: path.join(directory, 'build-official-30.2.3-ninja'), supplier: 'official', version: '30.2.3' };
  const request = { root: directory, preset: selection.presetName, binaryDirectory: selection.binaryDirectory,
    supplier: selection.supplier, version: selection.version, expectedHash: '' };
  return { file, stage: `${file}.setup-stage`, selection, request };
}
test('Node selection API reports missing selection and prepares without committing or building', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  assert.throws(() => selectionApi.readSelection(directory), /ネイティブ環境が未セットアップ.*pnpm run native:setup/u);
  assert.equal(selectionApi.getSelectionHash(directory), '');
  assert.deepEqual(selectionApi.prepareSelectionWrite(request), { path: file, stage });
  assert.deepEqual(JSON.parse(fs.readFileSync(stage, 'utf8')), selection);
  assert.ok(!fs.existsSync(file));
  assert.ok(!fs.existsSync(selection.binaryDirectory));
  fs.renameSync(stage, file);
  assert.deepEqual(selectionApi.readSelection(directory), selection);
  assert.equal(selectionApi.getSelectionHash(directory), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase());
  assert.ok(!fs.existsSync(stage));
}));

test('Node selection validation rejects malformed and unknown selections without mutation', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  for (const invalid of [null, { schemaVersion: 1 }, { ...selection, owner: 'unknown' },
    { ...selection, supplier: 'unknown' }, { ...selection, schemaVersion: '1' },
    { ...selection, presetName: '../escape' }, { ...selection, binaryDirectory: 'relative' },
    { ...selection, version: '' }, { ...selection, extra: true }, { ...selection, binaryDirectory: directory + '\u0000' }]) {
    assert.throws(() => selectionApi.assertSelection(invalid, file), /Invalid bridge selection/);
    const content = JSON.stringify(invalid);
    fs.writeFileSync(file, content);
    assert.throws(() => selectionApi.readSelection(directory, true), /Invalid bridge selection/);
    assert.throws(() => selectionApi.getSelectionHash(directory), /Invalid bridge selection/);
    assert.throws(() => selectionApi.prepareSelectionWrite(request), /Invalid bridge selection/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.ok(!fs.existsSync(stage));
  }
  fs.writeFileSync(file, '{invalid');
  assert.throws(() => selectionApi.getSelectionHash(directory), /Invalid bridge selection JSON/);
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(selection));
  assert.deepEqual(selectionApi.readSelection(directory), selection);
}));

test('legacy selections remain hashable only for replacement; no reader accepts them', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  for (const obsolete of ['current', 'streamlabs', 'upstream', 'official'].map(supplier => ({ ...selection, owner: 'setup-obs-bridge.ps1', supplier }))
    .concat([{ ...selection, version: 'unsupported' }, { ...selection, presetName: 'other-preset' },
      { ...selection, binaryDirectory: directory }])) {
    const content = JSON.stringify(obsolete);
    fs.writeFileSync(file, content);
    assert.throws(() => selectionApi.readSelection(directory), /Invalid bridge selection|Obsolete or unsupported/);
    // Passing the removed escape hatch cannot restore legacy acceptance.
    assert.throws(() => selectionApi.readSelection(directory, true), /Invalid bridge selection|Obsolete or unsupported/);
    const expectedHash = selectionApi.getSelectionHash(directory);
    assert.throws(() => selectionApi.prepareSelectionWrite({ ...request, expectedHash: 'old-hash' }), /selection changed/);
    if (obsolete.supplier !== 'official' || obsolete.version !== '30.2.3' || obsolete.presetName !== selection.presetName || obsolete.binaryDirectory !== selection.binaryDirectory) {
      assert.throws(() => selectionApi.prepareSelectionWrite({ ...request, expectedHash,
        supplier: obsolete.supplier, version: obsolete.version, preset: obsolete.presetName,
        binaryDirectory: obsolete.binaryDirectory }), /Obsolete or unsupported/);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.ok(!fs.existsSync(stage));
    selectionApi.prepareSelectionWrite({ ...request, expectedHash });
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.deepEqual(JSON.parse(fs.readFileSync(stage, 'utf8')), selection);
    fs.unlinkSync(stage);
  }
}));

test('Node prepare preserves an unknown stage and cleans only its own stage after failures', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(selection));
  const original = fs.readFileSync(file);
  const expectedHash = selectionApi.getSelectionHash(directory);
  fs.writeFileSync(stage, 'unknown owner');
  assert.throws(() => selectionApi.prepareSelectionWrite({ ...request, expectedHash }), /Unowned selection staging file/);
  assert.equal(fs.readFileSync(stage, 'utf8'), 'unknown owner');
  assert.deepEqual(fs.readFileSync(file), original);
  fs.unlinkSync(stage);
  const write = fs.writeFileSync;
  // Inject only the owned descriptor write, restoring the shared fs method immediately.
  for (const failure of ['write', 'hash-change']) {
    try {
      fs.writeFileSync = function (target, ...args) {
        if (typeof target === 'number') {
          if (failure === 'write') throw new Error('selection write fixture failure');
          write.call(fs, file, JSON.stringify({ ...selection, version: 'changed' }));
        }
        return write.call(fs, target, ...args);
      };
      assert.throws(() => selectionApi.prepareSelectionWrite({ ...request, expectedHash }),
        failure === 'write' ? /selection write fixture failure/ : /selection changed/);
    } finally { fs.writeFileSync = write; }
    assert.ok(!fs.existsSync(stage));
    if (failure === 'write') assert.deepEqual(fs.readFileSync(file), original);
    else assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 'changed');
  }
}));

test('Node selection refuses Windows junction ancestors, destination and staging junctions', windows, () => fixture(directory => {
  const target = path.join(directory, 'target');
  const linked = path.join(directory, 'linked');
  fs.mkdirSync(target);
  fs.symlinkSync(target, linked, 'junction');
  try {
    const { request } = selectionFixture(linked);
    assert.throws(() => selectionApi.readSelection(linked), /Refusing reparse point/);
    assert.throws(() => selectionApi.getSelectionHash(linked), /Refusing reparse point/);
    assert.throws(() => selectionApi.prepareSelectionWrite(request), /Refusing reparse point/);
    assert.throws(() => selectionApi.writeSelection(request), /Refusing reparse point/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally { fs.unlinkSync(linked); }
  const { file, stage, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(path.join(target, 'keep'), 'preserved');
  fs.symlinkSync(target, stage, 'junction');
  try {
    assert.throws(() => selectionApi.prepareSelectionWrite(request), /Refusing reparse point/);
    assert.throws(() => selectionApi.writeSelection(request), /Refusing reparse point/);
    assert.ok(fs.lstatSync(stage).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(target, 'keep'), 'utf8'), 'preserved');
    assert.ok(!fs.existsSync(file));
  } finally { fs.unlinkSync(stage); }
  fs.symlinkSync(target, file, 'junction');
  try {
    assert.throws(() => selectionApi.readSelection(directory), /Refusing reparse point/);
    assert.throws(() => selectionApi.getSelectionHash(directory), /Refusing reparse point/);
    assert.throws(() => selectionApi.prepareSelectionWrite(request), /Refusing reparse point/);
    assert.throws(() => selectionApi.writeSelection(request), /Refusing reparse point/);
    assert.ok(fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(target, 'keep'), 'utf8'), 'preserved');
    assert.ok(!fs.existsSync(stage));
  } finally { fs.unlinkSync(file); }
}));

test('shared setup manifest pins only the consumed JSON and Node SDK contracts', () => {
  assert.equal(manifest.json.sha256, 'bac28658a4c9410faa55960a70c1ac541e8a51bbaae57dc395e23ca5abd3159a');
  assert.equal(manifest.json.bytes, 982475);
  assert.match(manifest.json.url, /\/aa0e847e5b57a00696bdcb6a834b927231b81613\//);
  for (const input of [manifest.json]) {
    assert.match(input.url, /^https:\/\//);
    assert.match(input.sha256, /^[a-f0-9]{64}$/);
    assert.ok(input.bytes > 0);
  }
  assert.equal(manifest.node.sdkVersion, '24.22.1');
  assert.deepEqual(manifest.node.supportedMajors, [24, 26]);
});

test('base preset remains official, test-enabled and Ninja', () => {
  const presets = require('../CMakePresets.json');
  assert.deepEqual(presets.configurePresets.map(preset => preset.name), ['obs-bridge-official-base']);
  assert.equal(presets.configurePresets[0].cacheVariables.OBS_USE_OFFICIAL_RUNTIME, 'ON');
  assert.equal(presets.configurePresets[0].cacheVariables.BUILD_TESTING, 'ON');
  assert.equal(presets.configurePresets[0].cacheVariables.ELECTRON_EXECUTABLE,
    // CMake expands this variable, not JavaScript.
    // eslint-disable-next-line no-template-curly-in-string
    '${sourceDir}/../../node_modules/electron/dist/electron.exe');
  assert.equal(presets.configurePresets[0].generator, 'Ninja');
});

function patch(object, name, replacement, run) {
  const original = object[name];
  object[name] = replacement(original);
  try { run(); } finally { object[name] = original; }
}
function mockCommands(invoke, run) {
  // Only a fresh common module captures the fake runner; restore module identity
  // and shared globals in finally. No curl/tar/toolchain process is executed.
  const file = require.resolve('../scripts/obs-bridge-setup-common.cjs');
  const cached = require.cache[file];
  patch(childProcess, 'execFileSync', () => invoke, () => {
    delete require.cache[file];
    try { run(require(file)); } finally { require.cache[file] = cached; }
  });
}

test('atomic selection creates and replaces via one rename, never building or falling back', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  assert.equal(typeof selectionApi.writeSelection, 'function', 'Parent must provide atomic Node writeSelection');
  for (const existing of [false, true]) {
    const expectedHash = selectionApi.getSelectionHash(directory);
    assert.equal(fs.existsSync(file), existing);
    const calls = [];
    patch(fs, 'renameSync', rename => function (source, destination) {
      calls.push([source, destination]);
      assert.deepEqual([source, destination], [stage, file]);
      assert.equal(selectionApi.getSelectionHash(directory), expectedHash);
      assert.equal(JSON.parse(fs.readFileSync(stage, 'utf8')).supplier, 'official');
      return rename.call(fs, source, destination);
    }, () => selectionApi.writeSelection({ ...request, expectedHash: expectedHash.toLowerCase() }));
    assert.deepEqual(calls, [[stage, file]]);
    const actual = selectionApi.readSelection(directory);
    for (const [key, value] of Object.entries(selection)) assert.deepEqual(actual[key], value, key);
    assert.ok(!fs.existsSync(stage));
    assert.ok(!fs.existsSync(selection.binaryDirectory));
  }
}));

test('atomic rename failure preserves prior selection and cleans only owned staging', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  for (const existing of [false, true]) {
    if (existing) fs.writeFileSync(file, JSON.stringify(selection));
    const original = existing ? fs.readFileSync(file) : null;
    const expectedHash = selectionApi.getSelectionHash(directory);
    const failure = Object.assign(new Error('selection rename fixture failure'), { code: 'EACCES' });
    let calls = 0;
    patch(fs, 'unlinkSync', unlink => function (target) {
      assert.equal(target, stage, 'Never delete the destination for replacement');
      return unlink.call(fs, target);
    }, () => patch(fs, 'copyFileSync', () => () => assert.fail('No copy fallback'), () => {
      patch(fs, 'renameSync', () => function (source, destination) {
        calls++;
        assert.deepEqual([source, destination], [stage, file]);
        throw failure;
      }, () => assert.throws(() => selectionApi.writeSelection({ ...request, expectedHash }), error => error === failure));
    }));
    assert.equal(calls, 1, 'No retry');
    assert.equal(fs.existsSync(file), existing);
    if (existing) assert.deepEqual(fs.readFileSync(file), original);
    assert.ok(!fs.existsSync(stage));
  }
}));

test('atomic selection rejects foreign stages, malformed selections and stale hashes without mutation', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  for (const content of ['{invalid', JSON.stringify({ ...selection, supplier: 'unknown' })]) {
    fs.writeFileSync(file, content);
    assert.throws(() => selectionApi.writeSelection(request), /Invalid bridge selection/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    assert.ok(!fs.existsSync(stage));
  }
  for (const supplier of ['current', 'streamlabs', 'upstream', 'official']) {
    const content = JSON.stringify({ ...selection, supplier, version: 'obsolete' });
    fs.writeFileSync(file, content);
    const expectedHash = selectionApi.getSelectionHash(directory);
    assert.throws(() => selectionApi.writeSelection({ ...request, expectedHash: 'stale' }), /selection changed/);
    assert.throws(() => selectionApi.writeSelection({ ...request, supplier, version: 'obsolete', expectedHash }), /Obsolete or unsupported/);
    fs.writeFileSync(stage, 'foreign');
    assert.throws(() => selectionApi.writeSelection({ ...request, expectedHash }), /Unowned selection staging file/);
    assert.equal(fs.readFileSync(stage, 'utf8'), 'foreign');
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    fs.unlinkSync(stage);
    selectionApi.writeSelection({ ...request, expectedHash });
    assert.equal(selectionApi.readSelection(directory).supplier, 'official');
    assert.ok(!fs.existsSync(stage));
  }
}));

test('atomic selection rechecks concurrent changes and cleans its own descriptor-write failure', () => fixture(directory => {
  const { file, stage, selection, request } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  for (const failure of ['write', 'hash-change']) {
    fs.writeFileSync(file, JSON.stringify(selection));
    const original = fs.readFileSync(file);
    const expectedHash = selectionApi.getSelectionHash(directory);
    patch(fs, 'writeFileSync', write => function (target, ...args) {
      if (typeof target === 'number') {
        if (failure === 'write') throw new Error('selection write fixture failure');
        write.call(fs, file, JSON.stringify({ ...selection, version: 'changed' }));
      }
      return write.call(fs, target, ...args);
    }, () => assert.throws(() => selectionApi.writeSelection({ ...request, expectedHash }),
      failure === 'write' ? /selection write fixture failure/ : /selection changed/));
    assert.ok(!fs.existsSync(stage));
    if (failure === 'write') assert.deepEqual(fs.readFileSync(file), original);
    else assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 'changed');
  }
}));

test('setup failure preserves obsolete selection; successful setup alone commits the captured hash', () => fixture(directory => {
  const setup = require('../scripts/setup-obs-bridge.cjs');
  const { file, stage, selection } = selectionFixture(directory);
  fs.mkdirSync(path.dirname(file));
  const original = JSON.stringify({ ...selection, owner: 'setup-obs-bridge.ps1', supplier: 'streamlabs', version: 'obsolete' });
  fs.writeFileSync(file, original);
  const expectedHash = selectionApi.getSelectionHash(directory);
  const ready = { presetName: selection.presetName, binaryDirectory: selection.binaryDirectory,
    supplier: selection.supplier, version: selection.version };
  let writes = 0;
  const writeSelection = request => {
    writes++;
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.equal(request.expectedHash, expectedHash);
    selectionApi.writeSelection(request);
  };
  assert.throws(() => setup.invokeSetup({ root: directory }, {
    setup: () => { throw new Error('official fixture failure'); }, writeSelection,
  }), /official fixture failure/);
  assert.equal(writes, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.throws(() => selectionApi.readSelection(directory), /Invalid bridge selection/);
  patch(console, 'log', () => () => {}, () => {
    assert.deepEqual(setup.invokeSetup({ root: directory }, { setup: () => ready, writeSelection }), ready);
  });
  assert.equal(writes, 1);
  assert.equal(selectionApi.readSelection(directory).supplier, 'official');
  assert.ok(!fs.existsSync(stage));
  assert.ok(!fs.existsSync(selection.binaryDirectory));
}));

test('cached download hash and size failures never acquire or rewrite evidence', () => fixture(directory => {
  const bytes = Buffer.from('verified fixture');
  const file = path.join(directory, 'fixture.zip');
  fs.writeFileSync(file, bytes);
  const spec = { file: 'fixture.zip', sha256: common.hash(bytes), bytes: bytes.length, url: 'https://invalid.example/never' };
  mockCommands(() => assert.fail('Must not acquire'), api => {
    assert.equal(api.download(spec, directory, { offline: true }), file);
    assert.throws(() => api.download({ ...spec, sha256: '0'.repeat(64) }, directory), /pin mismatch/);
    assert.throws(() => api.assertDownload(file, spec.sha256, bytes.length + 1), /pin mismatch/);
    assert.deepEqual(fs.readFileSync(file), bytes);
  });
}));

test('corrupt acquisition never promotes and preserves partial evidence under Node policy', () => fixture(directory => {
  const calls = [];
  mockCommands((executable, args, options) => {
    calls.push(executable);
    assert.equal(executable, 'curl.exe');
    assert.equal(options.shell, false);
    fs.writeFileSync(args[args.indexOf('--output') + 1], 'bad');
    return '';
  }, api => {
    const spec = { file: 'bad.zip', sha256: '0'.repeat(64), bytes: 3, url: 'https://invalid.example/mock' };
    assert.throws(() => api.download(spec, directory), /pin mismatch/);
    assert.ok(!fs.existsSync(path.join(directory, 'bad.zip')));
    assert.equal(fs.readFileSync(path.join(directory, 'bad.zip.download'), 'utf8'), 'bad');
    assert.throws(() => api.download(spec, directory), /Incomplete download preserved/);
    assert.deepEqual(calls, ['curl.exe']);
  });
}));

test('Node checksum uniquely names the x64 SDK before acquisition', () => fixture(directory => {
  const version = manifest.node.sdkVersion;
  const sums = path.join(directory, `node-${version}-SHASUMS256.txt`);
  mockCommands(() => assert.fail('Invalid checksum must not acquire'), api => {
    for (const text of [`${'a'.repeat(64)}  win-arm64/node.lib\n`,
      `${'a'.repeat(64)}  win-x64/node.lib\n${'b'.repeat(64)}  win-x64/node.lib\n`]) {
      fs.writeFileSync(sums, text);
      fs.writeFileSync(`${sums}.receipt.json`, JSON.stringify({ bytes: Buffer.byteLength(text), sha256: common.hash(Buffer.from(text)),
        url: `https://nodejs.org/dist/v${version}/SHASUMS256.txt` }));
      assert.throws(() => api.nodeDownload(version, 'win-x64/node.lib', directory, 'https://nodejs.org/dist', { offline: true }), /Missing\/ambiguous Node checksum/);
      assert.equal(fs.readFileSync(sums, 'utf8'), text);
    }
  });
}));

test('directory promotion preserves dotfiles and refuses merging an existing destination', () => fixture(directory => {
  const stage = path.join(directory, 'source.stage');
  const destination = path.join(directory, 'source');
  fs.mkdirSync(path.join(stage, '.git'), { recursive: true });
  fs.writeFileSync(path.join(stage, '.git', 'config'), 'git fixture');
  common.move(stage, destination);
  assert.equal(fs.readFileSync(path.join(destination, '.git', 'config'), 'utf8'), 'git fixture');
  assert.ok(!fs.existsSync(stage));
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'user-file'), 'keep');
  assert.throws(() => common.move(stage, destination), /Existing destination/);
  assert.equal(fs.readFileSync(path.join(stage, 'user-file'), 'utf8'), 'keep');
}));

test('missing component and orphan receipts fail without recreation', () => fixture(directory => {
  const component = common.component(directory, 'sdk', stage => fs.writeFileSync(path.join(stage, 'obs.h'), 'header'));
  fs.unlinkSync(`${component}.receipt.json`);
  assert.throws(() => common.component(directory, 'sdk', () => assert.fail('Must not recreate')), /ENOENT/);
  assert.equal(fs.readFileSync(path.join(component, 'obs.h'), 'utf8'), 'header');
  fs.writeFileSync(path.join(directory, 'orphan.receipt.json'), '[]');
  assert.throws(() => common.component(directory, 'orphan', () => assert.fail('Must not recreate')), /Incomplete component/);
}));

test('setup-only preset takeover preserves unrelated fields and accepts known historical owners', () => fixture(directory => {
  const file = path.join(directory, 'presets.json');
  for (const generation of ['legacy', 'node']) {
    const vendor = {};
    for (const name of ['bridge', 'official']) {
      vendor[`n-air-app/obs-${name}-setup/1`] = { owner: `setup-obs-${name}.${generation === 'node' ? 'cjs' : 'ps1'}`,
        ...(generation === 'node' ? { generation: 'node-v1', generator: `setup-obs-${name}.cjs` } : {}) };
    }
    const document = { version: 6, configurePresets: [{ name: 'user', cacheVariables: { KEEP: 'yes' } }, { name: 'obs-bridge-official', vendor }],
      buildPresets: [{ name: 'user-build', configurePreset: 'user' }], testPresets: [{ name: 'user-test', configurePreset: 'user' }],
      vendor: { 'example/test/1': { untouched: true } } };
    const original = JSON.stringify(document);
    fs.writeFileSync(file, original);
    assert.deepEqual(official.presetDocument(file, 'obs-bridge-official'), document);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
  for (const document of [{ version: 2 }, { version: 11 }, { version: 3, configurePresets: {} },
    { version: 3, configurePresets: [{ name: 'obs-bridge-official' }] },
    { version: 3, configurePresets: [{ name: 'obs-bridge-official', vendor: {
      'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1' },
      'n-air-app/obs-official-setup/1': { owner: 'setup-obs-official.cjs', generation: 'node-v1', generator: 'setup-obs-official.cjs' },
    } }] }]) {
    const original = JSON.stringify(document);
    fs.writeFileSync(file, original);
    assert.throws(() => official.presetDocument(file, 'obs-bridge-official'), /Incompatible|user-owned/);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
}));

test('legacy preset replacement requires independent trees without modifying the historical document', () => fixture(directory => {
  const inputs = path.join(directory, 'old-inputs');
  const binary = path.join(directory, 'old-build');
  const document = { configurePresets: [{ name: 'obs-bridge-official', binaryDir: binary,
    vendor: { 'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1', inputsDirectory: inputs } } }] };
  const original = JSON.stringify(document);
  const freshInputs = path.join(directory, 'new-inputs');
  const freshBinary = path.join(directory, 'new-build');
  official.assertIndependentLegacyTrees(document, 'obs-bridge-official', directory, freshInputs, freshBinary);
  for (const old of [inputs, binary, path.join(inputs, 'nested'), path.join(binary, 'nested')]) {
    assert.throws(() => official.assertIndependentLegacyTrees(document, 'obs-bridge-official', directory, old, freshBinary), /overlap/);
    assert.throws(() => official.assertIndependentLegacyTrees(document, 'obs-bridge-official', directory, freshInputs, old), /overlap/);
  }
  assert.equal(JSON.stringify(document), original);
  delete document.configurePresets[0].binaryDir;
  assert.throws(() => official.assertIndependentLegacyTrees(document, 'obs-bridge-official', directory, freshInputs, freshBinary), /paths are missing/);
}));

test('tar traversal, links, duplicates and file/parent overlaps fail before extraction', windows, () => fixture(directory => {
  for (const [names, types] of [['../outside.txt\n', '- regular\n'], ['link\n', 'l symlink\n'],
    ['a\nA\n', '- regular\n- regular\n'], ['a\na/b\n', '- regular\n- regular\n'],
    ['a:stream\n', '- regular\n'], ['CON.dll\n', '- regular\n']]) {
    const calls = [];
    mockCommands((executable, args, options) => {
      assert.equal(executable, path.join(process.env.SystemRoot, 'System32', 'tar.exe'));
      assert.equal(options.shell, false);
      calls.push(args[0]);
      assert.ok(['-tf', '-tvf'].includes(args[0]), 'Extraction must not run');
      return args[0] === '-tf' ? names : types;
    }, api => assert.throws(() => api.extract('mock.tar.gz', directory), /Unsafe|Duplicate|overlap/));
    assert.deepEqual(calls, ['-tf', '-tvf']);
    assert.deepEqual(fs.readdirSync(directory), []);
  }
}));

test('pinned toolchain, safe CMake paths and numeric minimum versions remain enforced', () => {
  const pins = require('../official/obs-official-inputs.json');
  assert.deepEqual(pins.toolchain, { visualStudioMajor: 18, msvcVersion: '14.44.35207',
    windowsSdkVersion: '10.0.26100.0', minimumCmakeVersion: '4.1.0' });
  assert.equal(pins.releaseReady, false);
  assert.equal(common.cmakePath('C:\\日本語 空白\\sdk'), 'C:/日本語 空白/sdk');
  for (const value of ['a\nb', 'a\rb', 'a;b', 'a"b', 'a$b']) assert.throws(() => common.cmakePath(value), /Unsafe CMake path/);
  for (const [actual, minimum, expected] of [['4.1.0', '4.1.0', true], ['4.10.0', '4.2.0', true],
    ['4.0.9', '4.1.0', false], ['24.13.99', '24.14.0', false]]) assert.equal(common.versionAtLeast(actual, minimum), expected);
});

test('interrupted source transactions preserve checkout, stage and receipt before git/acquisition', () => fixture(directory => {
  const pins = require('../official/obs-official-inputs.json');
  const source = path.join(directory, 'obs-source');
  const stage = `${source}.stage`;
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'evidence'), 'preserved');
  const options = { root: directory, inputsDirectory: directory, pins, offline: true };
  assert.throws(() => official.sourceTree(options), /Partial official source preserved/);
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'evidence'), 'preserved');
  assert.throws(() => official.sourceTree(options), /ENOENT/);
  for (const item of [source, stage]) assert.equal(fs.readFileSync(path.join(item, 'evidence'), 'utf8'), 'preserved');
  const receipt = { ...pins.source, commit: 'wrong' };
  fs.writeFileSync(`${source}.receipt.json`, JSON.stringify(receipt));
  assert.throws(() => official.sourceTree(options), /SDK source acquisition receipt mismatch/);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${source}.receipt.json`)), receipt);
}));

test('OBS rejects unsafe acquired metadata before persisting submodule config or receipts', () => fixture(directory => {
  const pins = require('../official/obs-official-inputs.json');
  for (const [name, acquire] of [['obs-source', official.sourceTree]]) {
    const inputs = path.join(directory, name);
    fs.mkdirSync(inputs);
    const stage = path.join(inputs, `${name}.stage`);
    const calls = [];
    patch(common, 'git', () => (_cwd, args) => {
      calls.push(args);
      if (args.includes('clone')) {
        assert.ok(args.includes('--config=core.symlinks=false'));
        fs.mkdirSync(path.join(stage, '.git'), { recursive: true });
        fs.writeFileSync(path.join(stage, '.git/config'), '[core]\n');
      }
      if (args.includes('update')) {
        assert.ok(args.includes('core.symlinks=false'));
        fs.mkdirSync(path.join(stage, 'module'));
        fs.writeFileSync(path.join(stage, 'module/.git'), `gitdir: ${path.join(directory, 'external.git')}\n`);
      }
      return '';
    }, () => assert.throws(() => acquire({ root: directory, inputsDirectory: inputs, pins, offline: false }), /outside owned source/));
    assert.ok(!calls.some(args => args.includes('git config --local core.symlinks false')));
    assert.ok(fs.existsSync(stage));
    assert.ok(!fs.existsSync(path.join(inputs, name)));
    assert.ok(!fs.existsSync(path.join(inputs, `${name}.receipt.json`)));
  }
}));

test('independent Spout SDK acquisition rejects unsafe metadata before persisting recursive config or receipts', () => fixture(directory => {
  const modulePath = require.resolve('../plugins/common/plugin-source-common.cjs');
  const cached = require.cache[modulePath];
  const name = 'spout-sdk';
  const stage = path.join(directory, `${name}.stage`);
  const calls = [];
  patch(childProcess, 'execFileSync', () => (_program, args) => {
    calls.push(args);
    if (args[0] === 'init') {
      fs.mkdirSync(path.join(stage, '.git'), { recursive: true });
      fs.writeFileSync(path.join(stage, '.git/config'), '[core]\n');
    }
    if (args.includes('update')) {
      assert.ok(args.includes('core.symlinks=false'));
      fs.mkdirSync(path.join(stage, 'module'));
      fs.writeFileSync(path.join(stage, 'module/.git'), `gitdir: ${path.join(directory, 'external.git')}\n`);
    }
    return '';
  }, () => {
    delete require.cache[modulePath];
    try {
      const source = require(modulePath);
      assert.throws(() => source.acquire(directory, name, { repository: 'fixture', revision: 'fixture' }), /outside owned source/);
      assert.ok(!calls.some(args => args.includes('git config --local core.symlinks false')));
      assert.ok(fs.existsSync(stage));
      assert.ok(!fs.existsSync(path.join(directory, name)));
      assert.ok(!fs.existsSync(path.join(directory, `${name}.receipt.json`)));
    } finally {
      delete require.cache[modulePath];
      if (cached) require.cache[modulePath] = cached;
    }
  });
}));

function gitAcquisitionFixture(directory) {
  const globalConfig = path.join(directory, 'gitconfig');
  fs.writeFileSync(globalConfig, '[core]\n\tsymlinks = true\n\tautocrlf = false\n[protocol "file"]\n\tallow = always\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '0',
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  for (const key of ['GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
    'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  const exec = childProcess.execFileSync;
  const git = (cwd, args, input) => exec('git.exe', ['-C', cwd, ...args],
    { encoding: 'utf8', env, input, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }).replace(/\r?\n$/, '');
  const create = (name, modules = []) => {
    const repository = path.join(directory, name);
    fs.mkdirSync(repository);
    git(repository, ['init', '--quiet']);
    git(repository, ['config', '--local', 'core.symlinks', 'false']);
    fs.writeFileSync(path.join(repository, 'target'), 'fixture target\n');
    fs.writeFileSync(path.join(repository, 'CMakePresets.json'), JSON.stringify({ configurePresets: [
      { name: 'windows-x64', generator: 'Visual Studio 17 2022' },
    ] }));
    git(repository, ['add', '.']);
    const blob = git(repository, ['hash-object', '-w', '--stdin'], '../../target');
    git(repository, ['update-index', '--add', '--cacheinfo', `120000,${blob},.github/scripts/build-macos`]);
    git(repository, ['checkout-index', '-a', '-f']);
    for (const [name, source] of modules) git(repository, ['-c', 'core.symlinks=false', 'submodule', 'add', source, name]);
    git(repository, ['commit', '--quiet', '-m', 'fixture']);
    git(repository, ['tag', 'fixture']);
    return { repository, commit: git(repository, ['rev-parse', 'HEAD']), tag: 'fixture' };
  };
  const leaf = create('leaf');
  const middle = create('middle', [['nested', leaf.repository]]);
  const parent = create('parent', [['module', middle.repository], ['other', middle.repository]]);
  return { git, parent, middle };
}
function assertPlainGitLinks(git, source, modules) {
  common.assertTree(source);
  common.assertGitMetadata(source);
  for (const relative of ['', ...modules]) {
    const checkout = path.join(source, relative);
    const file = path.join(checkout, '.github/scripts/build-macos');
    assert.ok(fs.lstatSync(file).isFile());
    assert.ok(!fs.lstatSync(file).isSymbolicLink());
    assert.equal(fs.readFileSync(file, 'utf8'), '../../target');
    assert.match(git(checkout, ['ls-files', '--stage', '.github/scripts/build-macos']), /^120000 /);
    assert.equal(git(checkout, ['config', '--local', '--get', 'core.symlinks']), 'false');
    assert.equal(git(checkout, ['status', '--porcelain', '--untracked-files=all', '--ignored']), '');
  }
}
test('fresh OBS acquisition keeps mode 120000 plain and recursive Git clean despite ambient symlinks', windows, () => fixture(directory => {
  const { git, parent } = gitAcquisitionFixture(directory);
  const inputs = path.join(directory, 'inputs');
  fs.mkdirSync(inputs);
  const options = { root: directory, inputsDirectory: inputs, pins: { source: parent }, offline: false };
  patch(common, 'git', () => git, () => {
    const source = official.sourceTree(options);
    assertPlainGitLinks(git, source, ['module', 'module/nested', 'other', 'other/nested']);
    const receipt = fs.readFileSync(`${source}.receipt.json`);
    const config = fs.readFileSync(path.join(source, '.git/config'));
    // Reuse validates only; it must not normalize old local configuration.
    git(source, ['config', '--local', '--replace-all', 'core.symlinks', 'true']);
    const changed = fs.readFileSync(path.join(source, '.git/config'));
    assert.notDeepEqual(changed, config);
    assert.throws(() => official.sourceTree({ ...options, offline: true }), /recursive clean mismatch/);
    assert.deepEqual(fs.readFileSync(path.join(source, '.git/config')), changed);
    assert.deepEqual(fs.readFileSync(`${source}.receipt.json`), receipt);
    const link = path.join(source, 'unexpected-link');
    fs.symlinkSync(directory, link, 'junction');
    try {
      assert.throws(() => official.sourceTree(options), /reparse|link/i);
      assert.deepEqual(fs.readFileSync(`${source}.receipt.json`), receipt);
      assert.deepEqual(fs.readFileSync(path.join(source, '.git/config')), changed);
    } finally { fs.unlinkSync(link); }
  });
}));

test('independent SDK init persists plain Git links and recursive submodule configuration', windows, () => fixture(directory => {
  const { git, middle } = gitAcquisitionFixture(directory);
  const spec = { repository: middle.repository, revision: middle.commit };
  const inputs = path.join(directory, 'inputs');
  fs.mkdirSync(inputs);
  const modulePath = require.resolve('../plugins/common/plugin-source-common.cjs');
  const cached = require.cache[modulePath];
  patch(childProcess, 'execFileSync', exec => (program, args, options) => {
    if (program !== 'git.exe') return exec(program, args, options);
    return args[0] === '-C' ? git(args[1], args.slice(2)) : git(directory, args);
  }, () => {
    delete require.cache[modulePath];
    try {
      const api = require(modulePath);
      api.acquire(inputs, 'spout-sdk', spec);
      assertPlainGitLinks(git, path.join(inputs, 'spout-sdk'), ['nested']);
      api.verifyCheckout(path.join(inputs, 'spout-sdk'), spec);
      const before = common.inventory(inputs);
      api.acquire(inputs, 'spout-sdk', spec);
      assert.deepEqual(common.inventory(inputs), before);
    } finally {
      delete require.cache[modulePath];
      if (cached) require.cache[modulePath] = cached;
    }
  });
}));

test('preview acquisition ignores historical cache bytes and never downloads preview assets', () => fixture(directory => {
  const preview = require('../official/obs-upstream-preview-inputs.json');
  const inputs = path.join(directory, 'inputs');
  const cache = path.join(inputs, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  for (const spec of preview.files) fs.writeFileSync(path.join(cache, spec.file), 'historical bytes');
  const before = common.inventory(cache);
  const downloads = [];
  const plugins = require('../plugins/obs-bridge-plugins');
  patch(plugins, 'downloadSpecs', () => () => [], () => {
    patch(common, 'download', () => (spec, actualCache, options) => {
      assert.equal(actualCache, cache);
      assert.equal(options.offline, true);
      assert.ok(!preview.files.some(file => file.file === spec.file));
      downloads.push(spec.file);
    }, () => official.prepareCache({ root: directory, inputsDirectory: inputs,
      pins: { runtime: { file: 'runtime.zip' }, dependencies: { prebuilt: { file: 'prebuilt.zip' }, qt6: { file: 'qt6.zip' } } },
      shared: { json: { file: 'json.hpp' }, node: { sdkVersion: '24.22.1' } },
      preview, rtvc: { inputIdentity: { downloads: [] } }, offline: true }));
  });
  assert.deepEqual(downloads, ['runtime.zip', 'prebuilt.zip', 'qt6.zip', 'json.hpp']);
  assert.deepEqual(common.inventory(cache), before);
}));

test('repository preview resources copy offline, reject tampering and preserve existing receipts', () => fixture(directory => {
  const preview = require('../official/obs-upstream-preview-inputs.json');
  const inputs = path.join(directory, 'inputs');
  fs.mkdirSync(inputs);
  const sourceRoot = path.join(directory, 'native/obs-bridge/official/preview-resources');
  fs.mkdirSync(sourceRoot, { recursive: true });
  const realRoot = path.resolve(__dirname, '../../..');
  for (const spec of preview.files) fs.copyFileSync(path.join(realRoot, 'native/obs-bridge/official/preview-resources', spec.destination), path.join(sourceRoot, spec.destination));
  patch(common, 'download', () => () => { throw new Error('Unexpected preview download'); }, () => {
    const target = official.previewResources(directory, inputs, preview);
    for (const spec of preview.files) common.assertDownload(path.join(target, spec.destination), spec.sha256, spec.bytes);
    const before = common.inventory(inputs);
    official.previewResources(directory, inputs, preview);
    assert.deepEqual(common.inventory(inputs), before);
    const file = preview.files[0].destination;
    fs.writeFileSync(path.join(sourceRoot, file), 'tampered');
    assert.throws(() => official.previewResources(directory, inputs, preview), /pin mismatch/i);
    fs.unlinkSync(path.join(sourceRoot, file));
    assert.throws(() => official.previewResources(directory, inputs, preview), { code: 'ENOENT' });
    assert.throws(() => official.previewResources(directory, inputs, { ...preview,
      files: [{ ...preview.files[0], destination: '../outside.png' }] }), /unsafe/i);
    assert.deepEqual(common.inventory(inputs), before);
    assert.equal(fs.existsSync(path.join(target, file)), true);
  });
}));

test('verified runtime helper diagnostics do not contaminate the returned path', () => fixture(directory => {
  const verifier = require('../official/obs-bridge-official');
  const runtime = path.join(directory, 'official-runtime');
  const bin = path.join(runtime, 'bin', '64bit');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'spout-provenance.json'), JSON.stringify({ schema: 3 }));
  fs.writeFileSync(path.join(bin, 'plugins-provenance.json'), '{}');
  const logs = [];
  patch(console, 'log', () => message => logs.push(message), () => {
    patch(verifier, 'verifyOfficialRuntime', () => (inputs, actual, options) => {
      assert.equal(inputs, directory);
      assert.equal(actual, runtime);
      assert.deepEqual(options, { prepared: true });
      console.log('helper diagnostic');
      return 'not a runtime path';
    }, () => assert.equal(official.runtimeStage({ inputsDirectory: directory, binaryDirectory: directory }), runtime));
  });
  assert.deepEqual(logs, ['helper diagnostic']);
}));

test('old runtime verification failure preserves every byte and creates no migration stage or backup', () => fixture(directory => {
  const verifier = require('../official/obs-bridge-official');
  const runtime = path.join(directory, 'official-runtime');
  fs.mkdirSync(runtime);
  fs.writeFileSync(path.join(runtime, 'historical-evidence'), 'immutable old runtime');
  const before = common.inventory(runtime);
  let calls = 0;
  patch(verifier, 'verifyOfficialRuntime', () => (inputs, actual, options) => {
    calls++;
    assert.equal(inputs, directory); assert.equal(actual, runtime);
    assert.deepEqual(options, { prepared: true });
    throw new Error('Node setup ownership mismatch');
  }, () => assert.throws(() => official.runtimeStage({ inputsDirectory: directory, binaryDirectory: directory }), /ownership mismatch/));
  assert.equal(calls, 1);
  assert.deepEqual(common.inventory(runtime), before);
  assert.deepEqual(fs.readdirSync(directory), ['official-runtime']);
}));

test('new runtime stages once and promotes only after current prepared verification', () => fixture(directory => {
  const verifier = require('../official/obs-bridge-official');
  const pluginDeploy = require('../plugins/obs-bridge-plugins');
  const runtime = path.join(directory, 'official-runtime');
  const stage = `${runtime}.stage`;
  const calls = [];
  patch(verifier, 'prepareOfficialRuntime', () => (inputs, actual, deploy) => {
    assert.equal(inputs, directory);
    calls.push(actual);
    fs.writeFileSync(path.join(actual, 'fixture'), 'new runtime');
    deploy();
    assert.equal(fs.readFileSync(path.join(actual, 'fixture'), 'utf8'), 'new runtime');
  }, () => patch(pluginDeploy, 'deploy', () => request => {
    assert.deepEqual(request, { inputsDirectory: directory, outputDir: path.join(stage, 'bin', '64bit') });
  }, () => assert.equal(official.runtimeStage({ inputsDirectory: directory, binaryDirectory: directory }), runtime)));
  assert.deepEqual(calls, [stage]);
  assert.ok(!fs.existsSync(stage));
  assert.deepEqual(fs.readdirSync(directory), ['official-runtime']);
}));

test('failed new runtime preparation preserves stage evidence without promoting or retrying', () => fixture(directory => {
  const verifier = require('../official/obs-bridge-official');
  const runtime = path.join(directory, 'official-runtime');
  const stage = `${runtime}.stage`;
  patch(verifier, 'prepareOfficialRuntime', () => (inputs, actual) => {
    assert.equal(inputs, directory); assert.equal(actual, stage);
    fs.writeFileSync(path.join(stage, 'evidence'), 'failed preparation');
    throw new Error('prepare failed');
  }, () => assert.throws(() => official.runtimeStage({ inputsDirectory: directory, binaryDirectory: directory }), /prepare failed/));
  assert.ok(!fs.existsSync(runtime));
  assert.equal(fs.readFileSync(path.join(stage, 'evidence'), 'utf8'), 'failed preparation');
  assert.throws(() => official.runtimeStage({ inputsDirectory: directory, binaryDirectory: directory }), /Incomplete runtime transaction preserved/);
}));

// These offline Node suites replace legacy setup/execution fixtures, including
// ZIP/CRC, paths, inventories, recipes, preset transactions, Node guards,
// toolchain ownership, configure memo/nvm invalidation and serial CTest failures.
require('../scripts/native-setup.test.cjs');
require('../scripts/native-execution.test.cjs');
require('../scripts/node-runtime-policy.test.cjs');
