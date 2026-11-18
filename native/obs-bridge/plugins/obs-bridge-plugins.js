// Coordinate registered plugin providers and aggregate their runtime provenance.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '../../..');
const pluginData = path.join(root, 'native', 'obs-bridge', 'plugins');
const pinsPath = path.join(pluginData, 'common', 'stock-parent-inputs.json');
const buildRecipePath = path.join(pluginData, 'plugins-build.cmake');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sourceCommon = require('./common/plugin-source-common.cjs');
const deploymentCommon = require('./common/plugin-deploy-common.cjs');
const setupCommon = require('../scripts/obs-bridge-setup-common.cjs');
const registryPath = path.join(pluginData, 'deploy-registry.json');
const json = file => { helpers().assertPlain(file); return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); };
const fail = message => { throw new Error(`Official plugins: ${message}`); };
const helpers = () => require('../official/obs-bridge-official');
const digestFile = file => { helpers().assertPlain(file); return hash(fs.readFileSync(file)); };
const list = directory => helpers().spoutSourceInventory(directory);
const providerPath = definition => path.join(pluginData, definition.provider);
const pluginInputsPath = definition => path.join(path.dirname(providerPath(definition)), 'inputs.json');
const pluginBuildPath = definition => path.join(path.dirname(providerPath(definition)), 'build.cmake');
function validateRegistry(value) {
  if (!value || value.schema !== 1 || !Array.isArray(value.plugins)) throw new Error('Invalid plugin deployment registry');
  const names = new Set();
  const providers = new Set();
  const files = new Set();
  const destinations = new Set();
  for (const plugin of value.plugins) {
    if (!plugin || typeof plugin.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(plugin.name)
      || names.has(plugin.name)) throw new Error('Invalid or duplicate plugin name in deployment registry');
    names.add(plugin.name);
    if (plugin.provider !== undefined) {
      const provider = setupCommon.relative(plugin.provider);
      if (provider !== plugin.provider || !provider.startsWith(`${plugin.name}/`)
        || !provider.endsWith('.cjs') || providers.has(provider)) {
        throw new Error('Invalid or duplicate plugin provider in deployment registry');
      }
      providers.add(provider);
    }
    if (plugin.files !== undefined && !Array.isArray(plugin.files)) throw new Error(`Invalid plugin files: ${plugin.name}`);
    for (const file of plugin.files || []) {
      if (!file || typeof file.file !== 'string' || setupCommon.relative(file.file) !== file.file
        || path.basename(file.file) !== file.file || !file.file.toLowerCase().endsWith('.dll')
        || files.has(file.file.toLowerCase())) throw new Error(`Invalid or duplicate plugin file: ${plugin.name}`);
      let url;
      try { url = new URL(file.url); } catch { throw new Error(`Invalid plugin URL: ${plugin.name}`); }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256)
        || file.destination !== `obs-plugins/64bit/${file.file}`
        || destinations.has(file.destination.toLowerCase())) throw new Error(`Invalid plugin file pin: ${plugin.name}`);
      files.add(file.file.toLowerCase());
      destinations.add(file.destination.toLowerCase());
    }
    if (['inputs', 'implementation', 'buildDefinition', 'compiled'].some(key => Object.hasOwn(plugin, key))) {
      throw new Error(`Plugin build details must be owned by its provider: ${plugin.name}`);
    }
    if (plugin.provider === undefined && !(plugin.files || []).length) {
      throw new Error(`Plugin needs a provider or pinned files: ${plugin.name}`);
    }
  }
  return value;
}

function readRegistry() {
  setupCommon.assertNoLinks(registryPath);
  return validateRegistry(JSON.parse(fs.readFileSync(registryPath, 'utf8').replace(/^\uFEFF/, '')));
}

function downloadSpecs(registry = readRegistry()) {
  return registry.plugins.flatMap(plugin => (plugin.files || []).map(({ file, url, bytes, sha256 }) => ({
    file, url, bytes, sha256,
  })));
}

const implementations = () => readRegistry().plugins.flatMap(definition => {
  if (!definition.provider) return [];
  const implementation = require(providerPath(definition));
  if (typeof implementation.inputs !== 'function') return [];
  const required = ['compiled', 'verifySource', 'acquireSource', 'derive', 'assets'];
  if (required.some(method => typeof implementation[method] !== 'function')) {
    fail(`incomplete source plugin provider: ${definition.name}`);
  }
  if (implementation.inputs().name !== definition.name) fail(`plugin provider name mismatch: ${definition.name}`);
  return [{ definition, implementation }];
});

function pluginPins() {
  return implementations().map(({ implementation }) => implementation.inputs());
}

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
  const plugins = pluginPins();
  if (value.schema !== 1 || value.releaseReady !== false || !value.baselineParent || !plugins.length
    || new Set(plugins.map(plugin => plugin.name)).size !== plugins.length) fail('invalid pins');
  return { ...value, plugins };
}

function verifySources(inputs) {
  const manifest = pins();
  const parent = path.join(inputs, 'plugins-parent');
  if (implementations().some(({ implementation }) => !implementation.sourceDirectory)) sourceCommon.verifyParent(inputs, manifest.baselineParent);
  for (const { implementation } of implementations()) implementation.verifySource(inputs, parent);
  return manifest;
}

function acquire(inputs) {
  const manifest = pins();
  if (implementations().some(({ implementation }) => !implementation.sourceDirectory)) sourceCommon.acquire(inputs, 'plugins-parent', manifest.baselineParent, true);
  for (const { implementation } of implementations()) implementation.acquireSource(inputs);
  return verifySources(inputs);
}

function derive(inputs, binary, create = true) {
  verifySources(inputs);
  helpers().assertPlain(binary, true);
  const buildOwner = path.join(binary, 'obs-official-build-owner.txt');
  helpers().assertPlain(buildOwner);
  if (!helpers().matchesManifestHash(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'), fs.readFileSync(buildOwner, 'utf8').trim())) fail('unowned official build');
  const directory = path.join(binary, 'official-plugin-sources');
  const owners = implementations().map(({ implementation }) => implementation.derive(inputs, binary, create));
  const names = pins().plugins.map(plugin => plugin.name).sort();
  const derivedNames = implementations().filter(({ implementation }) => !implementation.sourceDirectory)
    .map(({ definition }) => definition.name);
  // Historical derived trees are retained, but repository providers never load them.
  const present = fs.existsSync(directory) ? (helpers().assertPlain(directory, true), fs.readdirSync(directory)) : [];
  if (owners.map(owner => owner.plugin).sort().join('/') !== names.join('/')
    || derivedNames.some(name => !present.includes(name))
    || present.some(name => !names.includes(name))) fail('derived source registry mismatch');
  return owners;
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
  require('../scripts/obs-bridge-setup-common.cjs').assertRecipe(pthreadReceipt.generatorRecipe, 'pthread');
  if (pthreadReceipt.dllSha256 !== digestFile(path.join(runtime, 'bin', '64bit', 'w32-pthreads.dll'))
    || pthreadReceipt.generatorSha256 !== pthreadReceipt.generatorRecipe.files[0].sha256) fail('pthread origin mismatch');
  const { toolchain } = json(path.join(root, 'native', 'obs-bridge', 'official', 'obs-official-inputs.json'));
  const providers = implementations();
  return { schema: 2, sources: manifest, pinsSha256: digestFile(pinsPath),
    parentInventorySha256: implementations().some(({ implementation }) => !implementation.sourceDirectory)
      ? hash(Buffer.from(JSON.stringify(list(path.join(inputs, 'plugins-parent'))))) : null,
    sourceInventories: providers.map(({ definition, implementation }) => hash(Buffer.from(JSON.stringify(list(
      implementation.sourceDirectory ? implementation.sourceDirectory() : path.join(inputs, `${definition.name}-source`),
    ))))),
    derivedInventorySha256: hash(Buffer.from(JSON.stringify(derived))),
    patches: providers.flatMap(({ definition, implementation }) => implementation.patchPath
      ? [{ name: definition.name, sha256: digestFile(implementation.patchPath) }] : []),
    sdkInventorySha256: hash(Buffer.from(JSON.stringify(list(path.join(inputs, 'sdk'))))),
    pthreadInventorySha256: hash(Buffer.from(JSON.stringify(pthreadReceipt))),
    obsSha256: digestFile(path.join(runtime, 'bin', '64bit', 'obs.dll')),
    recipeSha256: hash(Buffer.from(JSON.stringify([
      buildRecipePath, path.join(pluginData, 'common', 'plugin-build-common.cmake'),
      ...implementations().map(({ definition }) => pluginBuildPath(definition)),
    ].map(file => ({ path: path.relative(pluginData, file).replace(/\\/g, '/'), sha256: digestFile(file) }))))),
    providersSha256: hash(Buffer.from(JSON.stringify({
      plugins: implementations().map(({ definition }) => ({
        name: definition.name,
        implementationSha256: digestFile(providerPath(definition)),
        inputsSha256: digestFile(pluginInputsPath(definition)),
      })),
      shared: ['common/asset-receipt.js', 'common/plugin-source-common.cjs',
        'common/plugin-deploy-common.cjs', 'common/stock-parent-inputs.json'].map(file => ({
        path: file, sha256: digestFile(path.join(pluginData, file)),
      })),
    }))),
    deploymentRegistrySha256: digestFile(path.join(pluginData, 'deploy-registry.json')),
    verifierSha256: digestFile(__filename),
    officialVerifierSha256: digestFile(path.join(root, 'native', 'obs-bridge', 'official', 'obs-bridge-official.js')),
    generation: 'node-v1', generatorRecipe: pthreadReceipt.generatorRecipe,
    toolchain: `MSVC-${toolchain.msvcVersion}/WindowsSDK-${toolchain.windowsSdkVersion}`, releaseReady: false };
}

function writePthreadReceipt(inputs) {
  const directory = path.join(inputs, 'plugin-pthread');
  const marker = `${directory}.origin.json`;
  const component = json(`${directory}.receipt.json`);
  helpers().compareInventory(list(directory), component, 'pthread component');
  const recipe = require('../scripts/obs-bridge-setup-common.cjs').recipe('pthread');
  const expected = { dllSha256: digestFile(path.join(inputs, 'official-original', 'bin', '64bit', 'w32-pthreads.dll')),
    generatorSha256: recipe.files[0].sha256, files: list(directory),
    generation: 'node-v1', generatorRecipe: recipe };
  if (fs.existsSync(marker)) {
    if (JSON.stringify(json(marker)) !== JSON.stringify(expected)) fail('pthread receipt mismatch');
  } else fs.writeFileSync(marker, JSON.stringify(expected, null, 2) + '\n', { flag: 'wx' });
}

function assets(inputs) {
  verifySources(inputs);
  const entries = implementations().flatMap(({ implementation }) => implementation.assets(inputs));
  const setup = require('../scripts/obs-bridge-setup-common.cjs');
  for (const file of downloadSpecs()) {
    const source = path.join(inputs, 'cache', file.file);
    setup.assertDownload(source, file.sha256, file.bytes);
    entries.push({ path: `obs-plugins/64bit/${file.file}`, bytes: file.bytes, sha256: file.sha256, from: source });
  }
  const names = entries.map(entry => entry.path.toLowerCase());
  if (new Set(names).size !== names.length) fail('asset collision');
  return entries;
}

function compiledPlugins() {
  const registered = implementations().map(({ definition, implementation }) => {
    const { target, module } = implementation.inputs();
    return {
      name: definition.name,
      target,
      module,
      destination: `obs-plugins/64bit/${module}.dll`,
      implementation,
    };
  });
  const names = registered.map(plugin => plugin.name);
  const targets = registered.map(plugin => plugin.target);
  const modules = registered.map(plugin => plugin.module);
  const destinations = registered.map(plugin => plugin.destination.toLowerCase());
  if (new Set(names).size !== names.length || new Set(targets).size !== targets.length
    || new Set(modules).size !== modules.length || new Set(destinations).size !== destinations.length
    || registered.some(plugin => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(plugin.target)
      || !/^[a-z0-9][a-z0-9-]*$/.test(plugin.module)
      || plugin.destination !== `obs-plugins/64bit/${plugin.module}.dll`)) {
    fail('invalid compiled plugin providers');
  }
  return registered;
}

function applyPlans(runtime, deployments, extraFiles = [], reserved = []) {
  const plan = [...deployments.flatMap(deployment => deployment.plan), ...extraFiles];
  const protectedPaths = [...reserved, ...deployments.flatMap(deployment => deployment.reserved)];
  deploymentCommon.validatePlan(runtime, plan, protectedPaths);
  deploymentCommon.copyPlan(plan);
  for (const deployment of deployments) deployment.record?.();
}

function deploy({ inputsDirectory, outputDir, providers, includeStock = true }) {
  const runtimeContext = deploymentCommon.validateRuntime(inputsDirectory, outputDir);
  const registry = readRegistry();
  const selectedProviders = providers || registry.plugins.filter(plugin => plugin.provider)
    .map(definition => require(providerPath(definition)));
  const providerContext = { ...runtimeContext, includeStock };
  const deployments = selectedProviders.map(provider => {
    if (!provider || typeof provider.prepare !== 'function') {
      throw new Error('Unsupported plugin provider contract in deployment registry');
    }
    const deployment = provider.prepare({ inputsDirectory, outputDir }, providerContext);
    if (!deployment || !Array.isArray(deployment.plan) || !Array.isArray(deployment.reserved)
      || (deployment.record !== undefined && typeof deployment.record !== 'function')) {
      throw new Error('Invalid deployment returned by plugin provider');
    }
    return deployment;
  });
  const registryFiles = includeStock ? downloadSpecs(registry).map(file => {
    const source = path.join(inputsDirectory, 'cache', file.file);
    setupCommon.assertDownload(source, file.sha256, file.bytes);
    return {
      pin: { size: file.bytes, sha256: file.sha256 },
      source,
      destination: path.join(runtimeContext.runtime, file.destination),
    };
  }) : [];
  const reserved = includeStock ? ['bin/64bit/plugins-provenance.json'] : [];
  applyPlans(runtimeContext.runtime, deployments, registryFiles, reserved);
  if (includeStock) recordPrepared(inputsDirectory, runtimeContext.runtime);
}

function prepare(inputs, runtime) {
  const entries = assets(inputs).map(entry => ({
    pin: { size: entry.bytes, sha256: entry.sha256 },
    source: entry.from,
    destination: safeTarget(runtime, entry.path),
  }));
  deploymentCommon.validatePlan(runtime, entries, ['bin/64bit/plugins-provenance.json']);
  deploymentCommon.copyPlan(entries);
  recordPrepared(inputs, runtime);
}

function recordPrepared(inputs, runtime) {
  const marker = path.join(runtime, 'bin', '64bit', 'plugins-provenance.json');
  if (fs.existsSync(marker)) fail('receipt already exists');
  const entries = assets(inputs);
  for (const entry of entries) {
    const target = safeTarget(runtime, entry.path);
    if (helpers().assertPlain(target).size !== entry.bytes || digestFile(target) !== entry.sha256) {
      fail('deployed asset mismatch');
    }
  }
  const receipt = { schema: 1, releaseReady: false, origin: origin(inputs, runtime),
    files: entries.map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 })), compiled: [] };
  fs.writeFileSync(marker, JSON.stringify(receipt, null, 2) + '\n');
}

function verify(inputs, runtime, { prepared = false, checkBuild = true } = {}) {
  const receipt = json(path.join(runtime, 'bin', '64bit', 'plugins-provenance.json'));
  const expected = assets(inputs).map(({ path: file, bytes, sha256 }) => ({ path: file, bytes, sha256 }));
  if (receipt.schema !== 1 || receipt.releaseReady !== false || JSON.stringify(receipt.origin) !== JSON.stringify(origin(inputs, runtime))
    || JSON.stringify(receipt.files) !== JSON.stringify(expected) || !Array.isArray(receipt.compiled)) fail('provenance mismatch');
  const compiled = compiledPlugins();
  const modules = compiled.map(plugin => plugin.module);
  if (new Set(receipt.compiled.map(entry => entry.module)).size !== receipt.compiled.length) fail('duplicate compiled module');
  for (const entry of receipt.compiled) {
    const plugin = compiled.find(candidate => candidate.module === entry.module);
    if (!plugin || !modules.includes(entry.module) || entry.path !== plugin.destination
      || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || !/^[a-f0-9]{64}$/.test(entry.sha256)) fail('invalid compiled inventory');
    if (checkBuild) {
      const built = plugin.implementation.compiled(path.dirname(runtime));
      if (built.bytes !== entry.bytes || built.sha256 !== entry.sha256) fail('build output mismatch');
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
  const entries = compiledPlugins().map(plugin => plugin.implementation.compiled(path.dirname(runtime)));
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

function sourceNames() {
  const names = implementations().filter(({ implementation }) => !implementation.sourceDirectory)
    .map(({ definition }) => `${definition.name}-source`);
  return names.length ? ['plugins-parent', ...names] : [];
}

module.exports = { pins, sourceNames,
  acquire, writePthreadReceipt, verifySources, derive, origin, assets,
  compiledPlugins, prepare, recordPrepared, verify, record,
  validateRegistry, readRegistry, downloadSpecs, deploy, applyPlans };

if (require.main === module) {
  const args = process.argv.slice(2);
  const [command, inputs, directory] = args;
  if (command === 'deploy') {
    try {
      const options = setupCommon.parseArgs(args.slice(1));
      setupCommon.assertOptions(options, ['inputsDirectory', 'outputDir']);
      deploy(options);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  } else if (!inputs) fail('missing inputs');
  else if (command === 'acquire') acquire(path.resolve(inputs));
  else if (command === 'node-pthread-receipt') writePthreadReceipt(path.resolve(inputs));
  else if (command === 'verify-sources') verifySources(path.resolve(inputs));
  else if (command === 'derive' && directory) derive(path.resolve(inputs), path.resolve(directory));
  else if (command === 'prepare' && directory) prepare(path.resolve(inputs), path.resolve(directory));
  else if (command === 'record' && directory) record(path.resolve(inputs), path.resolve(directory));
  else if (command === 'origin' && directory) origin(path.resolve(inputs), path.resolve(directory));
  else fail('invalid arguments');
}
