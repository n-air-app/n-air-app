const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyUpstreamRtvc } = require('./obs-bridge-rtvc');

const root = path.resolve(__dirname, '..');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const fail = message => { throw new Error(`Official OBS: ${message}`); };
const configHeader = '#pragma once\n#define OBS_DATA_PATH "../../data"\n#define OBS_PLUGIN_PATH "../../obs-plugins/64bit"\n#define OBS_PLUGIN_DESTINATION "obs-plugins/64bit"\n#define OBS_RELEASE_CANDIDATE 0\n#define OBS_BETA 0\n';

function matchesManifestHash(file, hash) {
  if (typeof hash !== 'string') return false;
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const candidates = [text];
  // Historical receipts may precede an editor adding ONE final newline.
  // Never trim whitespace or collapse multiple terminal newlines.
  if (!text.endsWith('\n')) candidates.push(text + '\n');
  else if (!text.endsWith('\n\n')) candidates.push(text.slice(0, -1));
  return candidates.some(candidate => [candidate, candidate.replace(/\n/g, '\r\n')]
    .some(value => digest(Buffer.from(value)) === hash.toLowerCase()));
}

// No ABI/name heuristics: ignore only the PE checksum, security directory and a
// structurally valid terminal WIN_CERTIFICATE table. All other bytes must match.
function normalizePe(bytes) {
  const bounds = (offset, size) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > bytes.length) fail('malformed PE bounds');
  };
  bounds(0, 64);
  if (bytes.toString('ascii', 0, 2) !== 'MZ') fail('missing DOS signature');
  const pe = bytes.readUInt32LE(60);
  bounds(pe, 24);
  if (bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' || bytes.readUInt16LE(pe + 4) !== 0x8664) fail('not an x64 PE');
  const optional = pe + 24;
  const optionalSize = bytes.readUInt16LE(pe + 20);
  bounds(optional, optionalSize);
  if (optionalSize < 152 || bytes.readUInt16LE(optional) !== 0x20b || bytes.readUInt32LE(optional + 108) < 5) fail('invalid PE32+ header');
  const security = optional + 112 + 32;
  const certificate = bytes.readUInt32LE(security);
  const size = bytes.readUInt32LE(security + 4);
  const sections = optional + optionalSize;
  const count = bytes.readUInt16LE(pe + 6);
  if (!count) fail('missing PE sections');
  bounds(sections, count * 40);
  const headersEnd = sections + count * 40;
  const headersSize = bytes.readUInt32LE(optional + 60);
  if (headersSize < headersEnd) fail('invalid PE headers size');
  bounds(0, headersSize);
  let imageEnd = headersSize;
  for (let i = 0; i < count; i++) {
    const section = sections + i * 40;
    const length = bytes.readUInt32LE(section + 16);
    const offset = bytes.readUInt32LE(section + 20);
    if (length) {
      if (offset < headersSize) fail('PE section overlaps headers');
      bounds(offset, length);
      imageEnd = Math.max(imageEnd, offset + length);
    }
  }
  if (!!certificate !== !!size) fail('partial certificate directory');
  if (certificate) {
    if (certificate % 8 || certificate < imageEnd || certificate + size !== bytes.length) fail('nonterminal certificate table');
    bounds(certificate, size);
    let cursor = certificate;
    while (cursor < bytes.length) {
      bounds(cursor, 8);
      const length = bytes.readUInt32LE(cursor);
      if (length < 8 || cursor + length > bytes.length || bytes.readUInt16LE(cursor + 4) !== 0x200
        || bytes.readUInt16LE(cursor + 6) !== 2) fail('invalid WIN_CERTIFICATE');
      const end = cursor + Math.ceil(length / 8) * 8;
      if (end > bytes.length || bytes.subarray(cursor + length, end).some(byte => byte !== 0)) fail('invalid certificate padding');
      cursor = end;
    }
  }
  const normalized = Buffer.from(bytes.subarray(0, certificate || bytes.length));
  normalized.fill(0, optional + 64, optional + 68);
  normalized.fill(0, security, security + 8);
  return normalized;
}

function assertSignerOnlyDifference(official, sdk) {
  if (!normalizePe(official).equals(normalizePe(sdk))) fail('FFmpeg executable bytes differ beyond Authenticode');
}

function assertPlain(file, directory = false) {
  for (let ancestor = path.resolve(file); ; ancestor = path.dirname(ancestor)) {
    const stat = fs.lstatSync(ancestor);
    if (stat.isSymbolicLink()) fail(`linked path ${ancestor}`);
    if (path.dirname(ancestor) === ancestor) break;
  }
  const stat = fs.lstatSync(file);
  if (directory ? !stat.isDirectory() : !stat.isFile()) fail(`invalid file type ${file}`);
  return stat;
}

function inventory(directory, prefix = '', ignoreGit = false) {
  assertPlain(directory, true);
  return fs.readdirSync(directory).flatMap(name => {
    if (ignoreGit && name === '.git') return [];
    const relative = prefix ? `${prefix}/${name}` : name;
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) fail(`linked inventory ${file}`);
    if (stat.isDirectory()) return inventory(file, relative, ignoreGit);
    assertPlain(file);
    return [{ path: relative, bytes: stat.size, sha256: digest(fs.readFileSync(file)), from: file }];
  }).sort((a, b) => a.path.localeCompare(b.path));
}

function compareInventory(actual, expected, label) {
  if (!Array.isArray(expected)) fail(`${label} inventory must be an array`);
  const map = new Map(expected.map(entry => [entry.path, entry]));
  if (map.size !== expected.length || actual.length !== map.size || new Set(actual.map(entry => entry.path)).size !== actual.length) fail(`${label} inventory mismatch`);
  for (const entry of actual) {
    const origin = map.get(entry.path);
    if (!origin || origin.bytes !== entry.bytes || origin.sha256 !== entry.sha256) fail(`${label} origin mismatch: ${entry.path}`);
  }
}

function withArchive(spec, inputs, action) {
  const archive = path.join(inputs, 'cache', spec.file);
  if (assertPlain(archive).size !== spec.bytes || digest(fs.readFileSync(archive)) !== spec.sha256) fail('archive pin mismatch');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-official-origin-'));
  try {
    const entries = execFileSync('tar.exe', ['-tf', archive], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
    if (!entries.length || entries.some(entry => /(^[/\\]|:|(^|[/\\])\.\.([/\\]|$))/.test(entry))) fail('unsafe archive entry');
    execFileSync('tar.exe', ['-xf', archive, '-C', temporary], { windowsHide: true });
    return action(temporary);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function verifyArchiveOrigin(spec, inputs, directory) {
  return withArchive(spec, inputs, origin => compareInventory(inventory(directory), inventory(origin), 'archive'));
}

function verifyPinnedArchiveInventory(spec, inputs, directory) {
  const archive = path.join(inputs, 'cache', spec.file);
  if (assertPlain(archive).size !== spec.bytes || digest(fs.readFileSync(archive)) !== spec.sha256) fail('archive pin mismatch');
  if (!/^[a-f0-9]{64}$/.test(spec.inventorySha256 || '')) fail('missing archive inventory pin');
  // Canonical full inventory, independently pinned from the fixed archive.
  // Local receipts, timestamps and sizes alone are never a trust root.
  const entries = inventory(directory).map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (new Set(entries.map(entry => entry.path.toLowerCase())).size !== entries.length
    || digest(Buffer.from(JSON.stringify(entries))) !== spec.inventorySha256) fail('archive inventory pin mismatch');
}

function verifyInputs(inputs, pins) {
  assertPlain(inputs, true);
  const identity = readJson(path.join(inputs, 'setup-owner.json'));
  if (identity.owner !== 'setup-obs-official.ps1' || identity.schemaVersion !== 1
    || !matchesManifestHash(path.join(root, 'scripts', 'obs-official-inputs.json'), identity.manifestSha256)
    || !matchesManifestHash(path.join(root, 'scripts', 'obs-bridge-setup-inputs.json'), identity.commonManifestSha256)) fail('setup identity mismatch');
  for (const name of ['official-original', 'prebuilt', 'qt6', 'sdk', 'node-sdk', 'json', 'preview-resources']) {
    const receipt = readJson(path.join(inputs, `${name}.receipt.json`));
    compareInventory(inventory(path.join(inputs, name)), Array.isArray(receipt) ? receipt : [receipt], name);
  }
  const json = readJson(path.join(root, 'scripts', 'obs-bridge-setup-inputs.json')).json;
  const jsonFile = path.join(inputs, 'json', 'nlohmann', 'json.hpp');
  if (assertPlain(jsonFile).size !== json.bytes || digest(fs.readFileSync(jsonFile)) !== json.sha256
    || inventory(path.join(inputs, 'json')).length !== 1) fail('JSON origin pin mismatch');
  const source = path.join(inputs, 'obs-source');
  inventory(source, '', true);
  const git = args => execFileSync('git.exe', ['-C', source, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  if (git(['rev-parse', 'HEAD']) !== pins.source.commit || git(['rev-parse', `${pins.source.tag}^{commit}`]) !== pins.source.commit
    || git(['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(['submodule', 'status', '--recursive']).split('\n').some(line => line && !/^[a-f0-9]{40} /.test(line.trim()))) fail('SDK source pin/clean inventory mismatch');
  const buildspec = readJson(path.join(source, 'buildspec.json'));
  if (buildspec.dependencies.prebuilt.version !== pins.dependencies.prebuilt.version
    || buildspec.dependencies.prebuilt.hashes['windows-x64'] !== pins.dependencies.prebuilt.sha256) fail('SDK dependency buildspec mismatch');
  if (buildspec.dependencies.qt6.version !== pins.dependencies.qt6.version
    || buildspec.dependencies.qt6.hashes['windows-x64'] !== pins.dependencies.qt6.sha256) fail('Qt dependency buildspec mismatch');
  const headers = inventory(path.join(source, 'libobs')).filter(entry => /\.h$/.test(entry.path)
    && (!entry.path.includes('/') || /^(callback|graphics|media-io|util)\//.test(entry.path)));
  for (const entry of headers) {
    if (digest(fs.readFileSync(path.join(inputs, 'sdk', 'include', entry.path))) !== entry.sha256) fail(`SDK header origin mismatch ${entry.path}`);
  }
  for (const name of ['pthread.h', 'sched.h', 'semaphore.h']) {
    if (!fs.readFileSync(path.join(source, 'deps', 'w32-pthreads', name)).equals(fs.readFileSync(path.join(inputs, 'sdk', 'include', name)))) fail('pthread header origin mismatch');
  }
  if (fs.readFileSync(path.join(inputs, 'sdk', 'include', 'obsconfig.h'), 'utf8') !== configHeader) fail('SDK config mismatch');
  const headerNames = new Set([...headers.map(entry => entry.path), 'pthread.h', 'sched.h', 'semaphore.h', 'obsconfig.h']);
  const sdkHeaders = inventory(path.join(inputs, 'sdk', 'include'));
  if (sdkHeaders.length !== headerNames.size || sdkHeaders.some(entry => !headerNames.has(entry.path))) fail('SDK header inventory mismatch');
}

function expectedRuntime(inputs, pins) {
  const original = path.join(inputs, 'official-original');
  const deps = path.join(inputs, 'prebuilt');
  // Check all bytes, additions and omissions against independently fixed archive
  // inventories, without extracting thousands of temporary files on every build.
  verifyPinnedArchiveInventory(pins.runtime, inputs, original);
  verifyPinnedArchiveInventory(pins.dependencies.prebuilt, inputs, deps);
  verifyPinnedArchiveInventory(pins.dependencies.qt6, inputs, path.join(inputs, 'qt6'));
  verifyQtRuntime(original, path.join(inputs, 'qt6'));
  for (const file of pins.ffmpegLibraries) assertSignerOnlyDifference(
    fs.readFileSync(path.join(original, 'bin', '64bit', file)), fs.readFileSync(path.join(deps, 'bin', file)));
  const excluded = new Set(pins.excludedModules.flatMap(name => ['dll', 'pdb'].map(ext => `obs-plugins/64bit/${name}.${ext}`)));
  const entries = inventory(original).filter(entry => !excluded.has(entry.path));
  const add = (from, destination, spec) => {
    const stat = assertPlain(from);
    const sha256 = digest(fs.readFileSync(from));
    if (spec && (sha256 !== spec.sha256 || stat.size !== spec.bytes)) fail(`overlay pin mismatch ${destination}`);
    if (entries.some(entry => entry.path.toLowerCase() === destination.toLowerCase())) fail(`overlay collides with official file ${destination}`);
    entries.push({ path: destination, bytes: stat.size, sha256, from });
  };
  for (const file of pins.dependencyExecutables) add(path.join(deps, 'bin', file), `bin/64bit/${file}`);
  const preview = readJson(path.join(root, 'scripts', 'obs-upstream-preview-inputs.json'));
  for (const spec of preview.files) add(path.join(inputs, 'preview-resources', spec.destination),
    spec.destination.endsWith('LICENSE') ? `licenses/preview-${spec.destination}` : `bin/64bit/resources/${spec.destination}`, spec);
  for (const entry of inventory(path.join(deps, 'licenses'))) add(entry.from, `licenses/prebuilt/${entry.path}`);
  const qtLicenses = inventory(path.join(inputs, 'qt6', 'licenses'));
  if (!qtLicenses.length) fail('Qt license inventory is empty');
  for (const entry of qtLicenses) add(entry.from, `licenses/qt6/${entry.path}`);
  const source = path.join(inputs, 'obs-source');
  for (const entry of inventory(source, '', true).filter(entry => /(?:licen[cs]e|copying|copyright|notice|patents|trademark|credits|authors|commitment)/i.test(path.basename(entry.path))
    || ['buildspec.json', '.gitmodules'].includes(entry.path))) add(entry.from, `licenses/sdk/${entry.path}`);
  return entries;
}

function provenance(pins, entries) {
  return { schemaVersion: 1, supplier: 'official', version: pins.source.tag,
    sdkSourceCommit: pins.source.commit, runtimeArchiveSha256: pins.runtime.sha256,
    excludedModules: pins.excludedModules, releaseReady: false,
    obsSha256: entries.find(entry => entry.path === 'bin/64bit/obs.dll').sha256,
    muxHelperSha256: entries.find(entry => entry.path === 'bin/64bit/obs-ffmpeg-mux.exe').sha256,
    vstHost: 'qt6-main-thread-v1',
    vstAssets: entries.filter(entry => vstRuntimeAssets.includes(entry.path))
      .map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 })) };
}

// Runtime code comes exclusively from the official OBS archive. The separate
// fixed SDK supplies headers/import libraries, never replacement runtime DLLs.
const vstRuntimeAssets = ['obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
  'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll'];
function verifyQtRuntime(original, sdk) {
  for (const file of vstRuntimeAssets) assertPlain(path.join(original, file));
  for (const name of ['Core', 'Gui', 'Widgets']) {
    assertSignerOnlyDifference(fs.readFileSync(path.join(original, 'bin', '64bit', `Qt6${name}.dll`)),
      fs.readFileSync(path.join(sdk, 'bin', `Qt6${name}.dll`)));
  }
}

function validateSpoutInputs(inputs) {
  if (inputs.schema !== 3 || inputs.releaseReady !== false || inputs.compiledPlugin !== 'obs-plugins/64bit/win-spout.dll'
    || ![inputs.pluginSource, inputs.sdkSource].every(spec => spec && /^https:\/\/github\.com\/[\w-]+\/[\w-]+$/.test(spec.repository)
      && /^[a-f0-9]{40}$/.test(spec.revision)) || inputs.sdkSource.path !== 'deps/Spout2'
    || Object.hasOwn(inputs, 'baselinePackage') || Object.hasOwn(inputs, 'baselineArchive')
    || JSON.stringify(inputs.inputIdentity) !== JSON.stringify({ provider: 'pinned-spout-source',
      pluginRevision: inputs.pluginSource.revision, sdkRevision: inputs.sdkSource.revision })
    || !Array.isArray(inputs.files) || !inputs.files.length) fail('invalid Spout inputs');
  const destinations = new Set(['bin/64bit/spout-provenance.json', inputs.compiledPlugin]);
  const sources = new Set();
  const safe = value => typeof value === 'string' && value.length > 0 && !/[\\:<>"|?*]/.test(value)
    && ![...value].some(character => character.charCodeAt(0) < 32)
    && value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part)
      && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
  for (const file of inputs.files) {
    if (!safe(file.source) || !safe(file.destination) || !['sdk', 'source', 'license'].includes(file.origin)
      || !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) fail('unsafe Spout asset');
    const destination = file.destination.toLowerCase();
    const source = `${file.origin}/${file.source}`.toLowerCase();
    if (destinations.has(destination) || sources.has(source)) fail('duplicate Spout asset');
    if (file.origin === 'license' ? !destination.startsWith('licenses/spout/')
      : !/^(obs-plugins\/64bit\/|bin\/64bit\/|data\/obs-plugins\/win-spout\/locale\/)/.test(destination)) fail('invalid Spout destination');
    if (file.origin === 'sdk' && (!/^BUILD\/Binaries\/x64\/(Spout|SpoutDX|SpoutLibrary)\.dll$/.test(file.source)
      || file.destination !== `bin/64bit/${path.posix.basename(file.source)}`)) fail('invalid Spout SDK asset');
    if (file.origin === 'source' && (!/^data\/locale\/[\w-]+\.ini$/.test(file.source)
      || file.destination !== `data/obs-plugins/win-spout/locale/${path.posix.basename(file.source)}`)) fail('invalid Spout locale');
    destinations.add(destination);
    sources.add(source);
  }
  for (const destination of destinations) {
    if ([...destinations].some(other => other !== destination && other.startsWith(destination + '/'))) fail('Spout path overlap');
  }
  return inputs;
}

function verifyOfficialSpout(runtimeRoot, obsSha256, inputsPath = path.join(root, 'native', 'obs-bridge', 'official', 'spout-inputs.json'),
  deployScript = path.join(root, 'native', 'obs-bridge', 'official', 'deploy-official-spout.ps1'), { prepared = false } = {}) {
  const inputs = validateSpoutInputs(readJson(inputsPath));
  const marker = path.join(runtimeRoot, 'bin', '64bit', 'spout-provenance.json');
  assertPlain(inputsPath);
  assertPlain(deployScript);
  assertPlain(marker);
  const receipt = readJson(marker);
  if (receipt.schema !== inputs.schema || receipt.inputsSha256 !== digest(fs.readFileSync(inputsPath))
    || receipt.deployScriptSha256 !== digest(fs.readFileSync(deployScript)) || receipt.builtObsSha256 !== obsSha256
    || receipt.releaseReady !== false || Object.hasOwn(receipt, 'baselinePackage')
    || JSON.stringify(receipt.inputIdentity) !== JSON.stringify(inputs.inputIdentity)
    || JSON.stringify(receipt.files) !== JSON.stringify(inputs.files)) fail('Spout provenance mismatch');
  const obs = path.join(runtimeRoot, 'bin', '64bit', 'obs.dll');
  assertPlain(obs);
  if (digest(fs.readFileSync(obs)) !== obsSha256) fail('Spout OBS mismatch');
  for (const file of inputs.files) {
    const installed = path.join(runtimeRoot, file.destination);
    if (assertPlain(installed).size !== file.size || digest(fs.readFileSync(installed)) !== file.sha256) fail(`Spout asset mismatch ${file.destination}`);
  }
  const entries = inputs.files.map(file => ({ path: file.destination, bytes: file.size, sha256: file.sha256 }));
  if (receipt.compiled) {
    const compiled = receipt.compiled;
    if (compiled.path !== inputs.compiledPlugin || !Number.isSafeInteger(compiled.bytes) || compiled.bytes <= 0
      || !/^[a-f0-9]{64}$/.test(compiled.sha256) || compiled.releaseReady !== false) fail('invalid compiled Spout inventory');
    const installed = path.join(runtimeRoot, compiled.path);
    if (assertPlain(installed).size !== compiled.bytes || digest(fs.readFileSync(installed)) !== compiled.sha256) fail('compiled Spout asset mismatch');
    entries.push({ path: compiled.path, bytes: compiled.bytes, sha256: compiled.sha256 });
  } else if (!prepared) fail('Spout plugin has not been compiled');
  return entries;
}

// Only the exact overlay deployed before source compilation was introduced is
// migratable. Do not trust a mutable legacy receipt as the inventory authority.
function verifyLegacyOfficialSpout(runtimeRoot, obsSha256) {
  const pins = validateSpoutInputs(readJson(path.join(root, 'native', 'obs-bridge', 'official', 'spout-inputs.json')));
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
  const expected = { schema: 1, baselinePackage: '@streamlabs/obs-studio-node@0.25.56', builtObsSha256: obsSha256,
    inputsSha256: '76a8ce854d60affbd9dbe39c917b1314675c0e3d5a44e99d61f39a94af786e1d',
    deployScriptSha256: 'cf748b2e63e4e9cbb7e159439692c6aab9fe678224b14a5862fee61292fbe545', files };
  const marker = path.join(runtimeRoot, 'bin', '64bit', 'spout-provenance.json');
  assertPlain(marker);
  const receipt = readJson(marker);
  if (JSON.stringify(receipt) !== JSON.stringify(expected)) fail('legacy Spout provenance mismatch');
  for (const file of files) {
    const installed = path.join(runtimeRoot, file.destination);
    if (assertPlain(installed).size !== file.size || digest(fs.readFileSync(installed)) !== file.sha256) fail(`legacy Spout asset mismatch ${file.destination}`);
  }
  return files.map(file => ({ path: file.destination, bytes: file.size, sha256: file.sha256 }));
}

function verifyOfficialRuntime(inputs, runtimeRoot, { prepare = false, beforeSpout = false, legacySpout = false, beforePlugins = false, prepared = false, checkBuild = true } = {}) {
  const pins = readJson(path.join(root, 'scripts', 'obs-official-inputs.json'));
  verifyInputs(inputs, pins);
  const entries = expectedRuntime(inputs, pins);
  const runtime = path.join(runtimeRoot, 'bin', '64bit');
  const marker = path.join(runtime, 'official-runtime-provenance.json');
  const receipt = provenance(pins, entries);
  if (prepare) {
    assertPlain(runtimeRoot, true);
    if (fs.readdirSync(runtimeRoot).length) fail('prepare destination must be empty');
    for (const entry of entries) {
      const destination = path.join(runtimeRoot, entry.path);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(entry.from, destination);
    }
    fs.writeFileSync(marker, JSON.stringify(receipt, null, 2) + '\n');
    return receipt;
  }
  const actualReceipt = readJson(marker);
  if (JSON.stringify(actualReceipt) !== JSON.stringify(receipt)) fail('official provenance mismatch');
  const rtvcInputsPath = path.join(root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json');
  verifyUpstreamRtvc(runtimeRoot, runtime, receipt.obsSha256, rtvcInputsPath,
    path.join(root, 'native', 'obs-bridge', 'official', 'deploy-official-rtvc.ps1'));
  const rtvc = readJson(rtvcInputsPath);
  for (const file of rtvc.files) {
    const destination = file.destination.replace(/\\/g, '/');
    const target = destination.startsWith('obs-plugins/') ? destination : `bin/64bit/${destination}`;
    if (entries.some(entry => entry.path.toLowerCase() === target.toLowerCase())) fail('RTVC overlay collision');
    entries.push({ path: target, bytes: file.size, sha256: file.sha256 });
  }
  // Migration accepts only an intact base+RTVC tree or the fixed legacy overlay.
  // Current/altered overlays must never be silently rebuilt.
  const spoutMarker = 'bin/64bit/spout-provenance.json';
  if (beforeSpout) {
    if (fs.existsSync(path.join(runtimeRoot, spoutMarker))) fail('Spout receipt already exists');
  } else {
    const spoutEntries = legacySpout ? verifyLegacyOfficialSpout(runtimeRoot, receipt.obsSha256)
      : verifyOfficialSpout(runtimeRoot, receipt.obsSha256, undefined, undefined, { prepared });
    for (const entry of spoutEntries) {
      if (entries.some(other => other.path.toLowerCase() === entry.path.toLowerCase())) fail('Spout overlay collision');
      entries.push(entry);
    }
  }
  const files = inventory(runtimeRoot);
  const pluginsMarker = 'bin/64bit/plugins-provenance.json';
  if (!beforeSpout && !legacySpout && !beforePlugins) {
    for (const entry of require('./obs-bridge-plugins').verify(inputs, runtimeRoot, { prepared, checkBuild })) {
      if (entries.some(other => other.path.toLowerCase() === entry.path.toLowerCase())) fail('plugin overlay collision');
      entries.push(entry);
    }
  } else if (beforePlugins && fs.existsSync(path.join(runtimeRoot, pluginsMarker))) fail('plugins receipt already exists');
  compareInventory(files.filter(entry => !['bin/64bit/official-runtime-provenance.json', 'bin/64bit/rtvc-provenance.json',
    ...(beforeSpout ? [] : [spoutMarker]), ...(!beforeSpout && !legacySpout && !beforePlugins ? [pluginsMarker] : [])].includes(entry.path)), entries, 'prepared runtime');
  if (!beforeSpout && !legacySpout) verifySpoutBuild(inputs, runtimeRoot, { prepared, checkBuild, previousVerifier: beforePlugins });
  return { pins, provenance: receipt, files };
}

function verifySpoutSource(inputs, inputsPath = path.join(root, 'native', 'obs-bridge', 'official', 'spout-inputs.json')) {
  assertPlain(inputsPath);
  const pins = validateSpoutInputs(readJson(inputsPath));
  const source = path.join(inputs, 'spout-source');
  const git = (directory, args) => execFileSync('git.exe', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  const check = (directory, spec) => {
    inventory(directory, '', true);
    if (git(directory, ['rev-parse', 'HEAD']) !== spec.revision
      || git(directory, ['remote', 'get-url', 'origin']).replace(/\.git$/, '') !== spec.repository
      || git(directory, ['status', '--porcelain', '--untracked-files=all', '--ignored'])
      || git(directory, ['submodule', 'status', '--recursive']).split('\n').some(line => line && !/^[a-f0-9]{40} /.test(line.trim()))) fail('Spout source pin/clean mismatch');
    // Parent git status does not report ignored/untracked files inside submodules.
    const modules = git(directory, ['submodule', 'foreach', '--quiet', '--recursive', 'git status --porcelain --untracked-files=all --ignored']);
    if (modules) fail('Spout recursive source is dirty');
  };
  check(source, pins.pluginSource);
  const sdk = path.join(source, pins.sdkSource.path);
  check(sdk, pins.sdkSource);
  const modules = git(source, ['submodule', 'status', '--recursive']).split('\n').filter(Boolean);
  if (modules.length !== 1 || !modules[0].startsWith(`${pins.sdkSource.revision} ${pins.sdkSource.path} `)
    || git(source, ['ls-tree', 'HEAD', pins.sdkSource.path]) !== `160000 commit ${pins.sdkSource.revision}\t${pins.sdkSource.path}`) fail('Spout recursive identity mismatch');
  const receiptPath = path.join(inputs, 'spout-source.receipt.json');
  assertPlain(receiptPath);
  const receipt = readJson(receiptPath);
  if (JSON.stringify(receipt.pluginSource) !== JSON.stringify(pins.pluginSource)
    || JSON.stringify(receipt.sdkSource) !== JSON.stringify(pins.sdkSource)) fail('Spout acquisition receipt mismatch');
  const files = inventory(source, '', true);
  compareInventory(files, receipt.files, 'Spout source');
  // Independently pinned helpers come from the fixed SDK; locales from the
  // fixed plugin checkout. No installed OSN assets participate in preparation.
  for (const file of pins.files.filter(file => ['sdk', 'source'].includes(file.origin))) {
    const origin = path.join(file.origin === 'sdk' ? sdk : source, file.source);
    if (assertPlain(origin).size !== file.size || digest(fs.readFileSync(origin)) !== file.sha256) fail('Spout source asset origin mismatch');
  }
  for (const file of pins.files.filter(file => file.origin === 'license')) {
    const directory = file.source.includes('obs-spout2-plugin') ? source : sdk;
    assertPlain(path.join(directory, 'LICENSE'));
    // Spout2 declares text=auto: Windows can check out CRLF even with autocrlf
    // disabled. Compare the immutable HEAD blob, not normalized working bytes.
    // The clean checkout and its exact inventory were independently checked above.
    const origin = execFileSync('git.exe', ['-C', directory, 'show', 'HEAD:LICENSE'], { windowsHide: true });
    if (origin.length !== file.size || digest(origin) !== file.sha256) fail('Spout license source mismatch');
  }
  return { pins, source, files: files.map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 })) };
}

function spoutBuildOrigin(inputs, runtimeRoot) {
  const { pins, files } = verifySpoutSource(inputs);
  const hashed = file => { assertPlain(file); return digest(fs.readFileSync(file)); };
  return { pluginSource: pins.pluginSource, sdkSource: pins.sdkSource, sourceInventorySha256: digest(Buffer.from(JSON.stringify(files))),
    sdkInventorySha256: digest(Buffer.from(JSON.stringify(inventory(path.join(inputs, 'sdk')).map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 }))))),
    obsSha256: hashed(path.join(runtimeRoot, 'bin', '64bit', 'obs.dll')),
    recipeSha256: hashed(path.join(root, 'native', 'obs-bridge', 'official', 'spout-build.cmake')),
    verifierSha256: hashed(__filename), toolchain: 'MSVC-14.44.35207/WindowsSDK-10.0.26100.0', releaseReady: false };
}

function verifySpoutBuild(inputs, runtimeRoot, { prepared = false, checkBuild = true, previousVerifier = false } = {}) {
  const receipt = readJson(path.join(runtimeRoot, 'bin', '64bit', 'spout-provenance.json'));
  const origin = spoutBuildOrigin(inputs, runtimeRoot);
  // Exact pre-plugin verifier, only for fully verified one-way migration.
  if (previousVerifier) origin.verifierSha256 = '84456ae60e077f4662082470e7c6d220f455b243d77c1d206623b5c7346980bb';
  if (!receipt.compiled) { if (prepared) return; fail('Spout plugin has not been compiled'); }
  if (JSON.stringify(receipt.compiled.origin) !== JSON.stringify(origin)) fail('compiled Spout origin mismatch');
  const built = path.join(path.dirname(runtimeRoot), 'official-spout', 'win-spout.dll');
  if (checkBuild && (assertPlain(built).size !== receipt.compiled.bytes || digest(fs.readFileSync(built)) !== receipt.compiled.sha256)) fail('compiled Spout build inventory mismatch');
}

function recordSpoutBuild(inputs, runtimeRoot, built) {
  if (path.resolve(built) !== path.join(path.dirname(runtimeRoot), 'official-spout', 'win-spout.dll')) fail('invalid Spout build output');
  // Validate old runtime/receipt before replacing a generated asset. Altered or
  // stale origins require inspection, never silent repair.
  verifyOfficialRuntime(inputs, runtimeRoot, { prepared: true, checkBuild: false });
  assertPlain(built);
  const bytes = fs.readFileSync(built);
  normalizePe(bytes); // Require an actual x64 module, not a fixture/text file.
  const marker = path.join(runtimeRoot, 'bin', '64bit', 'spout-provenance.json');
  const receipt = readJson(marker);
  const pins = validateSpoutInputs(readJson(path.join(root, 'native', 'obs-bridge', 'official', 'spout-inputs.json')));
  const compiled = { path: pins.compiledPlugin, bytes: bytes.length, sha256: digest(bytes), releaseReady: false,
    origin: spoutBuildOrigin(inputs, runtimeRoot) };
  if (JSON.stringify(receipt.compiled) === JSON.stringify(compiled)) return;
  const target = path.join(runtimeRoot, pins.compiledPlugin);
  if (fs.existsSync(target)) assertPlain(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(built, target);
  receipt.compiled = compiled;
  fs.writeFileSync(marker, JSON.stringify(receipt, null, 2) + '\n');
  verifyOfficialRuntime(inputs, runtimeRoot, { prepared: true, checkBuild: false });
}

module.exports = { normalizePe, assertSignerOnlyDifference, compareInventory, verifyArchiveOrigin, verifyOfficialRuntime,
  verifyPinnedArchiveInventory,
  configHeader, matchesManifestHash, validateSpoutInputs, verifyOfficialSpout, verifySpoutSource, verifySpoutBuild,
  spoutBuildOrigin, verifyLegacyOfficialSpout, spoutSourceInventory, assertPlain, verifyQtRuntime, vstRuntimeAssets };

if (require.main === module) {
  const [command, inputs, runtime, built] = process.argv.slice(2);
  if (command === 'spout-source-receipt' && inputs) {
    const pins = validateSpoutInputs(readJson(path.join(root, 'native', 'obs-bridge', 'official', 'spout-inputs.json')));
    process.stdout.write(JSON.stringify({ pluginSource: pins.pluginSource, sdkSource: pins.sdkSource,
      files: spoutSourceInventory(path.resolve(inputs)) }, null, 2) + '\n');
  } else if (command === 'verify-spout-source' && inputs) verifySpoutSource(path.resolve(inputs));
  else if (command === 'record-spout' && inputs && runtime && built) recordSpoutBuild(path.resolve(inputs), path.resolve(runtime), path.resolve(built));
  else {
    if (!['prepare', 'verify', 'verify-prepared', 'verify-before-spout', 'verify-legacy-spout', 'verify-before-plugins'].includes(command) || !inputs || !runtime) fail('invalid official command/arguments');
    verifyOfficialRuntime(path.resolve(inputs), path.resolve(runtime), { prepare: command === 'prepare',
      beforeSpout: command === 'verify-before-spout', legacySpout: command === 'verify-legacy-spout', beforePlugins: command === 'verify-before-plugins',
      prepared: ['verify-prepared', 'verify-before-plugins'].includes(command) });
  }
}

function spoutSourceInventory(source) {
  return inventory(source, '', true).map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 }));
}
