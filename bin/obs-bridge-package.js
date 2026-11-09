const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyUpstreamRtvc } = require('./obs-bridge-rtvc');
const { verifyOfficialRuntime, matchesManifestHash } = require('./obs-bridge-official');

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
    if (ignoreGit && entry.name === '.git') return [];
    if (entry.isSymbolicLink()) throw new Error(`Bridge package: symlink forbidden ${relative}`);
    if (entry.isDirectory()) {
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
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  const selection = fs.existsSync(selectionFile) ? readJson(selectionFile) : undefined;
  const build = path.resolve(options.build || process.env.NAIR_OBS_BRIDGE_BUILD || selection?.binaryDirectory || path.join(root, 'native', 'obs-bridge', 'build-portable'));
  const runtimePath = path.join(build, 'bridge-runtime-path.txt');
  const configuredRuntime = fs.existsSync(runtimePath) ? fs.readFileSync(runtimePath, 'utf8').trim() : undefined;
  if (!options.runtime && !process.env.NAIR_OBS_BRIDGE_RUNTIME && configuredRuntime && !path.isAbsolute(configuredRuntime)) {
    throw new Error('Bridge package: configured runtime must be absolute');
  }
  const runtime = path.resolve(options.runtime || process.env.NAIR_OBS_BRIDGE_RUNTIME || configuredRuntime || path.join(build, 'mux-runtime'));
  if (fs.existsSync(path.join(runtime, 'official-runtime-provenance.json'))) {
    return prepareOfficialPackage(build, runtime, options);
  }
  if (fs.existsSync(path.join(runtime, 'upstream-runtime-provenance.json'))) {
    return prepareUpstreamPackage(build, runtime, options);
  }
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
  if (fs.existsSync(path.join(build, 'nair_windows.node'))) add(path.join(build, 'nair_windows.node'), 'nair_windows.node');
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

function prepareOfficialPackage(build, runtime, options) {
  const inputsDirectory = path.dirname(path.resolve(options.source || process.env.NAIR_OBS_BRIDGE_SDK_SOURCE
    || path.join(root, '.local', 'obs-official-30.2.3-inputs', 'obs-source')));
  const runtimeRoot = path.join(build, 'official-runtime');
  if (runtime !== path.join(runtimeRoot, 'bin', '64bit')) throw new Error('Bridge package: invalid official runtime layout');
  const inputsFile = path.join(root, 'scripts', 'obs-official-inputs.json');
  const ownerHash = fs.readFileSync(requireFile(path.join(build, 'obs-official-build-owner.txt')), 'utf8').trim();
  if (!matchesManifestHash(inputsFile, ownerHash)) throw new Error('Bridge package: official build ownership mismatch');
  const verified = verifyOfficialRuntime(inputsDirectory, runtimeRoot);
  const assets = [];
  const add = (from, to) => assets.push({ from: requireFile(from), path: to, sha256: hash(fs.readFileSync(from)) });
  add(path.join(build, 'obs_bridge.node'), 'obs_bridge.node');
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'bin', '64bit', 'obs_backend.exe'));
  if (fs.existsSync(path.join(build, 'nair_windows.node'))) add(path.join(build, 'nair_windows.node'), 'nair_windows.node');
  for (const file of verified.files) add(file.from, path.join('runtime', file.path));
  for (const file of ['obs-official-inputs.json', 'obs-upstream-preview-inputs.json']) {
    add(path.join(root, 'scripts', file), path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json'), path.join('licenses', 'build-inputs', 'rtvc-inputs.json'));
  for (const file of ['spout-inputs.json', 'plugins-inputs.json', 'motion-stock.patch.json', 'ndi-safety.patch.json']) {
    add(path.join(root, 'native', 'obs-bridge', 'official', file), path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  const manifest = { version: 1, backend: 'bridge', supplier: 'official', runtimeDirectory: 'runtime/bin/64bit',
    sdk: { repository: verified.pins.source.repository, tag: verified.pins.source.tag,
      sdkSourceCommit: verified.pins.source.commit, provenance: verified.provenance },
    licenseReview: { releaseReady: false, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

function prepareUpstreamPackage(build, runtime, options) {
  const inputsDirectory = path.dirname(path.resolve(options.source || process.env.NAIR_OBS_BRIDGE_SDK_SOURCE
    || path.join(root, '.local', 'obs-upstream-30.2.3-inputs', 'obs-source')));
  const source = path.join(inputsDirectory, 'obs-source');
  const inputsFile = path.join(root, 'scripts', 'obs-upstream-inputs.json');
  const inputs = readJson(inputsFile);
  const runtimeRoot = path.resolve(runtime, '..', '..');
  if (runtime !== path.join(runtimeRoot, 'bin', '64bit')) throw new Error('Bridge package: invalid upstream runtime layout');
  const identity = readJson(path.join(inputsDirectory, 'setup-owner.json'));
  const matchesManifest = (file, expected) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    return [text, text.replace(/\n/g, '\r\n')].some(value => hash(Buffer.from(value)).toLowerCase() === expected.toLowerCase());
  };
  if (identity.owner !== 'setup-obs-upstream.ps1' || !matchesManifest(inputsFile, identity.manifestSha256)
    || !matchesManifest(path.join(root, 'scripts', 'obs-bridge-setup-inputs.json'), identity.commonManifestSha256)) {
    throw new Error('Bridge package: upstream setup manifest mismatch');
  }
  const git = args => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  if (git(['rev-parse', 'HEAD']) !== inputs.source.commit || git(['rev-parse', `${inputs.source.tag}^{commit}`]) !== inputs.source.commit
    || git(['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(['submodule', 'status', '--recursive']).split('\n').some(line => line && !/^[a-f0-9]{40} /.test(line.trim()))) {
    throw new Error('Bridge package: upstream source pin or clean inventory mismatch');
  }
  // Bind acquisition inventories and archives to the existing setup receipts and fixed pins.
  if (fs.readFileSync(requireFile(path.join(build, 'obs-upstream-build-owner.txt')), 'utf8').trim() !== inputs.source.commit
    || fs.readFileSync(requireFile(path.join(build, 'obs-source', 'nair-source-receipt.txt')), 'utf8').trim() !== inputs.source.commit) {
    throw new Error('Bridge package: upstream build owner pin mismatch');
  }
  for (const file of walk(source, '', true)) {
    if (hash(fs.readFileSync(path.join(source, file))) !== hash(fs.readFileSync(requireFile(path.join(build, 'obs-source', file))))) {
      throw new Error(`Bridge package: modified upstream working source ${file}`);
    }
  }
  for (const name of ['prebuilt', 'prebuiltX86', 'qt6', 'cef', 'node-sdk', 'json', 'preview-resources']) {
    const folder = path.join(inputsDirectory, name);
    const receipt = readJson(path.join(inputsDirectory, `${name}.receipt.json`));
    const entries = Array.isArray(receipt) ? receipt : [receipt];
    const names = new Set();
    for (const entry of entries) {
      const target = safePath(folder, entry.path);
      names.add(path.relative(folder, target));
      if (fs.statSync(requireFile(target)).size !== entry.bytes || hash(fs.readFileSync(target)) !== entry.sha256) {
        throw new Error(`Bridge package: modified upstream input ${name}/${entry.path}`);
      }
    }
    const actual = walk(folder);
    if (actual.length !== names.size || actual.some(file => !names.has(file))) throw new Error('Bridge package: input inventory mismatch');
    if (['prebuilt', 'prebuiltX86', 'qt6'].includes(name)) {
      const spec = inputs.dependencies[name];
      const arch = name === 'prebuiltX86' ? 'x86' : 'x64';
      const kind = name === 'qt6' ? 'qt6' : 'prebuilt';
      const mirror = path.join(build, 'obs-source', '.deps', `obs-deps-${name === 'qt6' ? 'qt6-' : ''}${spec.version}-${arch}`);
      const mirrored = walk(mirror);
      if (mirrored.length !== names.size || mirrored.some(file => !names.has(file))) throw new Error('Bridge package: dependency mirror inventory mismatch');
      for (const entry of entries) {
        if (hash(fs.readFileSync(requireFile(safePath(mirror, entry.path)))) !== entry.sha256) {
          throw new Error('Bridge package: modified dependency mirror');
        }
      }
      if (fs.readFileSync(path.join(build, 'obs-source', '.deps', `.dependency_${kind}_${arch}.sha256`), 'utf8').trim() !== spec.sha256
        || hash(fs.readFileSync(requireFile(path.join(build, 'obs-source', '.deps', spec.file)))) !== spec.sha256) {
        throw new Error('Bridge package: dependency mirror pin mismatch');
      }
    }
  }
  for (const spec of Object.values(inputs.dependencies)) {
    const archive = requireFile(path.join(inputsDirectory, 'cache', spec.file));
    if (fs.statSync(archive).size !== spec.bytes || hash(fs.readFileSync(archive)) !== spec.sha256) {
      throw new Error(`Bridge package: dependency archive pin mismatch ${spec.file}`);
    }
  }
  for (const name of ['prebuilt', 'qt6', 'cef']) {
    const receipt = readJson(path.join(inputsDirectory, `${name}.receipt.json`));
    const binaries = new Map();
    for (const entry of receipt.filter(entry => /\.(dll|exe|pak|dat|bin)$/i.test(entry.path))) {
      const filename = path.basename(entry.path.replace(/\//g, path.sep));
      if (!binaries.has(filename)) binaries.set(filename, new Set());
      binaries.get(filename).add(entry.sha256);
    }
    for (const file of walk(runtimeRoot)) {
      const expected = binaries.get(path.basename(file));
      if (expected && !expected.has(hash(fs.readFileSync(path.join(runtimeRoot, file))))) {
        throw new Error(`Bridge package: installed dependency binary mismatch ${file}`);
      }
    }
  }
  const provenance = readJson(path.join(runtime, 'upstream-runtime-provenance.json'));
  if (provenance.version !== inputs.source.tag || provenance.commit !== inputs.source.commit) {
    throw new Error('Bridge package: upstream provenance pin mismatch');
  }
  for (const [key, file] of [['obsSha256', 'obs.dll'], ['muxHelperSha256', 'obs-ffmpeg-mux.exe']]) {
    if (hash(fs.readFileSync(requireFile(path.join(runtime, file)))) !== provenance[key]) {
      throw new Error(`Bridge package: upstream provenance ${key} hash mismatch`);
    }
  }
  verifyUpstreamRtvc(runtimeRoot, runtime, provenance.obsSha256,
    path.join(root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json'),
    path.join(root, 'native', 'obs-bridge', 'patches', 'deploy-mux-rtvc.ps1'));
  const assets = [];
  const add = (from, to) => assets.push({ from: requireFile(from), path: to, sha256: hash(fs.readFileSync(from)) });
  for (const file of ['obs_bridge.node', 'nair_windows.node']) add(path.join(build, file), file);
  add(path.join(build, 'obs_backend.exe'), path.join('runtime', 'bin', '64bit', 'obs_backend.exe'));
  for (const file of ['bin/64bit/obs.dll', 'bin/64bit/obs-ffmpeg-mux.exe', 'bin/64bit/w32-pthreads.dll',
    'bin/64bit/libobs-d3d11.dll', 'bin/64bit/libobs-opengl.dll', 'bin/64bit/Qt6Widgets.dll',
    'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Core.dll', 'data/libobs/default.effect',
    'obs-plugins/64bit/obs-browser-page.exe', 'obs-plugins/64bit/libcef.dll', 'licenses/OBS-COPYING']) {
    requireFile(path.join(runtimeRoot, file));
  }
  for (const plugin of ['image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters', 'obs-outputs',
    'obs-x264', 'obs-text', 'text-freetype2', 'obs-transitions', 'win-capture', 'win-dshow', 'win-wasapi', 'rtmp-services']) {
    requireFile(path.join(runtimeRoot, 'obs-plugins', '64bit', `${plugin}.dll`));
  }
  if (fs.existsSync(path.join(runtimeRoot, 'obs-plugins', '64bit', 'frontend-tools.dll'))) {
    throw new Error('Bridge package: frontend-only module forbidden');
  }
  const preview = readJson(path.join(root, 'scripts', 'obs-upstream-preview-inputs.json'));
  for (const spec of preview.files) {
    const folder = licenseName(spec.destination) ? 'licenses' : path.join('bin', '64bit', 'resources');
    const file = requireFile(path.join(runtimeRoot, folder, licenseName(spec.destination) ? `preview-${spec.destination}` : spec.destination));
    if (hash(fs.readFileSync(file)) !== spec.sha256) throw new Error('Bridge package: preview pin mismatch');
  }
  // Preserve the installed tree verbatim, including additional DLLs, browser assets, notices and symbols.
  for (const file of walk(runtimeRoot)) add(path.join(runtimeRoot, file), path.join('runtime', file));
  for (const file of walk(source, '', true).filter(file => licenseName(path.basename(file))
    || ['buildspec.json', '.gitmodules'].includes(file))) {
    add(path.join(source, file), path.join('licenses', 'sdk', file));
  }
  for (const name of ['prebuilt', 'qt6']) {
    for (const file of walk(path.join(inputsDirectory, name, 'licenses'))) {
      add(path.join(inputsDirectory, name, 'licenses', file), path.join('licenses', name, file));
    }
  }
  add(path.join(inputsDirectory, 'cef', 'LICENSE.txt'), path.join('licenses', 'cef', 'LICENSE.txt'));
  for (const file of ['obs-upstream-inputs.json', 'obs-upstream-preview-inputs.json']) {
    add(path.join(root, 'scripts', file), path.join('licenses', 'build-inputs', file));
  }
  add(path.join(root, 'native', 'obs-bridge', 'patches', 'rtvc-inputs.json'), path.join('licenses', 'build-inputs', 'rtvc-inputs.json'));
  add(path.join(root, 'LICENSE'), path.join('licenses', 'N-Air-GPL-3.0.txt'));
  add(path.join(root, 'docs', 'obs-bridge-packaging.md'), path.join('licenses', 'PACKAGING-NOTICES.md'));
  const manifest = { version: 1, backend: 'bridge', runtimeDirectory: 'runtime/bin/64bit',
    sdk: { ...inputs.source, provenance },
    licenseReview: { releaseReady: false, notice: 'licenses/PACKAGING-NOTICES.md' },
    files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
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
  if (manifest.runtimeDirectory !== undefined && manifest.runtimeDirectory !== 'runtime/bin/64bit') {
    throw new Error('Bridge package: invalid runtime directory');
  }
  const runtime = manifest.runtimeDirectory || 'runtime';
  if (manifest.supplier !== undefined && manifest.supplier !== 'official') throw new Error('Bridge package: invalid explicit supplier');
  if (manifest.supplier === 'official' && !manifest.runtimeDirectory) throw new Error('Bridge package: official runtime directory required');
  const marker = manifest.supplier === 'official' ? 'official-runtime-provenance.json'
    : manifest.runtimeDirectory ? 'upstream-runtime-provenance.json' : 'mux-sdk-provenance.json';
  for (const file of ['obs_bridge.node', path.join(runtime, 'obs_backend.exe'), path.join(runtime, 'obs.dll'),
    path.join(runtime, marker)]) {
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
    if (hash(fs.readFileSync(requireFile(asset.from))) !== asset.sha256) throw new Error(`Bridge package: build input changed ${asset.path}`);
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
  const manifest = verifyPackagedBridge(directory, metadata.nairObsBridge.manifestSha256);
  const runtime = path.join(directory, manifest.runtimeDirectory || 'runtime');
  if (manifest.supplier === 'official' && environment.NDI_RUNTIME_DIR_V5 === undefined) {
    const ndi = path.join(environment.ProgramFiles || 'C:/Program Files', 'NDI', 'NDI 6 Runtime', 'v6');
    if (fs.existsSync(path.join(ndi, 'Processing.NDI.Lib.x64.dll'))) environment.NDI_RUNTIME_DIR_V5 = ndi;
  }
  Object.assign(environment, {
    NAIR_OBS_BACKEND: 'bridge',
    NAIR_OBS_BRIDGE_ADDON: path.join(directory, 'obs_bridge.node'),
    NAIR_OBS_BRIDGE_BACKEND: path.join(runtime, 'obs_backend.exe'),
    NAIR_OBS_BRIDGE_RUNTIME: runtime,
    NAIR_OBS_BRIDGE_PACKAGE_SHA256: metadata.nairObsBridge.manifestSha256,
  });
  if (environment.NAIR_WINDOWS_ADDON !== undefined) {
    const addon = path.join(directory, 'nair_windows.node');
    requireFile(addon);
    environment.NAIR_WINDOWS_ADDON = addon;
  }
  return true;
}

function withDevelopmentStage(options, action) {
  const selectionFile = path.join(root, '.local', 'obs-bridge-selection.json');
  const selection = fs.existsSync(selectionFile) ? readJson(selectionFile) : undefined;
  options = { ...options, build: path.resolve(options.build || process.env.NAIR_OBS_BRIDGE_BUILD
    || selection?.binaryDirectory || path.join(root, 'native', 'obs-bridge', 'build-portable')) };
  const resources = path.resolve(options.resources || path.join(root, '.local', 'obs-bridge-stage', 'resources'));
  for (let ancestor = resources; ; ancestor = path.dirname(ancestor)) {
    if (fs.existsSync(ancestor) && !fs.lstatSync(ancestor).isDirectory()) {
      throw new Error('Bridge stage: invalid directory or forbidden symlink');
    }
    if (path.dirname(ancestor) === ancestor) break;
  }
  fs.mkdirSync(resources, { recursive: true });
  const lock = path.join(resources, '.obs-bridge-lease');
  // Keep the lease for the entire application lifetime. A stale lease fails closed after abnormal termination.
  const descriptor = fs.openSync(lock, 'wx');
  const directory = path.join(resources, 'obs-bridge');
  const pending = path.join(resources, '.obs-bridge-pending');
  const previous = path.join(resources, '.obs-bridge-previous');
  try {
    fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
    if (fs.existsSync(pending) || fs.existsSync(previous)) throw new Error('Bridge stage: incomplete previous update; inspect staging directories');
    const receiptPath = path.join(resources, '.obs-bridge-stage.json');
    if (options.reuseExisting && fs.existsSync(directory) && fs.existsSync(receiptPath)) {
      const receipt = readJson(requireFile(receiptPath));
      if (receipt.version !== 1 || typeof receipt.build !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.manifestSha256)) {
        throw new Error('Bridge stage: invalid stage receipt; refresh the stage before launching');
      }
      if (receipt.build === path.resolve(options.build)) {
        const environment = {};
        configurePackagedBridgeEnvironment(resources, {
          nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: receipt.manifestSha256 },
        }, environment);
        return action({ directory, environment, manifestSha256: receipt.manifestSha256 });
      }
    }
    const plan = prepareBridgePackage(options);
    copyBridgePackage(plan, pending);
    if (fs.existsSync(directory)) fs.renameSync(directory, previous);
    try { fs.renameSync(path.join(pending, 'obs-bridge'), directory); } catch (error) {
      throw new Error(`Bridge stage: installation failed (no launch): ${error.message}`, { cause: error });
    }
    fs.rmSync(pending, { recursive: true, force: true });
    fs.rmSync(previous, { recursive: true, force: true });
    fs.writeFileSync(receiptPath, JSON.stringify({ version: 1, build: options.build, manifestSha256: plan.manifestSha256 }));
    const environment = {};
    configurePackagedBridgeEnvironment(resources, {
      nairObsBackend: 'bridge', nairObsBridge: { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 },
    }, environment);
    return action({ directory, environment, manifestSha256: plan.manifestSha256 });
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

module.exports = { prepareBridgePackage, copyBridgePackage, verifyPackagedBridge, configurePackagedBridgeEnvironment, withDevelopmentStage };
