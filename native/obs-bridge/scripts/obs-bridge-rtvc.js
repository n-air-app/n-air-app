const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const fail = message => { throw new Error(`Bridge package: RTVC ${message}`); };

function assertPlain(file, directory = false) {
  for (let cursor = path.resolve(file); ; cursor = path.dirname(cursor)) {
    if (fs.lstatSync(cursor).isSymbolicLink()) fail('linked path');
    if (path.dirname(cursor) === cursor) break;
  }
  const stat = fs.lstatSync(file);
  if (directory ? !stat.isDirectory() : !stat.isFile()) fail('invalid file type');
  return stat;
}

function validateRtvcInputs(inputs) {
  const safe = value => typeof value === 'string' && value.length > 0 && !/[:<>"|?*]/.test(value)
    && ![...value].some(character => character.charCodeAt(0) < 32)
    && value.split(/[\\/]/).every(part => part && !['.', '..'].includes(part) && !/[. ]$/.test(part)
      && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
  const pin = (size, hash) => Number.isSafeInteger(size) && size > 0 && /^[a-f0-9]{64}$/.test(hash);
  if (inputs.schema !== 2 || inputs.releaseReady !== false || inputs.inputIdentity?.provider !== 'n-air-app'
    || !Array.isArray(inputs.inputIdentity.downloads) || inputs.inputIdentity.downloads.length !== 3
    || !Array.isArray(inputs.files) || !inputs.files.length
    || typeof inputs.pluginVersion !== 'string' || typeof inputs.runtimeVersion !== 'string'
    || Object.hasOwn(inputs, 'baselinePackage')) fail('invalid independent inputs');
  const downloads = new Map();
  const names = new Set();
  for (const spec of inputs.inputIdentity.downloads) {
    if (!safe(spec.file) || /[\\/]/.test(spec.file) || !pin(spec.bytes, spec.sha256) || typeof spec.url !== 'string'
      || !/^https:\/\/github\.com\/n-air-app\/(rtvc_plugin|rtvc_runtime)\/releases\/download\/[^/]+\/[^/]+$/.test(spec.url)
      || downloads.has(spec.url) || names.has(spec.file.toLowerCase())) fail('invalid download pin');
    downloads.set(spec.url, spec);
    names.add(spec.file.toLowerCase());
  }
  const destinations = new Set(['rtvc-provenance.json', 'official-runtime-provenance.json', 'spout-provenance.json',
    'plugins-provenance.json', 'obs.dll', 'obs-ffmpeg-mux.exe']);
  const sources = new Set();
  for (const file of inputs.files) {
    const spec = downloads.get(file.origin);
    const destination = typeof file.destination === 'string' ? file.destination.replace(/\\/g, '/').toLowerCase() : '';
    const source = typeof file.source === 'string' ? file.source.replace(/\\/g, '/').toLowerCase() : '';
    if (!safe(file.source) || !safe(file.destination) || !pin(file.size, file.sha256) || !spec
      || !source.startsWith('obs-plugins/64bit/') || destinations.has(destination) || sources.has(source)
      || !(destination.startsWith('obs-plugins/64bit/') || !destination.includes('/'))
      || (!spec.file.endsWith('.zip') && (spec.bytes !== file.size || spec.sha256 !== file.sha256))) fail('unsafe asset pin');
    destinations.add(destination);
    sources.add(source);
  }
  for (const destination of destinations) {
    if ([...destinations].some(other => other.startsWith(destination + '/'))) fail('path overlap');
  }
  if ([...downloads.keys()].some(url => !inputs.files.some(file => file.origin === url))) fail('unused download');
  return inputs;
}

function verifyRtvcInput(directory, inputsPath) {
  assertPlain(inputsPath);
  const inputs = validateRtvcInputs(readJson(inputsPath));
  assertPlain(directory, true);
  const marker = path.join(directory, 'rtvc-input-provenance.json');
  assertPlain(marker);
  const receipt = readJson(marker);
  if (receipt.schema !== 1 || receipt.inputsSha256 !== digest(inputsPath) || receipt.releaseReady !== false
    || Object.hasOwn(receipt, 'baselinePackage')
    || JSON.stringify(receipt.inputIdentity) !== JSON.stringify(inputs.inputIdentity)
    || JSON.stringify(receipt.files) !== JSON.stringify(inputs.files)) fail('input provenance mismatch');
  const expected = new Set(['rtvc-input-provenance.json']);
  for (const file of inputs.files) {
    const relative = file.source.replace(/\\/g, '/');
    const installed = path.join(directory, relative);
    if (assertPlain(installed).size !== file.size || digest(installed) !== file.sha256) fail(`input mismatch ${relative}`);
    expected.add(relative);
  }
  const walk = (folder, prefix = '') => {
    assertPlain(folder, true);
    for (const name of fs.readdirSync(folder)) {
      const relative = prefix + name;
      const file = path.join(folder, name);
      if (fs.lstatSync(file).isDirectory()) {
        if (![...expected].some(entry => entry.startsWith(relative + '/'))) fail('extra input directory');
        walk(file, relative + '/');
      } else {
        assertPlain(file);
        if (!expected.has(relative)) fail('extra input file');
      }
    }
  };
  walk(directory);
  return inputs;
}

function verifyUpstreamRtvc(runtimeRoot, runtime, obsSha256, inputsPath,
  deployScript = path.join(__dirname, '..', 'official', 'deploy-official-rtvc.cjs')) {
  assertPlain(inputsPath);
  assertPlain(deployScript);
  const inputs = validateRtvcInputs(readJson(inputsPath));
  const marker = path.join(runtime, 'rtvc-provenance.json');
  assertPlain(marker);
  const receipt = readJson(marker);
  if (receipt.generation !== 'node-v1') fail('unknown deploy generation');
  require('./obs-bridge-setup-common.cjs').assertRecipe(receipt.generatorRecipe, 'rtvc');
  const deployHash = receipt.generatorRecipe.files[0].sha256;
  if (digest(deployScript) !== deployHash) fail('deploy recipe mismatch');
  if (receipt.schema !== inputs.schema || receipt.inputsSha256 !== digest(inputsPath)
    || receipt.deployScriptSha256 !== deployHash || receipt.builtObsSha256 !== obsSha256
    || receipt.releaseReady !== false || Object.hasOwn(receipt, 'baselinePackage')
    || JSON.stringify(receipt.inputIdentity) !== JSON.stringify(inputs.inputIdentity) || receipt.pluginVersion !== inputs.pluginVersion
    || receipt.runtimeVersion !== inputs.runtimeVersion || JSON.stringify(receipt.files) !== JSON.stringify(inputs.files)) {
    throw new Error('Bridge package: RTVC provenance mismatch');
  }
  for (const file of inputs.files) {
    if (path.isAbsolute(file.destination) || file.destination.includes(':') || file.destination.split(/[\\/]/).includes('..')) {
      throw new Error('Bridge package: unsafe RTVC asset path');
    }
    const destination = file.destination.replace(/\\/g, '/');
    const directory = destination.startsWith('obs-plugins/') ? runtimeRoot : runtime;
    const installed = path.join(directory, destination);
    const stat = assertPlain(installed);
    if (!stat.isFile() || stat.size !== file.size || digest(installed) !== file.sha256) {
      throw new Error(`Bridge package: RTVC asset mismatch ${file.destination}`);
    }
  }
}

module.exports = { verifyUpstreamRtvc, validateRtvcInputs, verifyRtvcInput };

if (require.main === module) {
  const [command, directory, inputsPath] = process.argv.slice(2);
  if (command !== 'verify-input' || !directory || !inputsPath) fail('invalid arguments');
  verifyRtvcInput(path.resolve(directory), path.resolve(inputsPath));
}
