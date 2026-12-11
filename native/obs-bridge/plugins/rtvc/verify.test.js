const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyUpstreamRtvc, validateRtvcInputs, verifyRtvcInput } = require('./verify.cjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
let directory;
let runtime;
let inputsPath;
let script;
let inputs;
let receipt;
let acquired;
let inputReceipt;
const put = (file, bytes) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); };

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-rtvc-'));
  runtime = path.join(directory, 'bin', '64bit');
  fs.mkdirSync(runtime, { recursive: true });
  script = path.join(__dirname, 'deploy.cjs');
  inputsPath = path.join(directory, 'inputs.json');
  acquired = path.join(directory, 'inputs', 'rtvc-assets');
  inputs = { schema: 2, releaseReady: false, inputIdentity: { provider: 'n-air-app', downloads: [] },
    pluginVersion: '1', runtimeVersion: '2', files: [] };
  for (const [index, destination] of ['obs-plugins\\64bit\\plugin.dll', 'obs-plugins\\64bit\\VVFX\\rtvc.vvfx', 'mkl.dll'].entries()) {
    const bytes = Buffer.from(destination);
    const origin = `https://github.com/n-air-app/${index === 0 ? 'rtvc_plugin' : 'rtvc_runtime'}/releases/download/1/${index === 2 ? 'mkl.zip' : path.basename(destination)}`;
    const source = index === 2 ? 'obs-plugins\\64bit\\mkl.dll' : destination;
    inputs.inputIdentity.downloads.push({ file: index === 2 ? 'mkl.zip' : path.basename(destination),
      url: origin, bytes: bytes.length, sha256: hash(bytes) });
    inputs.files.push({ source, destination, origin, size: bytes.length, sha256: hash(bytes) });
    put(path.join(acquired, source), bytes);
    const file = path.join(destination.startsWith('obs-plugins\\') ? directory : runtime, destination);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  fs.writeFileSync(inputsPath, JSON.stringify(inputs));
  receipt = { ...inputs, generation: 'node-v1', generatorRecipe: require('../../scripts/obs-bridge-setup-common.cjs').recipe('rtvc'),
    inputsSha256: hash(fs.readFileSync(inputsPath)), deployScriptSha256: hash(fs.readFileSync(script)), builtObsSha256: 'obs' };
  inputReceipt = { schema: 1, inputIdentity: inputs.inputIdentity, inputsSha256: hash(fs.readFileSync(inputsPath)),
    releaseReady: false, files: inputs.files };
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function verify() {
  fs.writeFileSync(path.join(runtime, 'rtvc-provenance.json'), '\uFEFF' + JSON.stringify(receipt));
  return verifyUpstreamRtvc(directory, runtime, 'obs', inputsPath, script);
}

test('accepts upstream plugin/VVFX and bin dependencies in their separate layouts', () => {
  expect(verify).not.toThrow();
});

test.each([undefined, 'node-verifier-v1', 'unknown', 'node-v1'])('verifier preserves receipt bytes for generation %s', generation => {
  if (generation === undefined) { delete receipt.generation; delete receipt.generatorRecipe; } else receipt.generation = generation;
  const marker = path.join(runtime, 'rtvc-provenance.json');
  put(marker, '\uFEFF' + JSON.stringify(receipt));
  const before = fs.readFileSync(marker);
  const check = () => verifyUpstreamRtvc(directory, runtime, 'obs', inputsPath, script);
  if (generation === 'node-v1') expect(check).not.toThrow();
  else expect(check).toThrow(/unknown deploy generation/);
  expect(fs.readFileSync(marker)).toEqual(before);
  receipt.generation = 'node-v1';
  receipt.generatorRecipe = require('../../scripts/obs-bridge-setup-common.cjs').recipe('rtvc');
  receipt.deployScriptSha256 = hash('old PS recipe');
  put(marker, JSON.stringify(receipt));
  const changed = fs.readFileSync(marker);
  expect(check).toThrow(/provenance mismatch/);
  expect(fs.readFileSync(marker)).toEqual(changed);
});

test('Node deployment binds the actual generator recipe, not the historical PS hash', () => {
  const common = require('../../scripts/obs-bridge-setup-common.cjs');
  receipt.generation = 'node-v1';
  receipt.generatorRecipe = common.recipe('rtvc');
  receipt.deployScriptSha256 = receipt.generatorRecipe.files[0].sha256;
  expect(verify).not.toThrow();
  receipt.deployScriptSha256 = hash('deploy');
  expect(verify).toThrow(/provenance mismatch/);
  receipt.deployScriptSha256 = receipt.generatorRecipe.files[0].sha256;
  receipt.generatorRecipe.files[1].sha256 = '0'.repeat(64);
  expect(verify).toThrow(/recipe mismatch/);
});

test.each(['unknown', undefined])('rejects unrecognized/unmarked Node deployment recipes (%s)', generation => {
  receipt.generatorRecipe = require('../../scripts/obs-bridge-setup-common.cjs').recipe('rtvc');
  if (generation) receipt.generation = generation;
  else delete receipt.generation;
  expect(verify).toThrow(/unknown deploy generation/);
});

test.each(['missing', 'stale'])('rejects %s RTVC recipe without rewriting the receipt or assets', mode => {
  if (mode === 'missing') delete receipt.generatorRecipe;
  else receipt.generatorRecipe.files[1].sha256 = '0'.repeat(64);
  put(path.join(runtime, 'rtvc-provenance.json'), JSON.stringify(receipt));
  const inventory = require('../../official/obs-bridge-official').spoutSourceInventory;
  const before = inventory(directory);
  expect(() => verifyUpstreamRtvc(directory, runtime, 'obs', inputsPath, script)).toThrow(/recipe mismatch/);
  expect(inventory(directory)).toEqual(before);
});

test.each(['pluginVersion', 'runtimeVersion', 'builtObsSha256', 'deployScriptSha256', 'inputsSha256',
  'schema', 'releaseReady', 'inputIdentity', 'files', 'baselinePackage'])('rejects modified receipt %s', field => {
  receipt[field] = 'changed';
  expect(verify).toThrow(/RTVC provenance mismatch/);
});

test('rejects missing dependency even if a copy exists in the plugin directory', () => {
  fs.renameSync(path.join(runtime, 'mkl.dll'), path.join(directory, 'obs-plugins', '64bit', 'mkl.dll'));
  expect(verify).toThrow(/ENOENT/);
});

test('rejects modified dependency with unchanged size', () => {
  fs.writeFileSync(path.join(runtime, 'mkl.dll'), 'changed!');
  expect(verify).toThrow(/RTVC asset mismatch/);
});

function verifyInput() {
  put(path.join(acquired, 'rtvc-input-provenance.json'), '\uFEFF' + JSON.stringify(inputReceipt));
  return verifyRtvcInput(acquired, inputsPath);
}

test('committed RTVC pins describe independent N Air downloads, never an installed OSN package', () => {
  const pins = require('./inputs.json');
  expect(validateRtvcInputs(pins)).toBe(pins);
  expect(pins.schema).toBe(2);
  expect(pins).not.toHaveProperty('baselinePackage');
  expect(pins.inputIdentity.provider).toBe('n-air-app');
  expect(pins.inputIdentity.downloads).toHaveLength(3);
});

test('accepts acquired schema1 receipt with complete inventory and BOM without installed OSN', () => {
  expect(verifyInput()).toEqual(inputs);
  expect(fs.existsSync(path.join(directory, 'node_modules'))).toBe(false);
  expect(verify).not.toThrow();
});

test.each(['schema', 'inputsSha256', 'inputIdentity', 'releaseReady', 'files', 'baselinePackage'])(
  'rejects forged acquired receipt %s without repairing files', field => {
    inputReceipt[field] = 'forged';
    expect(verifyInput).toThrow(/input provenance mismatch/);
    expect(fs.readFileSync(path.join(acquired, inputs.files[0].source))).toEqual(Buffer.from(inputs.files[0].destination));
  });

test.each(['changed', 'missing', 'extra file', 'extra directory', 'linked directory'])(
  'rejects acquired input inventory: %s', mode => {
    const file = path.join(acquired, inputs.files[2].source);
    if (mode === 'changed') put(file, 'changed!');
    if (mode === 'missing') fs.unlinkSync(file);
    if (mode === 'extra file') put(path.join(acquired, 'unlisted.dll'), 'extra');
    if (mode === 'extra directory') fs.mkdirSync(path.join(acquired, 'unlisted'));
    if (mode === 'linked directory') {
      const folder = path.dirname(file);
      fs.renameSync(folder, folder + '-original');
      fs.symlinkSync(folder + '-original', folder, 'junction');
    }
    expect(verifyInput).toThrow(/RTVC|ENOENT/);
  });

test.each(['schema', 'releaseReady', 'provider', 'baseline', 'download hash', 'download size', 'download url',
  'download name', 'duplicate download', 'unused download', 'direct pin', 'unknown origin', 'duplicate source',
  'duplicate destination', 'path overlap', 'asset hash', 'asset size'])(
  'rejects invalid independent pin: %s', mode => {
    const pins = JSON.parse(JSON.stringify(inputs));
    const first = pins.files[0];
    const download = pins.inputIdentity.downloads[0];
    if (mode === 'schema') pins.schema = 1;
    if (mode === 'releaseReady') pins.releaseReady = true;
    if (mode === 'provider') pins.inputIdentity.provider = 'osn';
    if (mode === 'baseline') pins.baselinePackage = 'installed@1';
    if (mode === 'download hash') download.sha256 = 'not-a-hash';
    if (mode === 'download size') download.bytes = 0;
    if (mode === 'download url') download.url = 'https://github.com/other/rtvc_plugin/releases/download/1/plugin.dll';
    if (mode === 'download name') download.file = '../plugin.dll';
    if (mode === 'duplicate download') pins.inputIdentity.downloads[1] = { ...download };
    if (mode === 'unused download') pins.files.splice(1, 1);
    if (mode === 'direct pin') download.sha256 = 'a'.repeat(64);
    if (mode === 'unknown origin') first.origin += '-unknown';
    if (mode === 'duplicate source') pins.files[2].source = first.source.toUpperCase();
    if (mode === 'duplicate destination') pins.files[2].destination = first.destination.toUpperCase();
    if (mode === 'path overlap') pins.files[2].destination = first.destination + '\\child.dll';
    if (mode === 'asset hash') first.sha256 = 'invalid';
    if (mode === 'asset size') first.size = 1.5;
    expect(() => validateRtvcInputs(pins)).toThrow(/RTVC/);
  });

test.each(['../escape.dll', '/absolute.dll', 'C:\\escape.dll', 'mkl.dll:stream', 'NUL.dll',
  'mkl.dll.', 'mkl.dll ', 'obs.dll', 'rtvc-provenance.json', 'obs-plugins//64bit/file.dll'])(
  'rejects unsafe runtime destination %s', destination => {
    inputs.files[2].destination = destination;
    expect(() => validateRtvcInputs(inputs)).toThrow(/RTVC/);
  });

test.each(['../escape.dll', 'obs-plugins\\64bit\\..\\escape.dll', 'other/file.dll',
  'obs-plugins/64bit/NUL.dll', 'obs-plugins/64bit/file.dll:stream'])(
  'rejects unsafe acquisition source %s', source => {
    inputs.files[2].source = source;
    expect(() => validateRtvcInputs(inputs)).toThrow(/RTVC/);
  });

test('verify-input CLI exercises real receipt and inventory validation', () => {
  verifyInput();
  const command = () => execFileSync(process.execPath,
    [path.join(__dirname, 'verify.cjs'), 'verify-input', acquired, inputsPath], { stdio: 'pipe' });
  expect(command).not.toThrow();
  put(path.join(acquired, 'unexpected.dll'), 'extra');
  expect(command).toThrow();
  expect(fs.readFileSync(path.join(acquired, 'unexpected.dll'), 'utf8')).toBe('extra');
});

describe('offline Node acquisition and RTVC deploy', () => {
  test('asset receipt CLI rejects invalid commands/pins and never overwrites a receipt', () => {
    const { main } = require('../common/asset-receipt');
    const target = path.join(directory, 'input receipt.json');
    const receiptInputs = inputsPath;
    const receiptScript = script;
    expect(() => main(['unknown', inputsPath])).toThrow(/arguments/);
    for (const command of ['create-rtvc-deploy-receipt', 'create-spout-deploy-receipt']) {
      expect(() => main([command, receiptInputs, receiptScript, 'obs', target])).toThrow(/arguments/);
      expect(fs.existsSync(target)).toBe(false);
    }
    expect(() => main(['create-input-receipt', inputsPath])).toThrow(/arguments/);
    main(['validate-pins', inputsPath]);
    main(['create-input-receipt', inputsPath, target]);
    const original = fs.readFileSync(target);
    expect(() => main(['create-input-receipt', inputsPath, target])).toThrow(/EEXIST/);
    expect(fs.readFileSync(target)).toEqual(original);
    inputs.releaseReady = true;
    put(inputsPath, JSON.stringify(inputs));
    const absent = path.join(directory, 'invalid receipt.json');
    expect(() => main(['create-input-receipt', inputsPath, absent])).toThrow(/RTVC/);
    expect(fs.existsSync(absent)).toBe(false);
  });

  let fixtureRoot;
  let fixtureInputs;
  let fixtureRuntime;
  let fixturePins;
  const acquire = () => require('./acquire.cjs').acquire({
    root: fixtureRoot, inputsDirectory: fixtureInputs, offline: true,
  });
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

  beforeEach(() => {
    fixtureRoot = path.join(directory, 'Node assets 日本語');
    fixtureInputs = path.join(fixtureRoot, 'inputs');
    fixtureRuntime = path.join(fixtureRoot, 'runtime');
    fixturePins = path.join(fixtureRoot, 'native', 'obs-bridge', 'plugins', 'rtvc', 'inputs.json');
    const root = path.resolve(__dirname, '../../../..');
    const common = require('../../scripts/obs-bridge-setup-common.cjs');
    const files = new Set(['native/obs-bridge/official/obs-official-inputs.json', ...['setup', 'pthread', 'rtvc', 'spout']
      .flatMap(kind => common.recipe(kind).files.map(file => file.path))]);
    for (const relative of files) {
      put(path.join(fixtureRoot, relative), fs.readFileSync(path.join(root, relative)));
    }
    const cache = path.join(fixtureInputs, 'cache');
    fs.mkdirSync(cache, { recursive: true });
    const zip = path.join(cache, 'mkl.zip');
    // A real stored ZIP with a CRC, central directory and end record; no shell or network.
    const name = Buffer.from('mkl.dll');
    const data = Buffer.from(inputs.files[2].destination);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + data.length, 16);
    put(zip, Buffer.concat([local, name, data, central, name, end]));
    const zipBytes = fs.readFileSync(zip);
    inputs.inputIdentity.downloads[2].bytes = zipBytes.length;
    inputs.inputIdentity.downloads[2].sha256 = hash(zipBytes);
    for (let index = 0; index < 2; index++) {
      put(path.join(cache, inputs.inputIdentity.downloads[index].file), Buffer.from(inputs.files[index].destination));
    }
    put(fixturePins, JSON.stringify(inputs));
    const pins = read(path.join(fixtureRoot, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'));
    const output = path.join(fixtureRuntime, 'bin', '64bit');
    put(path.join(output, 'obs.dll'), 'fixed OBS');
    put(path.join(output, 'obs-ffmpeg-mux.exe'), 'fixed mux');
    put(path.join(output, 'official-runtime-provenance.json'), JSON.stringify({ schemaVersion: 1,
      supplier: 'official', releaseReady: false, version: pins.source.tag, sdkSourceCommit: pins.source.commit,
      runtimeArchiveSha256: pins.runtime.sha256, obsSha256: hash('fixed OBS'), muxHelperSha256: hash('fixed mux') }));
  });

  test('acquires cached ZIP/direct files, reuses verified inputs, deploys and verifies both receipts', () => {
    acquire();
    const assets = path.join(fixtureInputs, 'rtvc-assets');
    const marker = path.join(assets, 'rtvc-input-provenance.json');
    const original = fs.readFileSync(marker);
    expect(read(marker)).toEqual({ schema: 1, inputIdentity: inputs.inputIdentity,
      releaseReady: false, inputsSha256: hash(fs.readFileSync(fixturePins)), files: inputs.files });
    expect(verifyRtvcInput(assets, fixturePins)).toEqual(inputs);
    acquire();
    expect(fs.readFileSync(marker)).toEqual(original);
    const deployScript = path.join(fixtureRoot, 'native', 'obs-bridge', 'plugins', 'rtvc', 'deploy.cjs');
    const output = path.join(fixtureRuntime, 'bin', '64bit');
    const dispatcher = path.join(fixtureRoot, 'native', 'obs-bridge', 'plugins', 'obs-bridge-plugins.js');
    const deploy = () => require(dispatcher).deploy({ inputsDirectory: fixtureInputs, outputDir: output,
      providers: [require(deployScript)], includeStock: false });
    deploy();
    expect(() => verifyUpstreamRtvc(fixtureRuntime, output, hash('fixed OBS'), fixturePins, deployScript)).not.toThrow();
    const receiptPath = path.join(output, 'rtvc-provenance.json');
    const deployed = fs.readFileSync(receiptPath);
    expect(read(receiptPath).files).toEqual(inputs.files);
    expect(read(receiptPath).inputIdentity.downloads).toEqual(inputs.inputIdentity.downloads);
    expect(deploy).toThrow();
    expect(fs.readFileSync(receiptPath)).toEqual(deployed);
  });

  test.each(['invalid pins', 'changed cache', 'existing stage', 'changed acquired input'])(
    'fails closed and preserves fixtures: %s', mode => {
      const cacheFile = path.join(fixtureInputs, 'cache', inputs.inputIdentity.downloads[0].file);
      if (mode === 'invalid pins') {
        inputs.releaseReady = true;
        put(fixturePins, JSON.stringify(inputs));
      } else if (mode === 'changed cache') put(cacheFile, 'tampered cache');
      else if (mode === 'existing stage') put(path.join(fixtureInputs, 'rtvc-assets.stage', 'keep.txt'), 'preserve');
      else {
        acquire();
        put(path.join(fixtureInputs, 'rtvc-assets', inputs.files[0].source), 'tampered input');
      }
      const originalPins = fs.readFileSync(fixturePins);
      const originalCache = fs.readFileSync(cacheFile);
      expect(acquire).toThrow();
      expect(fs.readFileSync(fixturePins)).toEqual(originalPins);
      expect(fs.readFileSync(cacheFile)).toEqual(originalCache);
      if (mode === 'existing stage') expect(fs.readFileSync(path.join(fixtureInputs, 'rtvc-assets.stage', 'keep.txt'), 'utf8')).toBe('preserve');
      if (mode === 'changed acquired input') expect(fs.readFileSync(path.join(fixtureInputs, 'rtvc-assets', inputs.files[0].source), 'utf8')).toBe('tampered input');
    });
});
