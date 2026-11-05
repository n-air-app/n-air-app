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

function verifyInputs(inputs, pins) {
  assertPlain(inputs, true);
  const identity = readJson(path.join(inputs, 'setup-owner.json'));
  if (identity.owner !== 'setup-obs-official.ps1' || identity.schemaVersion !== 1
    || !matchesManifestHash(path.join(root, 'scripts', 'obs-official-inputs.json'), identity.manifestSha256)
    || !matchesManifestHash(path.join(root, 'scripts', 'obs-bridge-setup-inputs.json'), identity.commonManifestSha256)) fail('setup identity mismatch');
  for (const name of ['official-original', 'prebuilt', 'sdk', 'node-sdk', 'json', 'preview-resources']) {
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
  // Receipts alone are mutable. Re-extract the full pinned archives into private
  // temporary directories and compare every origin, including absent/extra files.
  verifyArchiveOrigin(pins.runtime, inputs, original);
  verifyArchiveOrigin(pins.dependencies.prebuilt, inputs, deps);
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
    muxHelperSha256: entries.find(entry => entry.path === 'bin/64bit/obs-ffmpeg-mux.exe').sha256 };
}

function verifyOfficialRuntime(inputs, runtimeRoot, { prepare = false } = {}) {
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
  const files = inventory(runtimeRoot);
  compareInventory(files.filter(entry => !['bin/64bit/official-runtime-provenance.json', 'bin/64bit/rtvc-provenance.json'].includes(entry.path)), entries, 'prepared runtime');
  return { pins, provenance: receipt, files };
}

if (require.main === module) {
  const [command, inputs, runtime] = process.argv.slice(2);
  if (!['prepare', 'verify'].includes(command) || !inputs || !runtime) fail('usage: prepare|verify inputs runtimeRoot');
  verifyOfficialRuntime(path.resolve(inputs), path.resolve(runtime), { prepare: command === 'prepare' });
}

module.exports = { normalizePe, assertSignerOnlyDifference, compareInventory, verifyArchiveOrigin, verifyOfficialRuntime, configHeader, matchesManifestHash };
