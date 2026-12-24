'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digest = file => { assertNoLinks(file); return hash(fs.readFileSync(file)); };
const json = file => { assertNoLinks(file); return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); };
function assertNoLinks(file) {
  for (let cursor = path.resolve(file); ; cursor = path.dirname(cursor)) {
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error(`Refusing reparse point: ${cursor}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (path.dirname(cursor) === cursor) break;
  }
}
function requireFile(file) {
  if (!fs.statSync(file).isFile()) throw new Error(`Required file: ${file}`);
}
function assertTree(directory) {
  assertNoLinks(directory);
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Required directory: ${directory}`);
  for (const name of fs.readdirSync(directory)) {
    const file = path.join(directory, name);
    assertNoLinks(file);
    if (fs.lstatSync(file).isDirectory()) assertTree(file);
    else requireFile(file);
  }
}
function relative(value) {
  if (typeof value !== 'string' || !value || /[:<>"|?*]/.test(value) || [...value].some(character => character.charCodeAt(0) < 32)
    || value.split(/[\\/]/).some(part => !part || ['.', '..'].includes(part) || /[. ]$/.test(part)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error(`Unsafe relative path: ${value}`);
  return value.replace(/\\/g, '/');
}
function separate(a, b) {
  const left = path.resolve(a).toLowerCase();
  const right = path.resolve(b).toLowerCase();
  if (left === right || left.startsWith(right + path.sep) || right.startsWith(left + path.sep)) throw new Error('Inputs/build/runtime must not overlap');
}
function writeJson(file, value, exclusive = true) {
  assertNoLinks(file);
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: exclusive ? 'wx' : 'w' });
}
function run(executable, args, options = {}) {
  // All process creation goes through an explicit executable, never shell=true.
  if (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(path.basename(executable))) throw new Error('PowerShell execution is forbidden');
  return execFileSync(executable, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options, shell: false });
}
const git = (directory, args) => run('git.exe', ['-c', 'core.longpaths=true', '-C', directory, ...args]).replace(/\r?\n$/, '');
function inventory(directory, prefix = '') {
  assertTree(directory);
  return fs.readdirSync(directory).flatMap(name => {
    const file = path.join(directory, name);
    const item = prefix + name;
    const stat = fs.lstatSync(file);
    return stat.isDirectory() ? inventory(file, item + '/') : [{ path: item, bytes: stat.size, sha256: digest(file) }];
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
function assertInventory(directory, expected) {
  const actual = inventory(directory);
  if (!Array.isArray(expected) || new Set(expected.map(item => relative(item.path).toLowerCase())).size !== expected.length
    || JSON.stringify(actual) !== JSON.stringify(expected.map(item => ({ path: item.path, bytes: item.bytes, sha256: item.sha256 }))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) throw new Error(`Modified component: ${directory}`);
}
function move(stage, destination) {
  assertTree(stage);
  assertNoLinks(destination);
  if (fs.existsSync(destination)) throw new Error(`Existing destination: ${destination}`);
  fs.renameSync(stage, destination);
}
function component(inputs, name, create) {
  const directory = path.join(inputs, name);
  const receipt = `${directory}.receipt.json`;
  const stage = `${directory}.stage`;
  assertNoLinks(directory); assertNoLinks(receipt); assertNoLinks(stage);
  if (fs.existsSync(stage)) throw new Error(`Incomplete component preserved: ${name}`);
  if (fs.existsSync(directory)) {
    const record = json(receipt); assertInventory(directory, Array.isArray(record) ? record : record.files); return directory;
  }
  if (fs.existsSync(receipt) || fs.existsSync(stage)) throw new Error(`Incomplete component preserved: ${name}`);
  fs.mkdirSync(stage);
  create(stage);
  const files = inventory(stage);
  move(stage, directory);
  writeJson(receipt, files);
  return directory;
}
function assertDownload(file, sha256, bytes) {
  assertNoLinks(file); requireFile(file);
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || fs.statSync(file).size !== bytes || digest(file) !== sha256.toLowerCase()) throw new Error(`Download pin mismatch: ${file}`);
}
function download(spec, cache, { offline = false } = {}) {
  relative(spec.file);
  if (/[\\/]/.test(spec.file) || !/^https:\/\//.test(spec.url) || !/^[a-f0-9]{64}$/i.test(spec.sha256)) throw new Error('Invalid download spec');
  const file = path.join(cache, spec.file);
  assertNoLinks(file);
  if (fs.existsSync(file)) { assertDownload(file, spec.sha256, spec.bytes); return file; }
  const partial = `${file}.download`;
  assertNoLinks(partial);
  if (fs.existsSync(partial)) throw new Error(`Incomplete download preserved: ${partial}`);
  if (offline) throw new Error(`Offline cache miss: ${file}`);
  // Reserve before curl; a failed or interrupted transaction is preserved.
  fs.closeSync(fs.openSync(partial, 'wx'));
  run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--proto', '=https', '--proto-redir', '=https', spec.url, '--output', partial]);
  assertDownload(partial, spec.sha256, spec.bytes);
  fs.renameSync(partial, file);
  return file;
}
function nodeDownload(version, file, cache, distribution, { offline = false } = {}) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !['win-x64/node.lib', `node-v${version}-headers.tar.gz`].includes(file)
    || distribution !== 'https://nodejs.org/dist') throw new Error('Unsupported Node SDK download');
  const sums = path.join(cache, `node-${version}-SHASUMS256.txt`);
  const receipt = `${sums}.receipt.json`;
  const url = `${distribution}/v${version}/SHASUMS256.txt`;
  assertNoLinks(sums); assertNoLinks(receipt);
  if (fs.existsSync(sums)) {
    const record = json(receipt);
    if (record.url !== url) throw new Error('Node sums receipt URL mismatch');
    assertDownload(sums, record.sha256, record.bytes);
  } else {
    if (fs.existsSync(receipt) || fs.existsSync(`${sums}.download`) || offline) throw new Error('Missing/incomplete official Node sums');
    const partial = `${sums}.download`;
    assertNoLinks(partial); fs.closeSync(fs.openSync(partial, 'wx'));
    run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--proto', '=https', '--proto-redir', '=https', url, '--output', partial]);
    const bytes = fs.statSync(partial).size;
    if (bytes < 64 || bytes > 1048576) throw new Error('Invalid Node SHASUMS256 size');
    const record = { bytes, sha256: digest(partial), url };
    fs.renameSync(partial, sums); writeJson(receipt, record);
  }
  const sumsSize = fs.statSync(sums).size;
  if (sumsSize < 64 || sumsSize > 1048576) throw new Error('Invalid Node SHASUMS256 size');
  const lines = fs.readFileSync(sums, 'utf8').split(/\r?\n/).filter(line => /^[a-f0-9]{64}\s+/.test(line) && line.slice(64).trim() === file);
  if (lines.length !== 1) throw new Error(`Missing/ambiguous Node checksum: ${file}`);
  const sha256 = lines[0].slice(0, 64);
  const target = path.join(cache, `node-${version}-${file.replace(/\//g, '-')}`);
  const sizeFile = `${target}.size.json`;
  assertNoLinks(target); assertNoLinks(sizeFile);
  if (fs.existsSync(target)) {
    const size = json(sizeFile);
    if (typeof size.sha256 !== 'string' || size.sha256.toLowerCase() !== sha256 || size.url !== `${distribution}/v${version}/${file}` || size.bytes > 104857600) throw new Error('Node SDK receipt mismatch');
    assertDownload(target, sha256, size.bytes); return target;
  }
  const partial = `${target}.download`; const headers = `${target}.headers.download`;
  for (const item of [partial, headers]) { assertNoLinks(item); if (fs.existsSync(item)) throw new Error('Incomplete Node download preserved'); }
  if (fs.existsSync(sizeFile) || offline) throw new Error('Missing/incomplete Node SDK cache');
  fs.closeSync(fs.openSync(partial, 'wx')); fs.closeSync(fs.openSync(headers, 'wx'));
  run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--proto', '=https', '--proto-redir', '=https', `${distribution}/v${version}/${file}`, '--dump-header', headers, '--output', partial]);
  const lengths = [...fs.readFileSync(headers, 'utf8').matchAll(/^Content-Length:\s*(\d+)\s*$/gim)];
  const bytes = Number(lengths.at(-1)?.[1]);
  if (!bytes || bytes > 104857600) throw new Error('Invalid/missing Node Content-Length');
  assertDownload(partial, sha256, bytes);
  writeJson(sizeFile, { bytes, sha256, url: `${distribution}/v${version}/${file}` });
  fs.renameSync(partial, target); fs.unlinkSync(headers);
  return target;
}

// ZIP central directory + local header prevalidation before any extraction.
// No transitive yauzl dependency. ZIP64/encrypted/multipart/link archives fail closed.
function zipEntries(bytes, flatDll = false) {
  const bound = (offset, size) => { if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > bytes.length) throw new Error('Malformed ZIP bounds'); };
  if (bytes.length < 22) throw new Error('Truncated ZIP');
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  }
  bound(end, 22);
  if (bytes.readUInt32LE(end) !== 0x06054b50 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)
    || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw new Error('Invalid multipart ZIP');
  const count = bytes.readUInt16LE(end + 10); const size = bytes.readUInt32LE(end + 12); const start = bytes.readUInt32LE(end + 16);
  if (!count || count === 65535 || start + size !== end) throw new Error('Empty/ZIP64/invalid ZIP directory');
  const entries = []; const seen = new Map(); const ranges = []; let cursor = start; let expanded = 0;
  for (let i = 0; i < count; i++) {
    bound(cursor, 46);
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid ZIP central header');
    const flags = bytes.readUInt16LE(cursor + 8); const method = bytes.readUInt16LE(cursor + 10);
    const compressed = bytes.readUInt32LE(cursor + 20); const length = bytes.readUInt32LE(cursor + 24);
    const nameSize = bytes.readUInt16LE(cursor + 28); const extra = bytes.readUInt16LE(cursor + 30); const comment = bytes.readUInt16LE(cursor + 32);
    const attributes = bytes.readUInt32LE(cursor + 38); const local = bytes.readUInt32LE(cursor + 42);
    const crc = bytes.readUInt32LE(cursor + 16);
    bound(cursor + 46, nameSize + extra + comment);
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameSize);
    if (!(flags & 0x800) && rawName.some(byte => byte > 127)) throw new Error('Unsupported ZIP filename encoding');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(rawName);
    const directory = /\/$/.test(name); const normalized = relative(directory ? name.slice(0, -1) : name);
    const kind = (attributes >>> 16) & 0xf000;
    if (flags & ~(method === 8 ? 0x80e : 0x808) || ![0, 8].includes(method) || bytes.readUInt16LE(cursor + 34)
      || ![0, directory ? 0x4000 : 0x8000].includes(kind) || attributes & 0x400
      || (!directory && attributes & 0x10) || [length, compressed, local].includes(0xffffffff)
      || (flatDll && (directory || /[\\/]/.test(name) || !/\.dll$/.test(name)))) throw new Error('Unsafe ZIP entry');
    const key = normalized.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate ZIP entry');
    seen.set(key, directory);
    bound(local, 30);
    if (bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) throw new Error('ZIP local header mismatch');
    const localName = bytes.readUInt16LE(local + 26); const localExtra = bytes.readUInt16LE(local + 28);
    bound(local + 30, localName + localExtra + compressed);
    if (!rawName.equals(bytes.subarray(local + 30, local + 30 + localName))) throw new Error('ZIP filename mismatch');
    for (const [offset, extraLength] of [[cursor + 46 + nameSize, extra], [local + 30 + localName, localExtra]]) {
      let position = offset;
      while (position < offset + extraLength) {
        if (position + 4 > offset + extraLength) throw new Error('Malformed ZIP extra field');
        const id = bytes.readUInt16LE(position); const length = bytes.readUInt16LE(position + 2);
        if (id === 1 || position + 4 + length > offset + extraLength) throw new Error('ZIP64/malformed extra field');
        position += 4 + length;
      }
    }
    const data = local + 30 + localName + localExtra;
    let entryEnd = data + compressed;
    if (flags & 8) {
      bound(entryEnd, 12);
      if (bytes.readUInt32LE(entryEnd) === 0x08074b50) entryEnd += 4;
      bound(entryEnd, 12);
      if (bytes.readUInt32LE(entryEnd) !== crc || bytes.readUInt32LE(entryEnd + 4) !== compressed
        || bytes.readUInt32LE(entryEnd + 8) !== length) throw new Error('ZIP data descriptor mismatch');
      entryEnd += 12;
    } else if (bytes.readUInt32LE(local + 14) !== crc || bytes.readUInt32LE(local + 18) !== compressed
      || bytes.readUInt32LE(local + 22) !== length) throw new Error('ZIP local sizes/CRC mismatch');
    if (entryEnd > start || (directory && length)) throw new Error('ZIP entry overlaps central directory');
    ranges.push([local, entryEnd]);
    expanded += length;
    if (expanded > 8 * 1024 ** 3 || length > 1024 ** 3) throw new Error('ZIP expansion limit');
    entries.push({ name: normalized, directory, method, length, compressed, data, crc });
    cursor += 46 + nameSize + extra + comment;
  }
  if (cursor !== end) throw new Error('ZIP directory length mismatch');
  ranges.sort((a, b) => a[0] - b[0]);
  if (ranges.some((range, i) => i && range[0] < ranges[i - 1][1])) throw new Error('Overlapping ZIP data');
  for (const [name] of seen) {
    const parts = name.split('/'); parts.pop();
    while (parts.length) { if (seen.get(parts.join('/')) === false) throw new Error('ZIP file/parent overlap'); parts.pop(); }
  }
  return entries;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  return (crc ^ 0xffffffff) >>> 0;
}
function extract(archive, destination, { flatDll = false, inventorySha256 } = {}) {
  assertNoLinks(archive); assertTree(destination);
  if (fs.readdirSync(destination).length) throw new Error('Extraction destination must be empty');
  if (/\.zip$/i.test(archive)) {
    const bytes = fs.readFileSync(archive); const entries = zipEntries(bytes, flatDll);
    for (const entry of entries) {
      const target = path.join(destination, entry.name); assertNoLinks(target);
      const compressed = bytes.subarray(entry.data, entry.data + entry.compressed);
      const data = entry.method === 0 ? compressed : zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.length) });
      if (data.length !== entry.length || crc32(data) !== entry.crc) throw new Error('ZIP length/CRC mismatch');
      if (entry.directory) { fs.mkdirSync(target, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data, { flag: 'wx' });
    }
  } else {
    // bsdtar verbose type column is checked BEFORE extraction; links, devices,
    // sparse metadata and unknown record formats are not accepted.
    const windowsRoot = process.env.SystemRoot;
    if (!windowsRoot || !path.isAbsolute(windowsRoot)) throw new Error('Missing absolute SystemRoot for Windows tar');
    const tar = path.join(windowsRoot, 'System32', 'tar.exe');
    const names = run(tar, ['-tf', archive]).trimEnd().split(/\r?\n/);
    const types = run(tar, ['-tvf', archive]).trimEnd().split(/\r?\n/);
    if (!names.length || types.length !== names.length || types.some(line => !/^[-d]/.test(line))) throw new Error('Unsafe tar record type');
    const seen = new Map();
    for (const [index, name] of names.entries()) {
      const directory = types[index][0] === 'd'; const key = relative(name.replace(/\/$/, '')).toLowerCase();
      if (seen.has(key)) throw new Error('Duplicate tar entry');
      seen.set(key, directory);
    }
    for (const [name] of seen) {
      const parts = name.split('/'); parts.pop();
      while (parts.length) { if (seen.get(parts.join('/')) === false) throw new Error('Tar file/parent overlap'); parts.pop(); }
    }
    run(tar, ['-xf', archive, '-C', destination]);
  }
  assertTree(destination);
  if (inventorySha256 && hash(Buffer.from(JSON.stringify(inventory(destination)))) !== inventorySha256) throw new Error('Pinned archive inventory mismatch');
}
function manifestHash(file) { return hash(Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))).toUpperCase(); }
const recipes = {
  setup: ['native/obs-bridge/scripts/setup-obs-bridge.cjs', 'native/obs-bridge/official/setup-obs-official.cjs', 'native/obs-bridge/scripts/obs-bridge-setup-common.cjs', 'native/obs-bridge/plugins/rtvc/acquire.cjs',
    'native/obs-bridge/plugins/common/asset-receipt.js', 'native/obs-bridge/plugins/rtvc/verify.cjs', 'native/obs-bridge/official/obs-bridge-official.js',
    'native/obs-bridge/official/obs-upstream-preview-inputs.json',
    'native/obs-bridge/official/preview-resources/roboto.png',
    'native/obs-bridge/official/preview-resources/overflow-night-mode.png',
    'native/obs-bridge/official/preview-resources/overflow-day-mode.png',
    'native/obs-bridge/official/preview-resources/OSN-LICENSE',
    'native/obs-bridge/official/preview-resources/Roboto-LICENSE',
    'native/obs-bridge/plugins/obs-bridge-plugins.js', 'native/obs-bridge/plugins/common/plugin-deploy-common.cjs',
    'native/obs-bridge/plugins/deploy-registry.json',
    'native/obs-bridge/plugins/common/plugin-source-common.cjs', 'native/obs-bridge/plugins/common/plugin-build-common.cmake',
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
    'native/obs-bridge/plugins/rtvc/deploy.cjs', 'native/obs-bridge/plugins/spout/deploy.cjs',
    'native/obs-bridge/plugins/spout/inputs.json', 'native/obs-bridge/plugins/spout/build.cmake',
    'native/obs-bridge/plugins/spout/README.md', 'native/obs-bridge/plugins/spout/source/LICENSE',
    'native/obs-bridge/plugins/spout/source/win-spout.cpp', 'native/obs-bridge/plugins/spout/source/win-spout-source.cpp',
    'native/obs-bridge/plugins/spout/source/win-spout.h',
    'native/obs-bridge/plugins/spout/source/data/locale/en-US.ini', 'native/obs-bridge/plugins/spout/source/data/locale/zh-CN.ini',
    'native/obs-bridge/official/obs-official-config.cjs', 'native/obs-bridge/scripts/node-runtime-policy.cjs'],
  pthread: ['native/obs-bridge/official/setup-obs-official.cjs', 'native/obs-bridge/scripts/obs-bridge-setup-common.cjs', 'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/official/obs-official-config.cjs', 'native/obs-bridge/scripts/node-runtime-policy.cjs'],
  rtvc: ['native/obs-bridge/plugins/rtvc/deploy.cjs', 'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/plugins/common/plugin-deploy-common.cjs',
    'native/obs-bridge/plugins/deploy-registry.json',
    'native/obs-bridge/scripts/obs-bridge-setup-common.cjs', 'native/obs-bridge/plugins/common/asset-receipt.js', 'native/obs-bridge/plugins/rtvc/verify.cjs'],
  spout: ['native/obs-bridge/plugins/spout/deploy.cjs', 'native/obs-bridge/plugins/obs-bridge-plugins.js',
    'native/obs-bridge/plugins/common/plugin-deploy-common.cjs',
    'native/obs-bridge/plugins/deploy-registry.json',
    'native/obs-bridge/scripts/obs-bridge-setup-common.cjs', 'native/obs-bridge/plugins/common/asset-receipt.js', 'native/obs-bridge/official/obs-bridge-official.js'],
};
function recipePaths(kind) {
  if (!Object.hasOwn(recipes, kind)) throw new Error('Unknown Node recipe');
  return [...recipes[kind], ...(kind === 'setup' ? require('../plugins/ndi/inputs.json').files
    .map(file => `native/obs-bridge/plugins/ndi/source/${file}`) : [])];
}
function recipe(kind, repositoryRoot = root) {
  const files = recipePaths(kind);
  return { schema: 1, generator: files[0], files: files.map(file => ({ path: file, sha256: digest(path.join(repositoryRoot, file)) })) };
}
function assertRecipe(actual, kind) {
  if (JSON.stringify(actual) !== JSON.stringify(recipe(kind))) throw new Error(`Node ${kind} recipe mismatch`);
}
function cmakePath(value) {
  const normalized = value.replace(/\\/g, '/');
  if (/[\r\n;"$]/.test(normalized)) throw new Error('Unsafe CMake path');
  return normalized;
}
function versionAtLeast(actual, minimum) {
  const a = actual.split('.').map(Number); const b = minimum.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}
function pinnedTools(spec) {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  requireFile(vswhere);
  const installations = run(vswhere, ['-products', '*', '-version', `[${spec.visualStudioMajor}.0,${spec.visualStudioMajor + 1}.0)`, '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', 'Microsoft.VisualStudio.Component.VC.CMake.Project', '-property', 'installationPath']).trim().split(/\r?\n/).filter(Boolean);
  for (const vs of installations) {
    const devcmd = path.join(vs, 'Common7', 'Tools', 'VsDevCmd.bat');
    const cmake = path.join(vs, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin', 'cmake.exe');
    const ninja = path.join(vs, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'Ninja', 'ninja.exe');
    if (![devcmd, cmake, ninja].every(file => fs.existsSync(file))) continue;
    if (/[\r\n"%&|<>^!]/.test(devcmd) || !/^\d+(?:\.\d+)+$/.test(spec.msvcVersion) || !/^\d+(?:\.\d+)+$/.test(spec.windowsSdkVersion)) throw new Error('Unsafe VsDevCmd arguments');
    let output;
    // cmd.exe parses its own command string; CRT escaping turns quotes into literal backslashes.
    try { output = run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `call "${devcmd}" -no_logo -arch=x64 -host_arch=x64 -vcvars_ver=${spec.msvcVersion} -winsdk=${spec.windowsSdkVersion} >nul && set`], { windowsVerbatimArguments: true }); } catch { continue; }
    const env = {};
    for (const line of output.split(/\r?\n/)) { const match = /^([^=]+)=(.*)$/.exec(line); if (match) env[match[1].toUpperCase()] = match[2]; }
    if (env.VCTOOLSVERSION?.replace(/\\$/, '') !== spec.msvcVersion || env.WINDOWSSDKVERSION?.replace(/\\$/, '') !== spec.windowsSdkVersion) continue;
    const compiler = path.join(env.VCTOOLSINSTALLDIR, 'bin', 'Hostx64', 'x64', 'cl.exe');
    for (const file of [compiler, path.join(env.VCTOOLSINSTALLDIR, 'bin', 'Hostx64', 'x86', 'cl.exe'), path.join(env.WINDOWSSDKDIR, 'Include', spec.windowsSdkVersion, 'um', 'Windows.h')]) requireFile(file);
    // File version resource via declared tool binary, no configure/build.
    // CMake --version is an informational invocation during real setup only.
    const version = /cmake version (\d+\.\d+\.\d+)/.exec(run(cmake, ['--version']))?.[1];
    if (!version || !versionAtLeast(version, spec.minimumCmakeVersion)) continue;
    const environment = {};
    for (const key of ['INCLUDE', 'LIB', 'LIBPATH', 'PATH', 'WindowsSDKVersion', 'WindowsSdkDir', 'VCToolsVersion', 'VCToolsInstallDir']) {
      if (!env[key.toUpperCase()]) throw new Error(`Missing pinned toolchain environment: ${key}`);
      environment[key] = env[key.toUpperCase()];
    }
    return { visualStudio: vs, devcmd, cmake, ninja, compiler, dumpbin: path.join(path.dirname(compiler), 'dumpbin.exe'), librarian: path.join(path.dirname(compiler), 'lib.exe'), environment };
  }
  throw new Error(`Requires VS ${spec.visualStudioMajor}.x/MSVC ${spec.msvcVersion}/SDK ${spec.windowsSdkVersion}/CMake >= ${spec.minimumCmakeVersion}; no fallback`);
}
function importLibrary(dll, output, tools) {
  assertNoLinks(dll); assertNoLinks(output); requireFile(dll);
  assertNoLinks(`${output}.def`);
  const exports = run(tools.dumpbin, ['/nologo', '/exports', dll], { env: { ...process.env, ...tools.environment } });
  const names = [...new Set(exports.split(/\r?\n/).flatMap(line => /^\s*\d+\s+[a-f0-9]+\s+[a-f0-9]{8,16}\s+(\S+)/i.exec(line)?.[1] || []))].sort();
  if (!names.length || names.some(name => !/^[A-Za-z_?@$][A-Za-z0-9_?@$]*$/.test(name))) throw new Error('Invalid/empty named DLL exports');
  fs.writeFileSync(`${output}.def`, `LIBRARY "${path.basename(dll)}"\nEXPORTS\n${names.join('\n')}\n`, { flag: 'wx' });
  run(tools.librarian, ['/nologo', '/machine:x64', `/def:${output}.def`, `/out:${output}`], { env: { ...process.env, ...tools.environment } });
  requireFile(output);
}
function assertSdkSource(source, spec) {
  assertTree(source);
  assertGitMetadata(source);
  if (git(source, ['rev-parse', 'HEAD']) !== spec.commit || git(source, ['rev-parse', `${spec.tag}^{commit}`]) !== spec.commit
    || git(source, ['remote', 'get-url', 'origin']) !== spec.repository
    || git(source, ['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(source, ['submodule', 'status', '--recursive']).split(/\r?\n/).some(line => line && line[0] !== ' ')
    || git(source, ['submodule', 'foreach', '--quiet', '--recursive', 'git status --porcelain --untracked-files=all --ignored'])) throw new Error('SDK source pin/recursive clean mismatch; never reset');
  const windows = json(path.join(source, 'CMakePresets.json')).configurePresets.filter(item => item.name === 'windows-x64');
  if (windows.length !== 1 || windows[0].generator !== 'Visual Studio 17 2022') throw new Error('SDK baseline mismatch');
}
function assertGitMetadata(source) {
  const root = path.resolve(source);
  const inside = file => {
    const relativePath = path.relative(root, path.resolve(file));
    if (relativePath === '..' || relativePath.startsWith('..' + path.sep) || path.isAbsolute(relativePath)) throw new Error('Git metadata references outside owned source');
    assertNoLinks(file);
  };
  function visit(directory) {
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name); const stat = fs.lstatSync(file);
      if (name !== '.git') { if (stat.isDirectory()) visit(file); continue; }
      let gitdir = file;
      if (stat.isFile()) {
        const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(fs.readFileSync(file, 'utf8'));
        if (!match) throw new Error('Invalid gitdir metadata');
        gitdir = path.resolve(directory, match[1]); inside(gitdir);
      }
      for (const relativePath of ['commondir', 'objects/info/alternates']) {
        if (fs.existsSync(path.join(gitdir, relativePath))) throw new Error('Shared Git metadata is not an owned checkout');
      }
      const config = path.join(gitdir, 'config'); inside(config);
      for (const match of fs.readFileSync(config, 'utf8').matchAll(/^\s*worktree\s*=\s*(.*?)\s*$/gim)) {
        const value = match[1].replace(/^"(.*)"$/, '$1'); inside(path.resolve(gitdir, value));
      }
    }
  }
  assertTree(root); visit(root);
}
function parseArgs(args) {
  const result = {};
  const names = { inputsdirectory: 'inputsDirectory', 'inputs-directory': 'inputsDirectory', presetname: 'presetName', 'preset-name': 'presetName', binarydirectory: 'binaryDirectory', 'binary-directory': 'binaryDirectory', supplier: 'supplier', outputdir: 'outputDir', 'output-dir': 'outputDir' };
  for (let i = 0; i < args.length; i++) {
    const key = args[i].replace(/^-+/, '').toLowerCase();
    if (!args[i].startsWith('-') || Object.hasOwn(result, names[key] || key)) throw new Error('Unknown/duplicate setup argument');
    if (key === 'offline') result.offline = true;
    else {
      if (!names[key] || !args[i + 1] || args[i + 1].startsWith('-')) throw new Error(`Invalid setup argument: ${args[i]}`);
      result[names[key]] = args[++i];
    }
  }
  return result;
}
function assertOptions(options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported option: ${key}`);
  }
}
module.exports = { root, hash, digest, json, assertNoLinks, requireFile, assertTree, relative, separate, writeJson, run, git, inventory,
  assertInventory, move, component, assertDownload, download, nodeDownload, zipEntries, extract, manifestHash, recipePaths, recipe, assertRecipe,
  cmakePath, versionAtLeast, pinnedTools, importLibrary, assertSdkSource, assertGitMetadata, parseArgs, assertOptions };
