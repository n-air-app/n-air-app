const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyUpstreamRtvc } = require('./obs-bridge-rtvc');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
let directory;
let runtime;
let inputsPath;
let script;
let inputs;
let receipt;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-rtvc-'));
  runtime = path.join(directory, 'bin', '64bit');
  fs.mkdirSync(runtime, { recursive: true });
  script = path.join(directory, 'deploy.ps1');
  fs.writeFileSync(script, 'deploy');
  inputsPath = path.join(directory, 'inputs.json');
  inputs = { schema: 1, baselinePackage: 'baseline@1', pluginVersion: '1', runtimeVersion: '2', files: [] };
  for (const destination of ['obs-plugins\\64bit\\plugin.dll', 'obs-plugins\\64bit\\VVFX\\rtvc.vvfx', 'mkl.dll']) {
    const bytes = Buffer.from(destination);
    inputs.files.push({ destination, size: bytes.length, sha256: hash(bytes) });
    const file = path.join(destination.startsWith('obs-plugins\\') ? directory : runtime, destination);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  fs.writeFileSync(inputsPath, JSON.stringify(inputs));
  receipt = { ...inputs, inputsSha256: hash(fs.readFileSync(inputsPath)), deployScriptSha256: hash('deploy'), builtObsSha256: 'obs' };
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function verify() {
  fs.writeFileSync(path.join(runtime, 'rtvc-provenance.json'), '\uFEFF' + JSON.stringify(receipt));
  return verifyUpstreamRtvc(directory, runtime, 'obs', inputsPath, script);
}

test('accepts upstream plugin/VVFX and bin dependencies in their separate layouts', () => {
  expect(verify).not.toThrow();
});

test.each(['pluginVersion', 'runtimeVersion', 'builtObsSha256', 'deployScriptSha256', 'inputsSha256'])('rejects modified receipt %s', field => {
  receipt[field] = 'changed';
  expect(verify).toThrow(/RTVC provenance mismatch/);
});

test('rejects missing dependency even if a copy exists in the plugin directory', () => {
  fs.renameSync(path.join(runtime, 'mkl.dll'), path.join(directory, 'obs-plugins', '64bit', 'mkl.dll'));
  expect(verify).toThrow(/ENOENT/);
});

test('rejects modified dependency with unchanged size', () => {
  fs.writeFileSync(path.join(runtime, 'mkl.dll'), 'changed');
  expect(verify).toThrow(/RTVC asset mismatch/);
});
