const { assertSignerOnlyDifference, normalizePe, compareInventory, matchesManifestHash } = require('./obs-bridge-official');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyArchiveOrigin, verifyPinnedArchiveInventory } = require('./obs-bridge-official');
const { verifyQtRuntime, vstRuntimeAssets } = require('./obs-bridge-official');

test.each(['valid', 'changed', 'missing', 'extra', 'deploy failure', 'input failure'])(
  'runtime preparation verifies inputs once and completed bytes: %s', mode => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-runtime-prepare-'));
    const sourceFile = path.join(directory, 'source.dll');
    fs.writeFileSync(sourceFile, 'base runtime');
    const entries = [{ path: 'bin/64bit/obs.dll', bytes: 12,
      sha256: crypto.createHash('sha256').update('base runtime').digest('hex'), from: sourceFile }];
    const checkInputs = jest.fn(() => { if (mode === 'input failure') throw new Error('bad inputs'); });
    const expected = jest.fn(() => entries.map(entry => ({ ...entry })));
    const plugins = { verify: jest.fn(() => []) };
    const filename = require.resolve('./obs-bridge-official');
    const actualRequire = require('node:module').createRequire(filename);
    const module = { exports: {} };
    require('node:vm').runInNewContext(fs.readFileSync(filename, 'utf8') + `
      verifyInputs = checkInputs;
      expectedRuntime = expected;
      provenance = () => ({ obsSha256: 'fixture' });
      verifyOfficialSpout = () => [];
      verifySpoutBuild = () => {};
    `, {
      require: name => {
        if (name === '../plugins/obs-bridge-plugins') return plugins;
        if (name === '../plugins/rtvc/verify.cjs') return { verifyUpstreamRtvc: () => {} };
        if (name === 'node:fs') return {
          ...fs,
          readFileSync: (file, ...args) => String(file).replace(/\\/g, '/').endsWith('/plugins/rtvc/inputs.json')
            ? '{"files":[]}' : fs.readFileSync(file, ...args),
        };
        return actualRequire(name);
      },
      module, Buffer, __filename: filename, __dirname, checkInputs, expected,
    });
    try {
      for (let index = 0; index < 2; index++) {
        const runtime = path.join(directory, `runtime-${index}`);
        fs.mkdirSync(runtime);
        const deploy = jest.fn(() => {
          const target = path.join(runtime, entries[0].path);
          expect(fs.readFileSync(target, 'utf8')).toBe('base runtime');
          expect(fs.existsSync(path.join(runtime, 'bin/64bit/official-runtime-provenance.json'))).toBe(true);
          if (mode === 'changed') fs.writeFileSync(target, 'tampered');
          if (mode === 'missing') fs.unlinkSync(target);
          if (mode === 'extra') fs.writeFileSync(path.join(runtime, 'extra'), 'unexpected');
          if (mode === 'deploy failure') throw new Error('deploy failed');
        });
        const invoke = () => module.exports.prepareOfficialRuntime(directory, runtime, deploy);
        if (mode === 'valid') expect(invoke().files).toHaveLength(2);
        else expect(invoke).toThrow();
        expect(checkInputs).toHaveBeenCalledTimes(index + 1);
        expect(expected).toHaveBeenCalledTimes(mode === 'input failure' ? 0 : index + 1);
        expect(deploy).toHaveBeenCalledTimes(mode === 'input failure' ? 0 : 1);
        if (mode === 'input failure') expect(fs.readdirSync(runtime)).toEqual([]);
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test.each(['external gitdir', 'alternates'])('SDK verification rejects %s before invoking Git', mode => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-sdk-metadata-'));
  const inputs = path.join(directory, 'inputs');
  const source = path.join(inputs, 'obs-source');
  const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const manifest = '{}';
  const commonManifest = JSON.stringify({ json: { bytes: 6, sha256: hash('header') } });
  put(path.join(directory, 'native/obs-bridge/official/obs-official-inputs.json'), manifest);
  put(path.join(directory, 'native/obs-bridge/scripts/obs-bridge-setup-inputs.json'), commonManifest);
  put(path.join(inputs, 'setup-owner.json'), JSON.stringify({ owner: 'setup-obs-official.cjs', schemaVersion: 2,
    generatorRecipe: require('../scripts/obs-bridge-setup-common.cjs').recipe('setup'),
    manifestSha256: hash(manifest), commonManifestSha256: hash(commonManifest) }));
  for (const name of ['official-original', 'prebuilt', 'qt6', 'sdk', 'node-sdk', 'json', 'preview-resources']) {
    fs.mkdirSync(path.join(inputs, name), { recursive: true });
  }
  put(path.join(inputs, 'json/nlohmann/json.hpp'), 'header');
  const filename = require.resolve('./obs-bridge-official');
  const actualRequire = require('node:module').createRequire(filename);
  const module = { exports: {} };
  const git = jest.fn(() => { throw new Error('Git must not run'); });
  require('node:vm').runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.verifyInputsForTest = verifyInputs;', {
    require: name => name === 'node:child_process' ? { execFileSync: git } : actualRequire(name),
    module, Buffer, __filename: filename, __dirname: path.join(directory, 'native', 'obs-bridge', 'official'),
  });
  for (const name of ['official-original', 'prebuilt', 'qt6', 'sdk', 'node-sdk', 'json', 'preview-resources']) {
    put(path.join(inputs, `${name}.receipt.json`), JSON.stringify(module.exports.spoutSourceInventory(path.join(inputs, name))));
  }
  if (mode === 'external gitdir') put(path.join(source, '.git'), `gitdir: ${path.join(directory, 'external.git')}\n`);
  else {
    put(path.join(source, '.git/config'), '[core]\n');
    put(path.join(source, '.git/objects/info/alternates'), path.join(directory, 'external-objects'));
  }
  const before = fs.readFileSync(path.join(inputs, 'setup-owner.json'));
  try {
    expect(() => module.exports.verifyInputsForTest(inputs, {})).toThrow(/outside owned source|Shared Git metadata/);
    expect(git).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(inputs, 'setup-owner.json'))).toEqual(before);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('official Qt SDK pin is exact and stock VST is not excluded', () => {
  const pins = require('./obs-official-inputs.json');
  expect(pins.dependencies.qt6).toEqual({
    file: 'windows-deps-qt6-2024-05-08-x64.zip',
    url: 'https://github.com/obsproject/obs-deps/releases/download/2024-05-08/windows-deps-qt6-2024-05-08-x64.zip',
    bytes: 226039144, version: '2024-05-08',
    sha256: '8f459af5115ce081ae24b108712327e113893f250e14a902b1bd188b43873ed1',
    inventorySha256: 'ce576db34dcb4ea4a83e51f477402369538e612cd913a219cf7f469bb669a020',
  });
  expect(pins.excludedModules).not.toContain('obs-vst');
});

test.each(['valid', 'changed SDK code', 'changed official code', 'missing platform', 'missing VST'])(
  'official Qt verification: %s', mode => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-qt-origin-'));
    const original = path.join(directory, 'original');
    const sdk = path.join(directory, 'sdk');
    const write = (file, bytes) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    };
    try {
      for (const file of vstRuntimeAssets) write(path.join(original, file), signed(executable()));
      for (const name of ['Core', 'Gui', 'Widgets']) write(path.join(sdk, 'bin', `Qt6${name}.dll`), executable());
      if (mode.startsWith('changed')) {
        const file = mode === 'changed SDK code' ? path.join(sdk, 'bin', 'Qt6Widgets.dll')
          : path.join(original, 'bin', '64bit', 'Qt6Widgets.dll');
        const bytes = fs.readFileSync(file); bytes[400] ^= 1; fs.writeFileSync(file, bytes);
      }
      if (mode === 'missing platform') fs.rmSync(path.join(original, 'bin', '64bit', 'platforms', 'qwindows.dll'));
      if (mode === 'missing VST') fs.rmSync(path.join(original, 'obs-plugins', '64bit', 'obs-vst.dll'));
      if (mode === 'valid') expect(() => verifyQtRuntime(original, sdk)).not.toThrow();
      else expect(() => verifyQtRuntime(original, sdk)).toThrow();
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });

test.each(['prepare', 'verify-prepared', 'verify'])('CLI selects only current preparation/verification modes: %s', command => {
  const source = fs.readFileSync(path.join(__dirname, 'obs-bridge-official.js'), 'utf8');
  const module = {};
  const verifyOfficialRuntime = jest.fn();
  require('node:vm').runInNewContext(source.slice(source.indexOf('if (require.main === module)')), {
    require: { main: module }, module, path,
    process: { argv: ['node', 'helper', command, 'inputs', 'runtime'] },
    verifyOfficialRuntime,
  });
  expect(verifyOfficialRuntime).toHaveBeenCalledWith(path.resolve('inputs'), path.resolve('runtime'), {
    prepare: command === 'prepare', prepared: command === 'verify-prepared',
  });
});

function manifestHashCases() {
  const manifest = '{\n  "version": "30.2.3",\n  "sha256": "pinned"\n}';
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  const cases = [];
  for (const recordedEnding of ['', '\n', '\n\n']) {
    const canonical = manifest + recordedEnding;
    for (const recordedCrLf of [false, true]) {
      const recorded = recordedCrLf ? canonical.replace(/\n/g, '\r\n') : canonical;
      for (const ending of ['', '\n', '\r\n', '\n\n', '\r\n\r\n']) {
        for (const crLf of [false, true]) {
          const text = (crLf ? manifest.replace(/\n/g, '\r\n') : manifest) + ending;
          cases.push({ text, hash: hash(recorded).toUpperCase(),
            expected: !recordedCrLf && text.replace(/\r\n/g, '\n') === canonical });
        }
      }
    }
  }
  for (const text of [manifest.replace('30.2.3', '30.2.4'), manifest.replace('pinned', 'changed'),
    manifest.replace('  "version"', ' "version"'), manifest + ' ', manifest + '\n ',
    manifest + '\n\n', manifest + '\r\n\r\n', manifest.replace('\n', '\r')]) {
    for (const ending of ['', '\n']) cases.push({ text, hash: hash(manifest + ending), expected: false });
  }
  // Every terminal newline belongs to the canonical text; none is optional.
  cases.push({ text: manifest + '\n', hash: hash(manifest + '\n\n'), expected: false });
  cases.push({ text: manifest, hash: 'not-a-hash', expected: false });
  cases.push({ text: manifest, hash: null, expected: false });
  // Exact matching remains valid even for a manifest with multiple final newlines.
  cases.push({ text: manifest + '\n\n', hash: hash(manifest + '\n\n'), expected: true });
  return cases;
}

function withManifestCases(action) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-official-identity-test-'));
  const cases = manifestHashCases().map((entry, index) => ({ ...entry, file: path.join(directory, `${index}.json`) }));
  for (const entry of cases) fs.writeFileSync(entry.file, entry.text);
  try {
    action(cases);
    // Verification must not update manifests or stored receipt hashes.
    for (const entry of cases) expect(fs.readFileSync(entry.file, 'utf8')).toBe(entry.text);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

test('official identity accepts exact canonical LF hashes for CRLF checkouts, rejecting legacy digests and text edits', () => {
  withManifestCases(cases => {
    for (const entry of cases) expect({ ...entry, actual: matchesManifestHash(entry.file, entry.hash) })
      .toEqual({ ...entry, actual: entry.expected });
  });
});

test('official Node owner/build hash checks match common.manifestHash without running setup', () => {
  const common = require('../scripts/obs-bridge-setup-common.cjs');
  withManifestCases(cases => {
    expect(cases.map(entry => matchesManifestHash(entry.file, entry.hash)))
      .toEqual(cases.map(entry => typeof entry.hash === 'string'
        && common.manifestHash(entry.file) === entry.hash.toUpperCase()));
  });
});

test.each(['verify-before-spout', 'verify-legacy-spout', 'verify-before-plugins'])('rejects removed official CLI mode %s', command => {
  const source = fs.readFileSync(require.resolve('./obs-bridge-official'), 'utf8');
  const module = {};
  const verifyOfficialRuntime = jest.fn();
  expect(() => require('node:vm').runInNewContext(source.slice(source.indexOf('if (require.main === module)')), {
    require: { main: module }, module, path, verifyOfficialRuntime,
    fail: message => { throw new Error(message); },
    process: { argv: ['node', 'helper', command, 'inputs', 'runtime'] },
  })).toThrow(/invalid official command/);
  expect(verifyOfficialRuntime).not.toHaveBeenCalled();
});

test.each(['PS owner', 'old schema', 'missing recipe', 'stale recipe'])('rejects %s setup identity without rewriting it', mode => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-setup-identity-'));
  const marker = path.join(directory, 'setup-owner.json');
  const common = require('../scripts/obs-bridge-setup-common.cjs');
  const identity = { owner: 'setup-obs-official.cjs', schemaVersion: 2, generatorRecipe: common.recipe('setup') };
  if (mode === 'PS owner') identity.owner = 'setup-obs-official.ps1';
  if (mode === 'old schema') identity.schemaVersion = 1;
  if (mode === 'missing recipe') delete identity.generatorRecipe;
  if (mode === 'stale recipe') identity.generatorRecipe.files[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(marker, JSON.stringify(identity));
  const before = fs.readFileSync(marker);
  try {
    expect(() => require('./obs-bridge-official').verifyOfficialRuntime(directory, path.join(directory, 'runtime')))
      .toThrow(/setup identity mismatch|recipe mismatch/);
    expect(fs.readFileSync(marker)).toEqual(before);
    expect(fs.existsSync(path.join(directory, 'runtime'))).toBe(false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

function executable() {
  const bytes = Buffer.alloc(512);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 60);
  bytes.write('PE\0\0', 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(240, 84);
  const optional = 88;
  bytes.writeUInt16LE(0x20b, optional);
  bytes.writeUInt32LE(384, optional + 60);
  bytes.writeUInt32LE(16, optional + 108);
  const section = optional + 240;
  bytes.writeUInt32LE(128, section + 16);
  bytes.writeUInt32LE(384, section + 20);
  bytes.fill(0x42, 384);
  return bytes;
}

function signed(bytes) {
  const certificate = Buffer.alloc(24, 0x77);
  certificate.writeUInt32LE(24);
  certificate.writeUInt16LE(0x200, 4);
  certificate.writeUInt16LE(2, 6);
  const result = Buffer.concat([bytes, certificate]);
  result.writeUInt32LE(0x12345678, 88 + 64);
  result.writeUInt32LE(bytes.length, 88 + 144);
  result.writeUInt32LE(certificate.length, 88 + 148);
  return result;
}

test('only Authenticode and checksum differences are accepted, without mutating inputs', () => {
  const original = executable();
  const official = signed(original);
  const before = Buffer.from(official);
  expect(() => assertSignerOnlyDifference(official, original)).not.toThrow();
  expect(official).toEqual(before);
  expect(normalizePe(official)).toEqual(original);
});

test.each([
  ['DOS signature', bytes => bytes.write('XX')],
  ['PE bounds', bytes => bytes.writeUInt32LE(0xfffffff0, 60)],
  ['architecture', bytes => bytes.writeUInt16LE(0x14c, 68)],
  ['optional header', bytes => bytes.writeUInt16LE(0x10b, 88)],
  ['section bounds', bytes => bytes.writeUInt32LE(0xfffffffe, 88 + 240 + 20)],
  ['section overlaps header', bytes => bytes.writeUInt32LE(64, 88 + 240 + 20)],
  ['partial certificate directory', bytes => bytes.writeUInt32LE(0, 88 + 148)],
  ['certificate bounds', bytes => bytes.writeUInt32LE(0xfffffff0, 88 + 144)],
  ['certificate length', bytes => bytes.writeUInt32LE(7, 512)],
  ['certificate revision', bytes => bytes.writeUInt16LE(0x100, 516)],
])('rejects malformed PE: %s', (_, mutate) => {
  const bytes = signed(executable());
  mutate(bytes);
  expect(() => normalizePe(bytes)).toThrow(/Official OBS/);
});

test('rejects changed executable section even when filenames/versions would match', () => {
  const original = executable();
  const changed = signed(original);
  changed[400] ^= 1;
  expect(() => assertSignerOnlyDifference(changed, original)).toThrow(/beyond Authenticode/);
});

test('rejects extra overlay after signature or added to executable content', () => {
  const original = executable();
  expect(() => normalizePe(Buffer.concat([signed(original), Buffer.from('overlay')]))).toThrow(/nonterminal/);
  expect(() => assertSignerOnlyDifference(signed(Buffer.concat([original, Buffer.alloc(8)])), original)).toThrow(/beyond Authenticode/);
});

test('rejects certificate padding rather than ignoring arbitrary data', () => {
  const bytes = signed(executable());
  bytes.writeUInt32LE(17, 512);
  expect(() => normalizePe(bytes)).toThrow(/padding/);
});

test('origin comparison rejects changed, missing, extra and duplicate entries', () => {
  const origin = [{ path: 'bin/64bit/obs.dll', bytes: 100, sha256: 'fixed-origin' }];
  expect(() => compareInventory(origin, origin, 'runtime')).not.toThrow();
  for (const actual of [[], [...origin, { ...origin[0], path: 'extra.dll' }],
    [{ ...origin[0], sha256: 'forged-receipt' }], [{ ...origin[0], bytes: 99 }]]) {
    expect(() => compareInventory(actual, origin, 'runtime')).toThrow(/inventory|origin/);
  }
  expect(() => compareInventory([...origin, ...origin], [...origin, ...origin], 'runtime')).toThrow(/inventory/);
});

test('fresh pinned archive extraction rejects forged receipts, additions, deletions and linked origins', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-official-test-'));
  const origin = path.join(directory, 'origin');
  const prepared = path.join(directory, 'prepared');
  const cache = path.join(directory, 'cache');
  fs.mkdirSync(origin);
  fs.mkdirSync(prepared);
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(origin, 'obs.dll'), 'immutable official bytes');
  fs.copyFileSync(path.join(origin, 'obs.dll'), path.join(prepared, 'obs.dll'));
  const archive = path.join(cache, 'fixed.tar');
  execFileSync('tar.exe', ['-cf', archive, '-C', origin, 'obs.dll']);
  const bytes = fs.readFileSync(archive);
  const spec = { file: 'fixed.tar', bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  const verify = () => verifyArchiveOrigin(spec, directory, prepared);
  try {
    expect(verify).not.toThrow();
    fs.writeFileSync(path.join(prepared, 'obs.dll'), 'altered bytes');
    // A matching forged inventory/receipt cannot alter the immutable origin.
    fs.writeFileSync(path.join(directory, 'prepared.receipt.json'), JSON.stringify({ sha256: 'forged' }));
    expect(verify).toThrow(/origin mismatch/);
    fs.copyFileSync(path.join(origin, 'obs.dll'), path.join(prepared, 'obs.dll'));
    fs.writeFileSync(path.join(prepared, 'extra.dll'), 'extra');
    expect(verify).toThrow(/inventory mismatch/);
    fs.unlinkSync(path.join(prepared, 'extra.dll'));
    fs.unlinkSync(path.join(prepared, 'obs.dll'));
    expect(verify).toThrow(/inventory mismatch/);
    fs.copyFileSync(path.join(origin, 'obs.dll'), path.join(prepared, 'obs.dll'));
    const linked = path.join(directory, 'linked');
    fs.symlinkSync(prepared, linked, 'junction');
    expect(() => verifyArchiveOrigin(spec, directory, linked)).toThrow(/linked/);
    fs.writeFileSync(archive, 'changed archive');
    expect(verify).toThrow(/archive pin/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('fixed inventory rejects forged receipts and drift without archive extraction', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-inventory-test-'));
  const prepared = path.join(directory, 'prepared');
  const cache = path.join(directory, 'cache');
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  fs.mkdirSync(prepared);
  fs.mkdirSync(cache);
  const file = path.join(prepared, 'obs.dll');
  fs.writeFileSync(file, 'fixed');
  const entries = [{ path: 'obs.dll', bytes: 5, sha256: hash('fixed') }];
  const archive = path.join(cache, 'fixed.archive');
  fs.writeFileSync(archive, 'pinned archive');
  const spec = { file: 'fixed.archive', bytes: 14, sha256: hash('pinned archive'),
    inventorySha256: hash(JSON.stringify(entries)) };
  const verify = () => verifyPinnedArchiveInventory(spec, directory, prepared);
  const extract = jest.spyOn(require('node:child_process'), 'execFileSync');
  try {
    expect(verify).not.toThrow();
    expect(extract).not.toHaveBeenCalled();
    fs.writeFileSync(file, 'other'); // same size, no timestamp-based trust
    fs.writeFileSync(path.join(directory, 'prepared.receipt.json'), JSON.stringify([
      { path: 'obs.dll', bytes: 5, sha256: hash('other') },
    ]));
    expect(verify).toThrow(/inventory pin mismatch/);
    fs.writeFileSync(file, 'fixed');
    fs.writeFileSync(path.join(prepared, 'extra'), 'extra');
    expect(verify).toThrow(/inventory pin mismatch/);
    fs.unlinkSync(path.join(prepared, 'extra'));
    fs.unlinkSync(file);
    expect(verify).toThrow(/inventory pin mismatch/);
    fs.writeFileSync(file, 'fixed');
    const linked = path.join(directory, 'linked');
    fs.symlinkSync(prepared, linked, 'junction');
    expect(() => verifyPinnedArchiveInventory(spec, directory, linked)).toThrow(/linked/);
    expect(() => verifyPinnedArchiveInventory({ ...spec, inventorySha256: undefined }, directory, prepared))
      .toThrow(/missing archive inventory pin/);
    fs.writeFileSync(archive, 'forged archive');
    expect(verify).toThrow(/archive pin mismatch/);
  } finally {
    extract.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
