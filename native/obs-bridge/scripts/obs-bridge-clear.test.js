const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const common = require('./obs-bridge-setup-common.cjs');
const { clearNative } = require('./clear-obs-bridge.cjs');
let root;
const targets = [
  '.local/obs-official-node-30.2.3-inputs/cache/sdk.zip',
  '.local/obs-official-node-build/build-official-30.2.3-ninja/obs_backend.exe',
  '.local/obs-bridge-stage/resources/obs-bridge/obs_bridge.node',
  '.local/obs-bridge-e2e/profile/data',
  '.local/obs-bridge-selection.json',
  'native/obs-bridge/CMakeUserPresets.json',
];
const put = file => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), 'fixture');
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-clear-'));
  targets.forEach(put);
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

test('deletes current generated paths and can be repeated', () => {
  const keep = ['native/obs-bridge/src/backend.cpp', 'native/obs-bridge/CMakePresets.json',
    'node_modules/module/index.js', 'bundles/renderer.js', 'dist/package.exe', '.local/unrelated.txt'];
  keep.forEach(put);
  clearNative({ root });
  for (const file of targets) expect(fs.existsSync(path.join(root, file))).toBe(false);
  for (const file of keep) expect(fs.readFileSync(path.join(root, file), 'utf8')).toBe('fixture');
  clearNative({ root });
});

test('dry-run leaves all files unchanged', () => {
  put('.local/obs-bridge-stage/resources/.obs-bridge-lease');
  const before = common.inventory(root);
  clearNative({ root, dryRun: true });
  expect(common.inventory(root)).toEqual(before);
});

test('clears generated stages even with old corrupt leases and interrupted staging', () => {
  for (const name of ['obs-bridge-stage', 'obs-bridge-e2e']) {
    const lease = `.local/${name}/resources/.obs-bridge-lease`;
    put(lease);
    fs.writeFileSync(path.join(root, lease), Buffer.alloc(13));
    put(`.local/${name}/resources/.obs-bridge-pending/file`);
  }
  const scenes = 'profile/SceneCollections/manifest.json';
  put(scenes);
  clearNative({ root });
  for (const file of targets) expect(fs.existsSync(path.join(root, file))).toBe(false);
  expect(fs.existsSync(path.join(root, '.local/obs-bridge-stage'))).toBe(false);
  expect(fs.existsSync(path.join(root, '.local/obs-bridge-e2e'))).toBe(false);
  expect(fs.readFileSync(path.join(root, scenes), 'utf8')).toBe('fixture');
});

test('rejects a linked target before deleting anything', () => {
  const inputs = path.join(root, '.local/obs-official-node-30.2.3-inputs');
  const foreign = path.join(root, 'foreign');
  put('foreign/keep');
  fs.rmSync(inputs, { recursive: true });
  fs.symlinkSync(foreign, inputs, process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => clearNative({ root })).toThrow(/reparse point/);
  expect(fs.existsSync(path.join(root, targets[1]))).toBe(true);
  expect(fs.readFileSync(path.join(foreign, 'keep'), 'utf8')).toBe('fixture');
});
