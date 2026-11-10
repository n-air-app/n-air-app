const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { validateSpoutInputs, verifyOfficialSpout, verifySpoutSource, spoutSourceInventory,
  compareInventory, verifyLegacyOfficialSpout } = require('./obs-bridge-official');

const root = path.resolve(__dirname, '..');
const official = path.join(root, 'native', 'obs-bridge', 'official');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };
let fixture;
let runtime;
let inputsDirectory;
let source;
let sdk;
let directory;
let manifestPath;
let script;
let inputs;
let obsHash;

beforeEach(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-spout-test-'));
  runtime = path.join(fixture, 'runtime');
  inputsDirectory = path.join(fixture, 'inputs');
  source = path.join(inputsDirectory, 'spout-source');
  directory = path.join(fixture, 'native', 'obs-bridge', 'official');
  manifestPath = path.join(directory, 'spout-inputs.json');
  script = path.join(directory, 'deploy-official-spout.ps1');
  inputs = readJson(path.join(official, 'spout-inputs.json'));
  sdk = path.join(source, inputs.sdkSource.path);
  for (const file of inputs.files) {
    const bytes = Buffer.from(`immutable ${file.source}`);
    put(path.join(file.origin === 'sdk' ? sdk : file.origin === 'source' ? source : directory, file.source), bytes);
    file.size = bytes.length;
    file.sha256 = digest(bytes);
  }
  prepareSource();
  put(script, fs.readFileSync(path.join(official, 'deploy-official-spout.ps1')));
  for (const name of ['obs-bridge-official.js', 'obs-bridge-rtvc.js', 'obs-bridge-asset-receipt.js']) {
    put(path.join(fixture, 'bin', name), fs.readFileSync(path.join(__dirname, name)));
  }
  const pins = readJson(path.join(root, 'scripts', 'obs-official-inputs.json'));
  put(path.join(fixture, 'scripts', 'obs-official-inputs.json'), JSON.stringify(pins));
  const obs = Buffer.from('fixed official OBS');
  const mux = Buffer.from('fixed official mux');
  obsHash = digest(obs);
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), obs);
  put(path.join(runtime, 'bin', '64bit', 'obs-ffmpeg-mux.exe'), mux);
  put(path.join(runtime, 'bin', '64bit', 'official-runtime-provenance.json'), JSON.stringify({ schemaVersion: 1,
    supplier: 'official', releaseReady: false, version: pins.source.tag, sdkSourceCommit: pins.source.commit,
    runtimeArchiveSha256: pins.runtime.sha256, obsSha256: obsHash, muxHelperSha256: digest(mux) }));
});
afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git.exe', ['-C', cwd, ...args],
  { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
function commit(directory) {
  git(directory, 'add', '.');
  git(directory, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  return git(directory, 'rev-parse', 'HEAD');
}
function prepareSource() {
  const sdkOrigin = path.join(fixture, 'sdk-origin');
  fs.renameSync(sdk, sdkOrigin);
  put(path.join(sdkOrigin, '.gitignore'), 'ignored.bin\n');
  const licenses = inputs.files.filter(file => file.origin === 'license');
  put(path.join(sdkOrigin, 'LICENSE'), fs.readFileSync(path.join(directory, licenses[1].source)));
  git(sdkOrigin, 'init', '-q');
  git(sdkOrigin, 'config', 'core.autocrlf', 'false');
  inputs.sdkSource.revision = commit(sdkOrigin);
  put(path.join(source, 'LICENSE'), fs.readFileSync(path.join(directory, licenses[0].source)));
  git(source, 'init', '-q');
  git(source, 'config', 'core.autocrlf', 'false');
  git(source, '-c', 'protocol.file.allow=always', '-c', 'core.autocrlf=false', 'submodule', 'add', '-q', sdkOrigin, inputs.sdkSource.path);
  inputs.pluginSource.revision = commit(source);
  git(source, 'remote', 'add', 'origin', inputs.pluginSource.repository);
  git(sdk, 'remote', 'set-url', 'origin', inputs.sdkSource.repository + '.git');
  inputs.inputIdentity.pluginRevision = inputs.pluginSource.revision;
  inputs.inputIdentity.sdkRevision = inputs.sdkSource.revision;
  put(manifestPath, JSON.stringify(inputs));
  put(path.join(inputsDirectory, 'spout-source.receipt.json'), JSON.stringify({
    pluginSource: inputs.pluginSource, sdkSource: inputs.sdkSource, files: spoutSourceInventory(source) }));
}

function deploy(base = inputsDirectory) {
  // The production launcher uses Windows PowerShell 5.1, not PS7.
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-InputsDirectory', base, '-OutputDir', path.join(runtime, 'bin', '64bit')],
  { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
}
const verify = () => verifyOfficialSpout(runtime, obsHash, manifestPath, script, { prepared: true });
const marker = () => path.join(runtime, 'bin', '64bit', 'spout-provenance.json');
const firstTarget = () => path.join(runtime, inputs.files[0].destination);

test('committed license texts match the fixed upstream hashes and all asset paths are valid', () => {
  const pins = validateSpoutInputs(readJson(path.join(official, 'spout-inputs.json')));
  expect(pins.schema).toBe(3);
  expect(pins).not.toHaveProperty('baselinePackage');
  expect(pins).not.toHaveProperty('baselineArchive');
  expect(pins.inputIdentity).toEqual({ provider: 'pinned-spout-source',
    pluginRevision: '09c4f7fea9194eae51cc64eac3a2eecc4bf97a22',
    sdkRevision: 'a26f74a11d43ef74778d73b6741d6805462702c0' });
  expect(pins.files.filter(file => file.origin === 'sdk')).toHaveLength(3);
  expect(pins.files.filter(file => file.origin === 'source')).toHaveLength(3);
  expect(pins.files.filter(file => file.origin === 'license')).toHaveLength(2);
  for (const file of pins.files.filter(file => file.origin === 'license')) {
    const bytes = fs.readFileSync(path.join(official, file.source));
    expect(bytes.length).toBe(file.size);
    expect(digest(bytes)).toBe(file.sha256);
  }
});

test('Node complete receipt survives Windows PowerShell 5 Write-Utf8 without an array wrapper', () => {
  const source = path.join(fixture, 'source');
  put(path.join(source, 'one.txt'), 'one');
  put(path.join(source, 'two.txt'), 'two');
  const target = path.join(fixture, 'source.receipt.json');
  const quote = value => `'${value.replace(/'/g, "''")}'`;
  const command = `$ErrorActionPreference = 'Stop'; . ${quote(path.join(root, 'scripts', 'setup-obs-bridge.ps1'))};
$receiptJson = & ${quote(process.execPath)} ${quote(path.join(__dirname, 'obs-bridge-official.js'))} spout-source-receipt ${quote(source)}
if ($LASTEXITCODE -ne 0) { throw 'receipt generation failed' }
Write-Utf8 ${quote(target)} (($receiptJson -join "\`n") + "\`n")`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
  const receipt = readJson(target);
  expect(receipt.files).toEqual(spoutSourceInventory(source));
  expect(receipt.pluginSource).toEqual(readJson(path.join(official, 'spout-inputs.json')).pluginSource);
  expect(receipt.sdkSource).toEqual(readJson(path.join(official, 'spout-inputs.json')).sdkSource);
  expect(() => compareInventory([], { value: [], Count: 0 }, 'Spout source')).toThrow(/must be an array/);
});

test('legacy migration requires the exact historical provenance, never a self-declared inventory', () => {
  put(marker(), JSON.stringify({ schema: 1, files: [] }));
  expect(() => verifyLegacyOfficialSpout(runtime, obsHash)).toThrow(/legacy Spout provenance mismatch/);
});

test('legacy verifier rejects independently supplied bytes even with exact historical receipt pins', () => {
  const pins = readJson(path.join(official, 'spout-inputs.json'));
  const files = [{ origin: 'baseline', source: 'obs-plugins/64bit/win-spout.dll',
    destination: 'obs-plugins/64bit/win-spout.dll', size: 18432,
    sha256: '84c37577a5d3a5e9d6cedc1493af855cf3fdb07a3bd11c78b7221b011bbe8b46' }, ...pins.files.map(file => {
    if (file.origin === 'license') return file;
    const historical = file.destination.endsWith('/pt-BR.ini') ? { size: 804,
      sha256: '092613cc4103bf14604ab2d97a421b44c37ebbb34603dbbb5f7eb1ef4a2cd311' }
      : file.destination.endsWith('/zh-CN.ini') ? { size: 496,
        sha256: '469a08d2a56ad63bde072114ea3e32913bd1eafe09adb751388efb752b7be09f' } : {};
    return { ...file, origin: 'baseline', source: file.origin === 'sdk'
      ? `obs-plugins/64bit/${path.posix.basename(file.source)}` : file.destination, ...historical };
  })];
  // No historical installed package is needed: even same-size bytes must fail
  // the immutable historical hash, rather than be trusted from the receipt.
  put(path.join(runtime, files[0].destination), Buffer.alloc(files[0].size));
  const receipt = { schema: 1, baselinePackage: '@streamlabs/obs-studio-node@0.25.56', builtObsSha256: obsHash,
    inputsSha256: '76a8ce854d60affbd9dbe39c917b1314675c0e3d5a44e99d61f39a94af786e1d',
    deployScriptSha256: 'cf748b2e63e4e9cbb7e159439692c6aab9fe678224b14a5862fee61292fbe545', files };
  put(marker(), JSON.stringify(receipt));
  const check = () => verifyLegacyOfficialSpout(runtime, obsHash);
  expect(check).toThrow(/legacy Spout asset mismatch/);
  receipt.inputsSha256 = 'a'.repeat(64);
  put(marker(), JSON.stringify(receipt));
  expect(check).toThrow(/legacy Spout provenance mismatch/);
  receipt.inputsSha256 = '76a8ce854d60affbd9dbe39c917b1314675c0e3d5a44e99d61f39a94af786e1d';
  put(marker(), JSON.stringify(receipt));
  put(path.join(runtime, files[0].destination), 'changed plugin');
  expect(check).toThrow(/legacy Spout asset mismatch/);
});

test('prepares only fixed loader dependencies, locales and licenses with a verified receipt', () => {
  deploy();
  expect(verify()).toEqual(inputs.files.map(file => ({ path: file.destination, bytes: file.size, sha256: file.sha256 })));
  const receipt = readJson(marker());
  expect(receipt.inputsSha256).toBe(digest(fs.readFileSync(manifestPath)));
  expect(receipt.deployScriptSha256).toBe(digest(fs.readFileSync(script)));
  expect(receipt.builtObsSha256).toBe(obsHash);
  expect(receipt.schema).toBe(3);
  expect(receipt.inputIdentity).toEqual(inputs.inputIdentity);
  expect(receipt).not.toHaveProperty('baselinePackage');
  expect(fs.existsSync(path.join(fixture, 'node_modules'))).toBe(false);
  expect(receipt.files).toEqual(inputs.files);
  expect(receipt.releaseReady).toBe(false);
  expect(fs.existsSync(path.join(runtime, inputs.compiledPlugin))).toBe(false);
  expect(() => verifyOfficialSpout(runtime, obsHash, manifestPath, script)).toThrow(/not been compiled/);
  expect(fs.existsSync(path.join(runtime, 'obs-plugins', '64bit', 'Spout.dll'))).toBe(false);
  expect(() => deploy()).toThrow();
});

test.each(['changed', 'missing', 'linked'])('verification rejects %s assets without repairing them', mode => {
  deploy();
  const file = firstTarget();
  if (mode === 'changed') fs.writeFileSync(file, 'altered');
  else {
    fs.unlinkSync(file);
    if (mode === 'linked') {
      const directory = path.dirname(file);
      fs.renameSync(directory, directory + '-origin');
      fs.symlinkSync(directory + '-origin', directory, 'junction');
      put(path.join(directory + '-origin', path.basename(file)), 'linked bytes');
    }
  }
  expect(verify).toThrow();
  if (mode === 'changed') expect(fs.readFileSync(file, 'utf8')).toBe('altered');
});

test.each(['inputsSha256', 'deployScriptSha256', 'builtObsSha256', 'inputIdentity', 'baselinePackage', 'files', 'schema', 'releaseReady'])('rejects forged receipt %s', field => {
  deploy();
  const receipt = readJson(marker());
  receipt[field] = field === 'files' ? [] : 'forged';
  put(marker(), JSON.stringify(receipt));
  expect(verify).toThrow(/provenance/);
});

test.each(['provider', 'pluginRevision', 'sdkRevision'])('rejects mismatched input identity %s', field => {
  inputs.inputIdentity[field] = 'forged';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/invalid Spout inputs/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['baselinePackage', 'baselineArchive'])('rejects installed-package input identity %s', field => {
  inputs[field] = 'installed@1';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/invalid Spout inputs/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['sdk', 'source', 'license'])('rejects same-size changed %s input before copying', origin => {
  const file = inputs.files.find(file => file.origin === origin);
  const target = path.join(origin === 'sdk' ? sdk : origin === 'source' ? source : directory, file.source);
  const bytes = fs.readFileSync(target);
  bytes[0] ^= 1;
  put(target, bytes);
  expect(() => deploy()).toThrow();
  expect(fs.readFileSync(target)).toEqual(bytes);
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test('generated inventory is independent from immutable helper pins', () => {
  deploy();
  const bytes = Buffer.from('synthetic compiled plugin');
  put(path.join(runtime, inputs.compiledPlugin), bytes);
  const receipt = readJson(marker());
  receipt.compiled = { path: inputs.compiledPlugin, bytes: bytes.length, sha256: digest(bytes), releaseReady: false };
  put(marker(), JSON.stringify(receipt));
  expect(verify()).toContainEqual({ path: inputs.compiledPlugin, bytes: bytes.length, sha256: digest(bytes) });
  put(path.join(runtime, inputs.compiledPlugin), 'changed generated DLL');
  expect(verify).toThrow(/compiled Spout asset mismatch/);
});

test.each(['../escape.dll', 'bin/64bit/Spout.dll', 'obs-plugins/64bit/WIN-SPOUT.dll'])('rejects unsafe compiled output %s', destination => {
  deploy();
  const receipt = readJson(marker());
  receipt.compiled = { path: destination, bytes: 1, sha256: 'a'.repeat(64), releaseReady: false };
  put(marker(), JSON.stringify(receipt));
  expect(verify).toThrow(/compiled Spout inventory/);
});

test('fixed assets can never supply the compiled plugin or collide with it', () => {
  inputs.files[0].destination = inputs.compiledPlugin;
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/duplicate/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(marker())).toBe(false);
});

test('source verifier binds HEAD, recursive SDK identity, clean ignored inventory and receipt', () => {
  const receiptPath = path.join(inputsDirectory, 'spout-source.receipt.json');
  const receipt = readJson(receiptPath);
  const check = () => verifySpoutSource(inputsDirectory, manifestPath);
  expect(check).not.toThrow();
  const helper = inputs.files.find(file => file.destination.endsWith('.dll'));
  const helperPath = path.join(sdk, helper.source);
  const helperBytes = fs.readFileSync(helperPath);
  put(helperPath, 'changed helper');
  expect(check).toThrow(/pin\/clean/);
  put(helperPath, helperBytes);
  inputs.files.find(file => file.destination.endsWith('.dll')).sha256 = 'b'.repeat(64);
  put(manifestPath, JSON.stringify(inputs));
  expect(check).toThrow(/source asset origin/);
  inputs.files.find(file => file.destination.endsWith('.dll')).sha256 = digest(helperBytes);
  put(manifestPath, JSON.stringify(inputs));
  put(path.join(sdk, 'ignored.bin'), 'ignored generated file');
  expect(check).toThrow(/dirty/);
  fs.unlinkSync(path.join(sdk, 'ignored.bin'));
  git(sdk, 'remote', 'set-url', 'origin', 'https://github.com/wrong/SDK');
  expect(check).toThrow(/pin\/clean/);
  git(sdk, 'remote', 'set-url', 'origin', inputs.sdkSource.repository);
  // Load an independent copy to exercise the real compiled-origin verifier
  // against this synthetic, clean pinned Git repository without native builds.
  for (const name of ['obs-bridge-official.js', 'obs-bridge-rtvc.js']) {
    put(path.join(fixture, 'bin', name), fs.readFileSync(path.join(__dirname, name)));
  }
  const recipe = path.join(directory, 'spout-build.cmake');
  put(recipe, fs.readFileSync(path.join(official, 'spout-build.cmake')));
  put(path.join(inputsDirectory, 'sdk', 'include', 'obs.h'), 'official SDK fixture');
  const independent = require(path.join(fixture, 'bin', 'obs-bridge-official.js'));
  const built = path.join(fixture, 'official-spout', 'win-spout.dll');
  put(built, 'compiled output fixture');
  const compiled = { bytes: fs.statSync(built).size, sha256: digest(fs.readFileSync(built)),
    origin: independent.spoutBuildOrigin(inputsDirectory, runtime) };
  put(marker(), JSON.stringify({ compiled }));
  const checkBuild = () => independent.verifySpoutBuild(inputsDirectory, runtime);
  expect(checkBuild).not.toThrow();
  for (const file of [recipe, path.join(inputsDirectory, 'sdk', 'include', 'obs.h'),
    path.join(runtime, 'bin', '64bit', 'obs.dll'), path.join(fixture, 'bin', 'obs-bridge-official.js')]) {
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, '\nchanged');
    expect(checkBuild).toThrow(/compiled Spout origin mismatch/);
    put(file, original);
  }
  put(built, 'changed output fixture');
  expect(checkBuild).toThrow(/build inventory mismatch/);
  fs.unlinkSync(built);
  expect(checkBuild).toThrow();
  compiled.origin.verifierSha256 = '84456ae60e077f4662082470e7c6d220f455b243d77c1d206623b5c7346980bb';
  put(marker(), JSON.stringify({ compiled }));
  expect(() => independent.verifySpoutBuild(inputsDirectory, runtime, { prepared: true, previousVerifier: true, checkBuild: false })).not.toThrow();
  compiled.origin.verifierSha256 = 'a'.repeat(64);
  put(marker(), JSON.stringify({ compiled }));
  expect(() => independent.verifySpoutBuild(inputsDirectory, runtime, { prepared: true, previousVerifier: true, checkBuild: false })).toThrow(/origin mismatch/);
  put(marker(), JSON.stringify({}));
  expect(checkBuild).toThrow(/not been compiled/);
  expect(() => independent.verifySpoutBuild(inputsDirectory, runtime, { prepared: true })).not.toThrow();
  expect(() => independent.verifySpoutBuild(inputsDirectory, runtime, { prepared: true, previousVerifier: true })).not.toThrow();
  receipt.files[0].sha256 = 'a'.repeat(64);
  put(receiptPath, JSON.stringify(receipt));
  expect(check).toThrow(/origin mismatch/);
});

describe('recordSpoutBuild verified no-op', () => {
  let api;
  let verifyRuntime;
  let built;
  let target;

  const executable = () => {
    const bytes = Buffer.alloc(512);
    bytes.write('MZ');
    bytes.writeUInt32LE(64, 60);
    bytes.write('PE\0\0', 64);
    bytes.writeUInt16LE(0x8664, 68);
    bytes.writeUInt16LE(1, 70);
    bytes.writeUInt16LE(160, 84);
    bytes.writeUInt16LE(0x20b, 88);
    bytes.writeUInt32LE(288, 148);
    bytes.writeUInt32LE(5, 196);
    bytes.writeUInt32LE(224, 264);
    bytes.writeUInt32LE(288, 268);
    bytes[400] = 42;
    return bytes;
  };

  beforeEach(() => {
    deploy();
    put(path.join(directory, 'spout-build.cmake'), fs.readFileSync(path.join(official, 'spout-build.cmake')));
    put(path.join(inputsDirectory, 'sdk', 'include', 'obs.h'), 'official SDK fixture');
    built = path.join(fixture, 'official-spout', 'win-spout.dll');
    target = path.join(runtime, inputs.compiledPlugin);
    put(built, executable());
    const filename = path.join(fixture, 'bin', 'obs-bridge-official.js');
    const module = { exports: {} };
    // Only the unrelated full OBS/RTVC/plugins boundary is replaced. Keep the
    // real pinned Git/source, origin, installed assets/receipt and PE verifiers.
    // An appended test-only binding avoids changing/exporting production code
    // or replacing recordSpoutBuild's body to make lexical spies work.
    verifyRuntime = jest.fn((base, tree, options) => {
      module.exports.verifyOfficialSpout(tree, obsHash, undefined, undefined, options);
      module.exports.verifySpoutBuild(base, tree, options);
    });
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') +
      '\nverifyOfficialRuntime = verifyRuntime; module.exports.recordSpoutBuild = recordSpoutBuild;', {
      require: createRequire(filename), module, __filename: filename, __dirname: path.dirname(filename),
      Buffer, verifyRuntime,
    }, { filename });
    api = module.exports;
    api.recordSpoutBuild(inputsDirectory, runtime, built);
    verifyRuntime.mockClear();
  });

  function observeRecord(output = built) {
    const priorTarget = fs.readFileSync(target);
    const priorReceipt = fs.readFileSync(marker());
    const copy = jest.spyOn(fs, 'copyFileSync');
    const write = jest.spyOn(fs, 'writeFileSync');
    const mkdir = jest.spyOn(fs, 'mkdirSync');
    let error;
    try {
      try { api.recordSpoutBuild(inputsDirectory, runtime, output); } catch (failure) { error = failure; }
      expect(copy).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(fs.readFileSync(target)).toEqual(priorTarget);
      expect(fs.readFileSync(marker())).toEqual(priorReceipt);
    } finally {
      copy.mockRestore();
      write.mockRestore();
      mkdir.mockRestore();
    }
    return error;
  }

  test('identical compiled output validates the prior runtime then returns without copy/write', () => {
    const receipt = readJson(marker());
    expect(receipt.compiled).toEqual({ path: inputs.compiledPlugin, bytes: fs.statSync(built).size,
      sha256: digest(fs.readFileSync(built)), releaseReady: false,
      origin: api.spoutBuildOrigin(inputsDirectory, runtime) });
    expect(observeRecord()).toBeUndefined();
    expect(verifyRuntime.mock.calls).toEqual([[inputsDirectory, runtime, { prepared: true, checkBuild: false }]]);
  });

  test('changed compiled bytes are copied and recorded once, then become a no-op', () => {
    const bytes = fs.readFileSync(built);
    bytes[400] ^= 1;
    put(built, bytes);
    const copy = jest.spyOn(fs, 'copyFileSync');
    const write = jest.spyOn(fs, 'writeFileSync');
    try {
      api.recordSpoutBuild(inputsDirectory, runtime, built);
      expect(copy.mock.calls).toEqual([[built, target]]);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0]).toBe(marker());
      expect(readJson(marker()).compiled.sha256).toBe(digest(bytes));
      expect(fs.readFileSync(target)).toEqual(bytes);
      expect(verifyRuntime.mock.calls).toEqual([
        [inputsDirectory, runtime, { prepared: true, checkBuild: false }],
        [inputsDirectory, runtime, { prepared: true, checkBuild: false }],
      ]);
    } finally {
      copy.mockRestore();
      write.mockRestore();
    }
    expect(observeRecord()).toBeUndefined();
  });

  test('identical bytes at a changed build output path are rejected before verification or writes', () => {
    const other = path.join(fixture, 'other-output', 'win-spout.dll');
    put(other, fs.readFileSync(built));
    expect(observeRecord(other).message).toMatch(/invalid Spout build output/);
    expect(verifyRuntime).not.toHaveBeenCalled();
  });

  test.each(['installed plugin', 'fixed asset', 'receipt', 'origin', 'source', 'OBS', 'recipe'])(
    'rejects prior runtime tampering: %s without repair', mode => {
      if (mode === 'installed plugin') put(target, 'tampered installed plugin');
      else if (mode === 'fixed asset') put(firstTarget(), 'tampered fixed asset');
      else if (mode === 'receipt' || mode === 'origin') {
        const receipt = readJson(marker());
        if (mode === 'receipt') receipt.inputsSha256 = 'a'.repeat(64);
        else receipt.compiled.origin.recipeSha256 = 'a'.repeat(64);
        put(marker(), JSON.stringify(receipt));
      } else if (mode === 'source') put(path.join(source, 'LICENSE'), 'tampered source');
      else if (mode === 'OBS') put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'tampered OBS');
      else fs.appendFileSync(path.join(directory, 'spout-build.cmake'), '\nchanged');
      const expected = { 'installed plugin': /compiled Spout asset mismatch/, 'fixed asset': /Spout asset mismatch/,
        receipt: /Spout provenance mismatch/, origin: /compiled Spout origin mismatch/,
        source: /Spout source pin\/clean mismatch/, OBS: /Spout OBS mismatch/, recipe: /compiled Spout origin mismatch/ };
      expect(observeRecord().message).toMatch(expected[mode]);
      expect(verifyRuntime).toHaveBeenCalledTimes(1);
    });

  test.each(['missing', 'linked', 'malformed', 'matching malformed'])(
    'validates %s built PE before an identical compiled record can bypass it', mode => {
      if (mode === 'missing') fs.unlinkSync(built);
      else if (mode === 'linked') {
        const directory = path.dirname(built);
        fs.renameSync(directory, directory + '-origin');
        fs.symlinkSync(directory + '-origin', directory, 'junction');
      } else {
        const bytes = fs.readFileSync(built);
        bytes.writeUInt16LE(0x14c, 68);
        put(built, bytes);
        if (mode === 'matching malformed') {
          // Installed hashes/origin remain valid and compiled would compare
          // identical: only the real PE validator can reject this no-op.
          put(target, bytes);
          const receipt = readJson(marker());
          receipt.compiled.sha256 = digest(bytes);
          put(marker(), JSON.stringify(receipt));
        }
      }
      const error = observeRecord();
      expect(error).toBeDefined();
      expect(error.message).toMatch(mode === 'missing' ? /ENOENT/ : mode === 'linked' ? /linked path/ : /not an x64 PE/);
      expect(verifyRuntime).toHaveBeenCalledTimes(1);
    });
});

test('official build is source-only, pinned, verified before compilation and deployed before backend', () => {
  const recipe = fs.readFileSync(path.join(official, 'spout-build.cmake'), 'utf8');
  expect(recipe).toContain('source/win-spout.cpp');
  expect(recipe).toContain('source/win-spout-source.cpp');
  expect(recipe).toContain('add_custom_target(obs_official_spout_inputs DEPENDS');
  expect(recipe).toContain('add_dependencies(obs_official_spout obs_official_spout_inputs)');
  expect(recipe).toContain('obs_official_libobs');
  expect(recipe).toContain('SpoutLibrary.lib');
  const deployment = fs.readFileSync(path.join(official, 'plugins-build.cmake'), 'utf8');
  expect(deployment).toContain('record-spout');
  expect(deployment).toContain('add_custom_command(OUTPUT');
  expect(deployment).not.toMatch(/add_custom_target\([^\n]+\n\s+COMMAND/);
  expect(recipe).not.toMatch(/handle_aborts|ExternalProject|FetchContent/);
  expect(fs.readFileSync(path.join(official, 'official-runtime.cmake'), 'utf8')).toContain('14[.]44[.]35207');
  expect(fs.readFileSync(path.join(official, '..', 'CMakeLists.txt'), 'utf8')).toContain('add_dependencies(obs_backend obs_official_spout_runtime)');
});

test('incremental graph verifies changed inputs and deploys changed modules once in order', () => {
  const configuration = fs.readFileSync(path.join(official, 'official-runtime.cmake'), 'utf8');
  const spout = fs.readFileSync(path.join(official, 'spout-build.cmake'), 'utf8');
  const plugins = fs.readFileSync(path.join(official, 'plugins-build.cmake'), 'utf8');
  expect(configuration).toContain('CONFIGURE_DEPENDS LIST_DIRECTORIES true');
  expect(configuration.match(/verify-prepared/g)).toHaveLength(2);
  expect(configuration).toContain('add_custom_command(OUTPUT');
  expect(spout).not.toContain('execute_process');
  expect(plugins).not.toContain('execute_process');
  for (const target of ['spout', 'ndi', 'motion']) {
    expect(plugins).toContain(`$<TARGET_FILE:obs_official_${target}>`);
  }
  expect(plugins.indexOf('record-spout')).toBeLessThan(plugins.indexOf('" record '));
  expect(plugins.indexOf('" record ')).toBeLessThan(plugins.indexOf('-E touch'));
  expect(plugins).toContain('official_runtime_dependencies');
  expect(plugins).toContain('official_inputs_stamp');
});

test('rejects OBS, deploy script and input changes after deployment', () => {
  deploy();
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'changed OBS');
  expect(verify).toThrow(/OBS mismatch/);
  put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'fixed official OBS');
  fs.appendFileSync(script, '\n# changed');
  expect(verify).toThrow(/provenance/);
  put(script, fs.readFileSync(path.join(official, 'deploy-official-spout.ps1')));
  fs.appendFileSync(manifestPath, '\n');
  expect(verify).toThrow(/provenance/);
});

test.each(['../escape.dll', '/absolute.dll', 'C:/escape.dll', 'bin\\64bit\\escape.dll',
  'bin/64bit/../escape.dll', 'bin/64bit//escape.dll', 'bin/64bit/file.dll:stream',
  'bin/64bit/file.dll.', 'bin/64bit/NUL.dll', 'bin/64bit/spout-provenance.json'])('rejects unsafe destination %s before copying', destination => {
  inputs.files[inputs.files.length - 1].destination = destination;
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/Spout/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['source', 'destination'])('rejects unsafe source and case-insensitive duplicate %s before copying', field => {
  inputs.files[1][field] = inputs.files[0][field].toUpperCase();
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/duplicate/);
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
});

test.each(['source', 'destination'])('rejects traversal in %s', field => {
  inputs.files[0][field] = '../escape.dll';
  put(manifestPath, JSON.stringify(inputs));
  expect(() => validateSpoutInputs(inputs)).toThrow(/unsafe/);
  expect(() => deploy()).toThrow();
});

test('rejects missing final license before copying any earlier asset', () => {
  fs.unlinkSync(path.join(directory, inputs.files[inputs.files.length - 1].source));
  expect(() => deploy()).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['inputs', 'source', 'sdk', 'destination', 'obs', 'receipt', 'collision', 'parent', 'overlap'])('prevalidates %s before any copying', mode => {
  let base = inputsDirectory;
  if (mode === 'inputs') {
    base = path.join(fixture, 'linked-inputs');
    fs.symlinkSync(inputsDirectory, base, 'junction');
  } else if (mode === 'source') {
    fs.renameSync(source, source + '-origin');
    fs.symlinkSync(source + '-origin', source, 'junction');
  } else if (mode === 'sdk') {
    fs.renameSync(sdk, sdk + '-origin');
    fs.symlinkSync(sdk + '-origin', sdk, 'junction');
  } else if (mode === 'destination') {
    const target = path.join(fixture, 'external');
    fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(runtime, 'data'), 'junction');
  } else if (mode === 'obs') put(path.join(runtime, 'bin', '64bit', 'obs.dll'), 'changed OBS');
  else if (mode === 'receipt') put(path.join(inputsDirectory, 'spout-source.receipt.json'), JSON.stringify({ files: [] }));
  else if (mode === 'collision') put(path.join(runtime, inputs.files[inputs.files.length - 1].destination), 'existing');
  else if (mode === 'overlap') {
    const nestedRuntime = path.join(inputsDirectory, 'runtime');
    fs.renameSync(runtime, nestedRuntime);
    runtime = nestedRuntime;
  } else put(path.join(runtime, 'licenses'), 'parent file');
  expect(() => deploy(base)).toThrow();
  expect(fs.existsSync(firstTarget())).toBe(false);
  expect(fs.existsSync(marker())).toBe(false);
});

test.each(['migrate', 'legacy', 'legacy-changed', 'legacy-swap-failure', 'fresh', 'stage-failure', 'swap-failure', 'changed-old', 'complete', 'changed-complete'])('runtime transaction: %s without invoking setup', mode => {
  const binary = path.join(fixture, 'build');
  const installed = path.join(binary, 'official-runtime');
  const oldFile = path.join(installed, 'old.txt');
  if (mode !== 'fresh') put(oldFile, ['changed-old', 'legacy-changed'].includes(mode) ? 'changed' : 'intact');
  if (mode.startsWith('legacy')) put(path.join(installed, 'bin', '64bit', 'spout-provenance.json'), JSON.stringify({ schema: 1 }));
  if (['complete', 'changed-complete'].includes(mode)) {
    put(path.join(installed, 'bin', '64bit', 'spout-provenance.json'), JSON.stringify({ schema: 3 }));
    put(path.join(installed, 'new.txt'), mode === 'complete' ? 'verified' : 'changed');
  }
  const helper = path.join(fixture, 'fake-helper.js');
  put(helper, `const fs = require('node:fs'), path = require('node:path');
const [command, mode, directory] = process.argv.slice(2);
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };
if (command === 'prepare') put(path.join(directory, 'base.txt'), 'prepared');
else if (['verify-before-spout', 'verify-legacy-spout'].includes(command)) {
  if (fs.readFileSync(path.join(directory, 'old.txt'), 'utf8') !== 'intact') process.exit(1);
} else if (mode === 'stage-failure' || fs.readFileSync(path.join(directory, 'new.txt'), 'utf8') !== 'verified') process.exit(1);
`);
  put(path.join(directory, 'deploy-official-rtvc.ps1'), 'param($InputsDirectory, $OutputDir)\n');
  put(script, `param($InputsDirectory, $OutputDir)
$directory = Split-Path (Split-Path $OutputDir -Parent) -Parent
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $directory 'new.txt'), 'verified')
[IO.File]::WriteAllText((Join-Path $OutputDir 'spout-provenance.json'), 'receipt')
`);
  const quote = value => `'${value.replace(/'/g, "''")}'`;
  const command = `$ErrorActionPreference = 'Stop'; . ${quote(path.join(root, 'scripts', 'setup-obs-official.ps1'))};
function Assert-NoReparsePoint($Path) {}
function Move-SetupDirectory($From, $To) {
  if (${quote(mode)} -in @('swap-failure', 'legacy-swap-failure') -and $From.EndsWith('.stage')) { throw 'simulated swap failure' }
  Move-Item -LiteralPath $From -Destination $To
}
Invoke-ObsOfficialRuntimeStage -Root ${quote(fixture)} -NodeExecutable ${quote(process.execPath)} -Helper ${quote(helper)} -InputsDirectory ${quote(mode)} -BinaryDirectory ${quote(binary)}
`;
  const invoke = () => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-Command', command], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
  if (['stage-failure', 'swap-failure', 'changed-old', 'changed-complete', 'legacy-changed', 'legacy-swap-failure'].includes(mode)) {
    expect(invoke).toThrow();
    expect(fs.readFileSync(oldFile, 'utf8')).toBe(['changed-old', 'legacy-changed'].includes(mode) ? 'changed' : 'intact');
    if (mode === 'changed-complete') expect(fs.readFileSync(path.join(installed, 'new.txt'), 'utf8')).toBe('changed');
  } else {
    expect(invoke).not.toThrow();
    expect(fs.readFileSync(path.join(installed, 'new.txt'), 'utf8')).toBe('verified');
    expect(fs.existsSync(oldFile)).toBe(mode === 'complete');
  }
  expect(fs.existsSync(installed + '.before-spout')).toBe(false);
  expect(fs.existsSync(installed + '.schema1-spout-backup')).toBe(mode === 'legacy');
  if (mode === 'legacy') expect(fs.readFileSync(path.join(installed + '.schema1-spout-backup', 'old.txt'), 'utf8')).toBe('intact');
  if (['complete', 'changed-complete', 'changed-old', 'legacy-changed'].includes(mode)) expect(fs.existsSync(installed + '.stage')).toBe(false);
});
