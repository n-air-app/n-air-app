// Stock OBS plugins: immutable acquisition, owned derived sources, and one
// shared origin/receipt boundary. Never copy a baseline plugin or NDI runtime.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const official = path.join(root, 'native', 'obs-bridge', 'official');
const pinsPath = path.join(official, 'plugins-inputs.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = file => { helpers().assertPlain(file); return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); };
const fail = message => { throw new Error(`Official plugins: ${message}`); };
const helpers = () => require('./obs-bridge-official');
const digestFile = file => { helpers().assertPlain(file); return hash(fs.readFileSync(file)); };
const list = directory => helpers().spoutSourceInventory(directory);
const git = (directory, args) => execFileSync('git.exe', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true }).trim();

function safeTarget(runtime, relative) {
  if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..') || /[:\\]/.test(relative)) fail('unsafe asset path');
  helpers().assertPlain(runtime, true);
  let current = runtime;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (fs.existsSync(current)) helpers().assertPlain(current, current !== path.join(runtime, relative));
  }
  return current;
}

function pins() {
  helpers().assertPlain(pinsPath);
  const value = json(pinsPath);
  if (value.schema !== 1 || value.releaseReady !== false || value.plugins.length !== 2
    || value.plugins.map(plugin => plugin.name).join('/') !== 'ndi/motion') fail('invalid pins');
  return value;
}

function checkCheckout(directory, spec, parent = false) {
  list(directory); // Includes ignored/untracked files and rejects junctions.
  require('./obs-bridge-setup-common.cjs').assertGitMetadata(directory);
  if (git(directory, ['rev-parse', 'HEAD']) !== spec.revision
    || git(directory, ['remote', 'get-url', 'origin']).replace(/\.git$/, '') !== spec.repository
    || git(directory, ['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(directory, ['submodule', 'status', '--recursive']).split('\n').some(line => line && !(parent ? /^-[a-f0-9]{40} / : /^[a-f0-9]{40} /).test(line.trim()))
    || git(directory, ['submodule', 'foreach', '--quiet', '--recursive', 'git status --porcelain --untracked-files=all --ignored'])) fail('source pin/recursive clean mismatch');
}

function verifySources(inputs) {
  const manifest = pins();
  const parent = path.join(inputs, 'plugins-parent');
  checkCheckout(parent, manifest.baselineParent, true);
  const parentReceipt = json(path.join(inputs, 'plugins-parent.receipt.json'));
  if (JSON.stringify(parentReceipt.source) !== JSON.stringify(manifest.baselineParent)) fail('parent receipt mismatch');
  helpers().compareInventory(list(parent), parentReceipt.files, 'plugin parent');
  for (const plugin of manifest.plugins) {
    if (git(parent, ['ls-tree', 'HEAD', plugin.gitlink]) !== `160000 commit ${plugin.revision}\t${plugin.gitlink}`) fail('baseline gitlink mismatch');
    const directory = path.join(inputs, `${plugin.name}-source`);
    checkCheckout(directory, plugin);
    const receipt = json(`${directory}.receipt.json`);
    if (JSON.stringify(receipt.source) !== JSON.stringify(plugin)) fail('source receipt mismatch');
    helpers().compareInventory(list(directory), receipt.files, plugin.name);
  }
  return manifest;
}

function acquire(inputs) {
  const manifest = pins();
  // Parent is an identity-only tree: submodules stay uninitialized; their
  // gitlinks are checked explicitly. No parent's binary artifacts are used.
  for (const [name, spec] of [['plugins-parent', manifest.baselineParent], ...manifest.plugins.map(plugin => [`${plugin.name}-source`, plugin])]) {
    const directory = path.join(inputs, name);
    const receipt = `${directory}.receipt.json`;
    if (fs.existsSync(directory)) continue;
    const stage = `${directory}.stage`;
    helpers().assertPlain(inputs, true);
    if (fs.existsSync(receipt) || fs.existsSync(stage)) fail('partial acquisition preserved');
    execFileSync('git.exe', ['init', stage], { stdio: 'inherit' });
    git(stage, ['config', '--local', 'core.symlinks', 'false']);
    git(stage, ['remote', 'add', 'origin', spec.repository]);
    git(stage, ['fetch', '--depth', '1', 'origin', spec.revision]);
    git(stage, ['-c', 'core.autocrlf=false', 'checkout', '--detach', spec.revision]);
    if (name !== 'plugins-parent') {
      git(stage, ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'submodule', 'update', '--init', '--recursive']);
      list(stage);
      require('./obs-bridge-setup-common.cjs').assertGitMetadata(stage);
      git(stage, ['submodule', 'foreach', '--quiet', '--recursive', 'git config --local core.symlinks false']);
    }
    fs.renameSync(stage, directory);
    fs.writeFileSync(receipt, JSON.stringify({ source: spec, files: list(directory) }, null, 2) + '\n');
  }
  return verifySources(inputs);
}

function patchedMotion(inputs) {
  const patch = json(path.join(official, 'motion-stock.patch.json'));
  let bytes = fs.readFileSync(path.join(inputs, 'motion-source', patch.file), 'utf8');
  for (const { before, after } of patch.replacements) {
    if (bytes.split(before).length !== 2) fail('motion patch preimage mismatch');
    bytes = bytes.replace(before, after);
  }
  return { file: patch.file, bytes: Buffer.from(bytes) };
}

function derivedFiles(inputs) {
  const patch = patchedMotion(inputs);
  return list(path.join(inputs, 'motion-source')).map(entry => ({ ...entry,
    ...(entry.path === patch.file ? { bytes: patch.bytes.length, sha256: hash(patch.bytes) } : {}) }));
}

function patchedNdi(inputs) {
  const patch = json(path.join(official, 'ndi-safety.patch.json'));
  return patch.files.map(({ file, replacements }) => {
    const source = path.join(inputs, 'ndi-source', file);
    helpers().assertPlain(source);
    let bytes = fs.readFileSync(source, 'utf8');
    if (replacements.some(({ after }) => after && bytes.includes(after))) fail(`NDI patch preimage mismatch: ${file}`);
    for (const { before, after } of replacements) {
      if (!before || bytes.split(before).length !== 2) fail(`NDI patch preimage mismatch: ${file}`);
      bytes = bytes.replace(before, after);
    }
    return { file, bytes: Buffer.from(bytes) };
  });
}

function derive(inputs, binary, create = true) {
  verifySources(inputs);
  helpers().assertPlain(binary, true);
  const buildOwner = path.join(binary, 'obs-official-build-owner.txt');
  helpers().assertPlain(buildOwner);
  if (!helpers().matchesManifestHash(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-official-inputs.json'), fs.readFileSync(buildOwner, 'utf8').trim())) fail('unowned official build');
  const directory = path.join(binary, 'official-plugin-sources');
  const ndiPatches = patchedNdi(inputs);
  const ndiFiles = list(path.join(inputs, 'ndi-source')).map(entry => {
    const patch = ndiPatches.find(candidate => candidate.file === entry.path);
    return { ...entry, ...(patch ? { bytes: patch.bytes.length, sha256: hash(patch.bytes) } : {}) };
  });
  const owner = { owner: 'obs-bridge-plugins.js', schema: 2, pinsSha256: digestFile(pinsPath),
    patchSha256: digestFile(path.join(official, 'motion-stock.patch.json')),
    ndiPatchSha256: digestFile(path.join(official, 'ndi-safety.patch.json')), files: derivedFiles(inputs), ndiFiles };
  if (!fs.existsSync(directory)) {
    if (!create) fail('derived source missing');
    helpers().assertPlain(binary, true);
    const stage = `${directory}.stage`;
    if (fs.existsSync(stage)) fail('incomplete derived source preserved');
    fs.mkdirSync(path.join(stage, 'motion'), { recursive: true });
    const patch = patchedMotion(inputs);
    for (const entry of owner.files) {
      const target = path.join(stage, 'motion', entry.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (entry.path === patch.file) fs.writeFileSync(target, patch.bytes);
      else fs.copyFileSync(path.join(inputs, 'motion-source', entry.path), target);
    }
    for (const entry of owner.ndiFiles) {
      const target = path.join(stage, 'ndi', entry.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const ndiPatch = ndiPatches.find(candidate => candidate.file === entry.path);
      if (ndiPatch) fs.writeFileSync(target, ndiPatch.bytes);
      else fs.copyFileSync(path.join(inputs, 'ndi-source', entry.path), target);
    }
    fs.writeFileSync(path.join(stage, 'owner.json'), JSON.stringify(owner, null, 2) + '\n');
    fs.renameSync(stage, directory);
  }
  helpers().assertPlain(directory, true);
  if (JSON.stringify(json(path.join(directory, 'owner.json'))) !== JSON.stringify(owner)) fail('derived source owner mismatch');
  helpers().compareInventory(list(path.join(directory, 'motion')), owner.files, 'derived motion');
  helpers().compareInventory(list(path.join(directory, 'ndi')), owner.ndiFiles, 'derived NDI');
  if (fs.readdirSync(directory).sort().join('/') !== 'motion/ndi/owner.json') fail('derived source extra files');
  return owner;
}

function origin(inputs, runtime) {
  const manifest = verifySources(inputs);
  const binary = path.dirname(runtime);
  const derived = derive(inputs, binary, false);
  const pthread = path.join(inputs, 'plugin-pthread');
  const pthreadReceipt = json(`${pthread}.origin.json`);
  helpers().compareInventory(list(pthread), pthreadReceipt.files, 'pthread import');
  const component = json(`${pthread}.receipt.json`);
  helpers().compareInventory(list(pthread), component, 'pthread component');
  if (pthreadReceipt.generation !== 'node-v1') fail('unknown pthread generation');
  require('./obs-bridge-setup-common.cjs').assertRecipe(pthreadReceipt.generatorRecipe, 'pthread');
  if (pthreadReceipt.dllSha256 !== digestFile(path.join(runtime, 'bin', '64bit', 'w32-pthreads.dll'))
    || pthreadReceipt.generatorSha256 !== pthreadReceipt.generatorRecipe.files[0].sha256) fail('pthread origin mismatch');
  const { toolchain } = json(path.join(root, 'native', 'obs-bridge', 'scripts', 'obs-official-inputs.json'));
  return { schema: 1, sources: manifest, pinsSha256: digestFile(pinsPath),
    parentInventorySha256: hash(Buffer.from(JSON.stringify(list(path.join(inputs, 'plugins-parent'))))),
    sourceInventories: manifest.plugins.map(plugin => hash(Buffer.from(JSON.stringify(list(path.join(inputs, `${plugin.name}-source`)))))),
    derivedInventorySha256: hash(Buffer.from(JSON.stringify(derived))),
    sdkInventorySha256: hash(Buffer.from(JSON.stringify(list(path.join(inputs, 'sdk'))))),
    pthreadInventorySha256: hash(Buffer.from(JSON.stringify(pthreadReceipt))),
    obsSha256: digestFile(path.join(runtime, 'bin', '64bit', 'obs.dll')),
    recipeSha256: digestFile(path.join(official, 'plugins-build.cmake')),
    patchSha256: digestFile(path.join(official, 'motion-stock.patch.json')),
    ndiPatchSha256: digestFile(path.join(official, 'ndi-safety.patch.json')),
    verifierSha256: digestFile(__filename),
    officialVerifierSha256: digestFile(path.join(__dirname, 'obs-bridge-official.js')),
    generation: 'node-v1', generatorRecipe: pthreadReceipt.generatorRecipe,
    toolchain: `MSVC-${toolchain.msvcVersion}/WindowsSDK-${toolchain.windowsSdkVersion}`, releaseReady: false };
}

function writePthreadReceipt(inputs) {
  const directory = path.join(inputs, 'plugin-pthread');
  const marker = `${directory}.origin.json`;
  const component = json(`${directory}.receipt.json`);
  helpers().compareInventory(list(directory), component, 'pthread component');
  const recipe = require('./obs-bridge-setup-common.cjs').recipe('pthread');
  const expected = { dllSha256: digestFile(path.join(inputs, 'official-original', 'bin', '64bit', 'w32-pthreads.dll')),
    generatorSha256: recipe.files[0].sha256, files: list(directory),
    generation: 'node-v1', generatorRecipe: recipe };
  if (fs.existsSync(marker)) {
    if (JSON.stringify(json(marker)) !== JSON.stringify(expected)) fail('pthread receipt mismatch');
  } else fs.writeFileSync(marker, JSON.stringify(expected, null, 2) + '\n', { flag: 'wx' });
}

function assets(inputs) {
  const entries = [];
  for (const plugin of verifySources(inputs).plugins) {
    const directory = path.join(inputs, `${plugin.name}-source`);
    for (const entry of list(directory)) {
      let destination;
      if (entry.path.startsWith('data/')) {
        const relative = entry.path.slice(5);
        destination = plugin.name === 'motion'
          ? (relative.startsWith('motion-transition/') ? `data/obs-plugins/${plugin.module}/locale/${relative.slice('motion-transition/'.length)}` : `licenses/${plugin.module}/source-data/${relative}`)
          : `data/obs-plugins/${plugin.module}/${relative}`;
      } else if (/(?:licen[cs]e|copying|copyright|notice)/i.test(path.basename(entry.path)) || entry.path.startsWith('lib/ndi/')) {
        destination = `licenses/${plugin.module}/${entry.path}`;
      }
      if (destination) entries.push({ path: destination, bytes: entry.bytes, sha256: entry.sha256, from: path.join(directory, entry.path) });
    }
  }
  const names = entries.map(entry => entry.path.toLowerCase());
  if (new Set(names).size !== names.length) fail('asset collision');
  return entries;
}

function prepare(inputs, runtime) {
  const marker = path.join(runtime, 'bin', '64bit', 'plugins-provenance.json');
  if (fs.existsSync(marker)) fail('receipt already exists');
  const entries = assets(inputs);
  for (const entry of entries) {
    if (fs.existsSync(safeTarget(runtime, entry.path))) fail('asset destination collision');
  }
  const receipt = { schema: 1, releaseReady: false, origin: origin(inputs, runtime),
    files: entries.map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 })), compiled: [] };
  for (const entry of entries) {
    const target = safeTarget(runtime, entry.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(entry.from, target);
  }
  fs.writeFileSync(marker, JSON.stringify(receipt, null, 2) + '\n');
}

function verify(inputs, runtime, { prepared = false, checkBuild = true } = {}) {
  const receipt = json(path.join(runtime, 'bin', '64bit', 'plugins-provenance.json'));
  const expected = assets(inputs).map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 }));
  if (receipt.schema !== 1 || receipt.releaseReady !== false || JSON.stringify(receipt.origin) !== JSON.stringify(origin(inputs, runtime))
    || JSON.stringify(receipt.files) !== JSON.stringify(expected) || !Array.isArray(receipt.compiled)) fail('provenance mismatch');
  const modules = pins().plugins.map(plugin => plugin.module);
  if (new Set(receipt.compiled.map(entry => entry.module)).size !== receipt.compiled.length) fail('duplicate compiled module');
  for (const entry of receipt.compiled) {
    if (!modules.includes(entry.module) || entry.path !== `obs-plugins/64bit/${entry.module}.dll`
      || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail('invalid compiled inventory');
    if (checkBuild) {
      const built = path.join(path.dirname(runtime), 'official-plugins', `${entry.module}.dll`);
      if (helpers().assertPlain(built).size !== entry.bytes || digestFile(built) !== entry.sha256) fail('build output mismatch');
    }
    expected.push({ path: entry.path, bytes: entry.bytes, sha256: entry.sha256 });
  }
  for (const entry of expected) {
    const installed = safeTarget(runtime, entry.path);
    if (helpers().assertPlain(installed).size !== entry.bytes || digestFile(installed) !== entry.sha256) fail('installed asset mismatch');
  }
  if (!prepared && receipt.compiled.length !== modules.length) fail('plugins have not been compiled');
  return expected;
}

function record(inputs, runtime) {
  verify(inputs, runtime, { prepared: true, checkBuild: false });
  const stage = `${runtime}.plugins-deploy.stage`;
  const previous = `${runtime}.plugins-deploy.previous`;
  if (fs.existsSync(stage) || fs.existsSync(previous)) fail('incomplete plugin deployment preserved');
  const receipt = json(path.join(runtime, 'bin', '64bit', 'plugins-provenance.json'));
  const entries = pins().plugins.map(plugin => {
    const built = path.join(path.dirname(runtime), 'official-plugins', `${plugin.module}.dll`);
    helpers().assertPlain(built);
    const bytes = fs.readFileSync(built);
    helpers().normalizePe(bytes);
    return { module: plugin.module, path: `obs-plugins/64bit/${plugin.module}.dll`, bytes: bytes.length, sha256: hash(bytes), built };
  });
  const compiled = entries.map(entry => ({ module: entry.module, path: entry.path, bytes: entry.bytes, sha256: entry.sha256 }));
  if (JSON.stringify(compiled) === JSON.stringify(receipt.compiled)) return;
  // Prior installed bytes and origin are already verified. Validate every PE
  // above before writing, and advance the receipt only after successful copies.
  for (const entry of entries) {
    const installed = receipt.compiled.find(prior => prior.module === entry.module);
    if (installed && installed.bytes === entry.bytes && installed.sha256 === entry.sha256) continue;
    const target = safeTarget(runtime, entry.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(entry.built, target);
    if (helpers().assertPlain(target).size !== entry.bytes || digestFile(target) !== entry.sha256) fail('copied plugin mismatch');
  }
  receipt.compiled = compiled;
  fs.writeFileSync(path.join(runtime, 'bin', '64bit', 'plugins-provenance.json'), JSON.stringify(receipt, null, 2) + '\n');
}

module.exports = { acquire, writePthreadReceipt, verifySources, patchedMotion, patchedNdi, derivedFiles, derive, origin, assets, prepare, verify, record };

if (require.main === module) {
  const [command, inputs, directory] = process.argv.slice(2);
  if (!inputs) fail('missing inputs');
  if (command === 'acquire') acquire(path.resolve(inputs));
  else if (command === 'node-pthread-receipt') writePthreadReceipt(path.resolve(inputs));
  else if (command === 'verify-sources') verifySources(path.resolve(inputs));
  else if (command === 'derive' && directory) derive(path.resolve(inputs), path.resolve(directory));
  else if (command === 'prepare' && directory) prepare(path.resolve(inputs), path.resolve(directory));
  else if (command === 'record' && directory) record(path.resolve(inputs), path.resolve(directory));
  else if (command === 'origin' && directory) origin(path.resolve(inputs), path.resolve(directory));
  else fail('invalid arguments');
}
