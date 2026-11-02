const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const requireFile = file => {
  if (!fs.lstatSync(file).isFile()) throw new Error(`Bridge package: missing file or forbidden symlink ${file}`);
  return file;
};

function walk(directory, prefix = '', ignoreGit = false) {
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Bridge package: invalid directory or forbidden symlink ${directory}`);
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Bridge package: symlink forbidden ${relative}`);
    if (entry.isDirectory()) {
      if (ignoreGit && entry.name === '.git') return [];
      return walk(path.join(directory, entry.name), relative, ignoreGit);
    }
    if (!entry.isFile()) throw new Error(`Bridge package: unsupported entry ${relative}`);
    return [relative];
  }).sort();
}

function safePath(directory, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
    || relative.includes(':') || relative.split(/[\\/]/).includes('..')) {
    throw new Error('Bridge package: unsafe manifest path');
  }
  const resolved = path.resolve(directory, relative);
  if (!resolved.startsWith(path.resolve(directory) + path.sep)) throw new Error('Bridge package: escaping manifest path');
  return resolved;
}

const licenseName = name => /(?:licen[cs]e|copying|copyright|notice|patents|trademark|credits|authors|commitment)/i.test(name);

function dependencyDirectory(build, options) {
  const explicit = options.dependencies || process.env.NAIR_OBS_BRIDGE_DEPS;
  if (explicit) return path.resolve(explicit);
  const cache = path.join(build, options.coreFromSource ? 'mux-core-sdk' : 'mux-sdk', 'CMakeCache.txt');
  if (!fs.existsSync(cache)) return undefined;
  const include = fs.readFileSync(cache, 'utf8').match(/^FFMPEG_avcodec_INCLUDE_DIR:PATH=(.+)$/m);
  return include ? path.resolve(include[1].trim(), '..') : undefined;
}

/** Prepare only existing build products; never build, download or change the legacy OSN. */
function prepareBridgePackage(options = {}) {
  const build = path.resolve(options.build || process.env.NAIR_OBS_BRIDGE_BUILD || path.join(root, 'native', 'obs-bridge', 'build-portable'));
  const runtimePath = path.join(build, 'bridge-runtime-path.txt');
  const configuredRuntime = fs.existsSync(runtimePath) ? fs.readFileSync(runtimePath, 'utf8').trim() : undefined;
  if (!options.runtime && !process.env.NAIR_OBS_BRIDGE_RUNTIME && configuredRuntime && !path.isAbsolute(configuredRuntime)) {
    throw new Error('Bridge package: configured runtime must be absolute');
  }
  const runtime = path.resolve(options.runtime || process.env.NAIR_OBS_BRIDGE_RUNTIME || configuredRuntime || path.join(build, 'mux-runtime'));
  const source = path.resolve(options.source || process.env.NAIR_OBS_BRIDGE_SDK_SOURCE || path.join(root, '.local', 'obs-bridge-inputs', 'obs-source'));
  const patches = path.join(root, 'native', 'obs-bridge', 'patches');
  const inputs = readJson(path.join(patches, 'mux-sdk-inputs.json'));
  const provenance = readJson(path.join(runtime, 'mux-sdk-provenance.json'));
  for (const key of ['tag', 'commit', 'baselineObsSha256']) {
    if (provenance[key] !== inputs[key]) throw new Error(`Bridge package: provenance ${key} mismatch`);
  }
  const expected = {
    builtObsSha256: path.join(runtime, 'obs.dll'),
    muxHelperSha256: path.join(runtime, 'obs-ffmpeg-mux.exe'),
    patchSha256: path.join(patches, 'obs-30.2.4sl41-windows-mux-drain.patch'),
    transitionPatchSha256: path.join(patches, 'obs-30.2.4sl41-transition-clear-ownership.patch'),
    wrapperSha256: path.join(patches, 'libobs-only.cmake'),
  };
  for (const [key, file] of Object.entries(expected)) {
    if (!/^[a-f0-9]{64}$/.test(provenance[key]) || hash(fs.readFileSync(requireFile(file))) !== provenance[key]) {
      throw new Error(`Bridge package: provenance ${key} hash mismatch`);
    }
  }
  if (provenance.coreBuildMode !== undefined || provenance.w32PthreadsSha256 !== undefined) {
    if (!['source-libobs-w32-pthreads', 'libobs-imported-w32-pthreads'].includes(provenance.coreBuildMode)) {
      throw new Error('Bridge package: provenance coreBuildMode mismatch');
    }
    if (!/^[a-f0-9]{64}$/.test(provenance.w32PthreadsSha256)
      || hash(fs.readFileSync(requireFile(path.join(runtime, 'w32-pthreads.dll')))) !== provenance.w32PthreadsSha256) {
      throw new Error('Bridge package: provenance w32PthreadsSha256 hash mismatch');
    }
  }
  if (provenance.builtObsSha256 === inputs.baselineObsSha256) throw new Error('Bridge package: unpatched libobs forbidden');
  const git = args => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  if (git(['rev-parse', 'HEAD']) !== inputs.commit || git(['rev-list', '-n', '1', inputs.tag]) !== inputs.commit) {
    throw new Error('Bridge package: license source does not match fixed SDK');
  }
  const assets = [];
  const add = (from, to) => assets.push({ from: requireFile(from), path: to, sha256: hash(fs.readFileSync(from)) });
  add(path.join(build, 'obs_bridge.node'), 'obs_bridge.node');
  // libobs resolves obs-ffmpeg-mux.exe beside the backend executable.
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'obs_backend.exe'));
  for (const directory of ['data', 'obs-plugins', 'resources']) {
    if (!walk(path.join(runtime, directory)).length) throw new Error(`Bridge package: empty runtime ${directory}`);
  }
  for (const directory of [path.join('data', 'libobs'), path.join('obs-plugins', '64bit')]) {
    if (!walk(path.join(runtime, directory)).length) throw new Error(`Bridge package: empty runtime ${directory}`);
  }
  for (const file of [path.join('resources', 'roboto.png'), 'libobs-d3d11.dll', 'libobs-opengl.dll', 'w32-pthreads.dll', 'avcodec-61.dll',
    'avformat-61.dll', 'avutil-59.dll', 'swresample-5.dll', 'swscale-8.dll', 'zlib.dll']) {
    requireFile(path.join(runtime, file));
  }
  for (const file of walk(runtime)) add(path.join(runtime, file), path.join('runtime', file));
  const sourceLicenses = walk(source, '', true).filter(file => licenseName(path.basename(file))
    || ['buildspec.json', '.gitmodules'].includes(file)
    || file.startsWith('dependencies' + path.sep)
    || (/\.(?:c|cpp|h|hpp)$/.test(file)
      && /Permission is hereby granted|Redistribution and use in source and binary forms/.test(fs.readFileSync(path.join(source, file), 'utf8'))));
  for (const required of ['COPYING', 'AUTHORS', 'COMMITMENT']) {
    if (!sourceLicenses.includes(required)) throw new Error(`Bridge package: missing SDK ${required}`);
  }
  for (const file of sourceLicenses) {
    const original = execFileSync('git', ['-C', source, 'show', `${inputs.commit}:${file.replace(/\\/g, '/')}`], {
      windowsHide: true,
    });
    const current = fs.readFileSync(path.join(source, file));
    // Git may check out text with CRLF; preserve the checked-out bytes after content verification.
    const normalize = bytes => bytes.toString('utf8').replace(/\r\n/g, '\n');
    if (normalize(current) !== normalize(original)) throw new Error(`Bridge package: modified SDK license ${file}`);
    add(path.join(source, file), path.join('licenses', 'sdk', file));
  }
  const dependencies = dependencyDirectory(build, {
    ...options, coreFromSource: provenance.coreBuildMode === 'source-libobs-w32-pthreads',
  });
  const dependencyReview = { available: false, completeSources: false, binaries: [], notices: [] };
  if (dependencies) {
    const notices = walk(path.join(dependencies, 'licenses'));
    if (!notices.length) throw new Error('Bridge package: empty dependency licenses');
    dependencyReview.available = true;
    for (const file of notices) {
      const target = path.join('licenses', 'dependencies', file);
      add(path.join(dependencies, 'licenses', file), target);
      dependencyReview.notices.push(target);
    }
    const versionFile = path.join(dependencies, 'share', 'obs-deps', 'VERSION');
    dependencyReview.version = fs.readFileSync(requireFile(versionFile), 'utf8').trim();
    add(versionFile, path.join('licenses', 'dependencies', 'obs-deps-VERSION'));
    // These headers document versions/embedded notices; they are not complete corresponding sources.
    for (const file of ['curl/curlver.h', 'zlib.h', 'x264.h', 'srt/version.h', 'librist/version.h',
      'rtc/version.h', 'libavutil/ffversion.h', 'libavcodec/version.h', 'freetype2/freetype/freetype.h']) {
      add(path.join(dependencies, 'include', file), path.join('licenses', 'dependency-headers', file));
    }
    for (const file of walk(path.join(dependencies, 'bin'))) {
      const runtimeFile = path.join(runtime, file);
      if (!fs.existsSync(runtimeFile)) continue;
      const sha256 = hash(fs.readFileSync(requireFile(path.join(dependencies, 'bin', file))));
      if (hash(fs.readFileSync(requireFile(runtimeFile))) !== sha256) {
        throw new Error(`Bridge package: dependency binary mismatch ${file}`);
      }
      dependencyReview.binaries.push({ path: path.join('runtime', file), sha256 });
    }
    if (!dependencyReview.binaries.length) throw new Error('Bridge package: no matching dependency binaries');
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  for (const file of ['mux-sdk-inputs.json', 'obs-30.2.4sl41-windows-mux-drain.patch',
    'obs-30.2.4sl41-transition-clear-ownership.patch', 'libobs-only.cmake']) {
    add(path.join(patches, file), path.join('licenses', 'build-inputs', file));
  }
  // Keep every upstream asset, including embedded notices and debug symbols, rather than guessing exclusions.
  const manifest = {
    version: 1,
    backend: 'bridge',
    sdk: { repository: inputs.repository, tag: inputs.tag, commit: inputs.commit, provenance },
    licenseReview: { releaseReady: false, notice: 'licenses/PACKAGING-NOTICES.md', dependencies: dependencyReview },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })),
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

function verifyPackagedBridge(directory, manifestSha256) {
  const bytes = fs.readFileSync(requireFile(path.join(directory, 'package-manifest.json')));
  if (!/^[a-f0-9]{64}$/.test(manifestSha256) || hash(bytes) !== manifestSha256) {
    throw new Error('Bridge package: package manifest hash mismatch');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.version !== 1 || manifest.backend !== 'bridge' || !Array.isArray(manifest.files)) {
    throw new Error('Bridge package: invalid package manifest');
  }
  const names = new Set();
  for (const file of manifest.files) {
    const target = safePath(directory, file.path);
    if (names.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256)
      || hash(fs.readFileSync(requireFile(target))) !== file.sha256) {
      throw new Error(`Bridge package: asset hash mismatch ${file.path}`);
    }
    names.add(file.path);
  }
  for (const file of ['obs_bridge.node', path.join('runtime', 'obs_backend.exe'), path.join('runtime', 'obs.dll'),
    path.join('runtime', 'mux-sdk-provenance.json')]) {
    if (!names.has(file)) throw new Error(`Bridge package: missing manifest asset ${file}`);
  }
  const actual = walk(directory).filter(file => file !== 'package-manifest.json');
  if (actual.length !== names.size || actual.some(file => !names.has(file))) {
    throw new Error('Bridge package: unexpected or missing packaged assets');
  }
  return manifest;
}

function copyBridgePackage(plan, resourcesPath) {
  const directory = path.join(resourcesPath, 'obs-bridge');
  if (fs.existsSync(directory)) throw new Error('Bridge package: destination already exists');
  fs.mkdirSync(directory, { recursive: true });
  for (const asset of plan.assets) {
    if (hash(fs.readFileSync(asset.from)) !== asset.sha256) throw new Error(`Bridge package: build input changed ${asset.path}`);
    const target = safePath(directory, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(asset.from, target);
  }
  fs.writeFileSync(path.join(directory, 'package-manifest.json'), plan.manifestBytes);
  verifyPackagedBridge(directory, plan.manifestSha256);
  return directory;
}

/** Call in Electron main before creating any windows; child processes inherit these paths. */
function configurePackagedBridgeEnvironment(resourcesPath, metadata, environment = process.env) {
  if (metadata.nairObsBackend !== 'bridge') return false;
  if (metadata.nairObsBridge?.directory !== 'obs-bridge') throw new Error('Bridge package: invalid package metadata');
  const directory = path.join(resourcesPath, 'obs-bridge');
  verifyPackagedBridge(directory, metadata.nairObsBridge.manifestSha256);
  Object.assign(environment, {
    NAIR_OBS_BACKEND: 'bridge',
    NAIR_OBS_BRIDGE_ADDON: path.join(directory, 'obs_bridge.node'),
    NAIR_OBS_BRIDGE_BACKEND: path.join(directory, 'runtime', 'obs_backend.exe'),
    NAIR_OBS_BRIDGE_RUNTIME: path.join(directory, 'runtime'),
  });
  return true;
}

module.exports = { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment };
