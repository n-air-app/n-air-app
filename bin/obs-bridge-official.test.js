const { assertSignerOnlyDifference, normalizePe, compareInventory, matchesManifestHash } = require('./obs-bridge-official');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyArchiveOrigin, verifyPinnedArchiveInventory } = require('./obs-bridge-official');
const { verifyQtRuntime, vstRuntimeAssets } = require('./obs-bridge-official');

test('official Qt SDK pin is exact and stock VST is not excluded', () => {
  const pins = require('../scripts/obs-official-inputs.json');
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

test.each(['verify-before-plugins', 'verify-prepared', 'verify'])('CLI selects strict prepared mode only for preparation/migration: %s', command => {
  const source = fs.readFileSync(path.join(__dirname, 'obs-bridge-official.js'), 'utf8');
  const module = {};
  const verifyOfficialRuntime = jest.fn();
  require('node:vm').runInNewContext(source.slice(source.indexOf('if (require.main === module)')), {
    require: { main: module }, module, path,
    process: { argv: ['node', 'helper', command, 'inputs', 'runtime'] },
    verifyOfficialRuntime,
  });
  expect(verifyOfficialRuntime).toHaveBeenCalledWith(path.resolve('inputs'), path.resolve('runtime'), {
    prepare: false, beforeSpout: false, legacySpout: false,
    beforePlugins: command === 'verify-before-plugins', prepared: command !== 'verify',
  });
});

function manifestHashCases() {
  const manifest = '{\n  "version": "30.2.3",\n  "sha256": "pinned"\n}';
  const hash = text => crypto.createHash('sha256').update(text).digest('hex');
  const cases = [];
  for (const recordedEnding of ['', '\n']) {
    for (const recordedCrLf of [false, true]) {
      const recorded = recordedCrLf ? (manifest + recordedEnding).replace(/\n/g, '\r\n') : manifest + recordedEnding;
      for (const ending of ['', '\n', '\r\n']) {
        for (const crLf of [false, true]) {
          cases.push({ text: (crLf ? manifest.replace(/\n/g, '\r\n') : manifest) + ending,
            hash: hash(recorded).toUpperCase(), expected: true });
        }
      }
    }
  }
  for (const text of [manifest.replace('30.2.3', '30.2.4'), manifest.replace('pinned', 'changed'),
    manifest.replace('  "version"', ' "version"'), manifest + ' ', manifest + '\n ',
    manifest + '\n\n', manifest + '\r\n\r\n', manifest.replace('\n', '\r')]) {
    for (const ending of ['', '\n']) cases.push({ text, hash: hash(manifest + ending), expected: false });
  }
  // Do not reinterpret a historical extra blank line as an optional newline.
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

test('official identity accepts only zero/one terminal newline and historical CRLF, not content/whitespace edits', () => {
  withManifestCases(cases => {
    for (const entry of cases) expect({ ...entry, actual: matchesManifestHash(entry.file, entry.hash) })
      .toEqual({ ...entry, actual: entry.expected });
  });
});

test('official PowerShell owner/build hash checks follow the same narrow compatibility without running setup', () => {
  withManifestCases(cases => {
    const script = path.resolve(__dirname, '../scripts/setup-obs-official.ps1').replace(/'/g, "''");
    const encoded = Buffer.from(JSON.stringify(cases), 'utf8').toString('base64');
    const command = `$ErrorActionPreference = 'Stop'; . '${script}'; `
      + `$cases = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json; `
      + '@($cases | ForEach-Object { Test-ObsOfficialManifestHash $_.file $_.hash }) | ConvertTo-Json -Compress';
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { encoding: 'utf8', windowsHide: true });
    expect(JSON.parse(output)).toEqual(cases.map(entry => entry.expected));
  });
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
