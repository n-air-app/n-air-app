'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const patches = path.resolve(__dirname, '..', 'patches');
const inputs = require('../patches/mux-sdk-inputs.json');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120000 });
  assert.ifError(result.error);
  return result;
}
function ps(script, args) {
  return run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(patches, script), ...args]);
}
test('fixed mux SDK preparation is clean, idempotent, isolated and fails closed', {
  skip: process.platform !== 'win32' || !process.env.OBS_MUX_SOURCE_DIR,
}, () => {
  const root = fs.mkdtempSync(path.resolve(__dirname, '..', 'build', 'mux-setup-test-'));
  const source = path.join(root, 'source');
  const runtime = path.join(root, 'runtime');
  const output = path.join(root, 'output');
  const original = process.env.OBS_MUX_BASE_RUNTIME_DIR;
  const before = hash(path.join(original, 'obs.dll'));
  try {
    const clone = run('git', ['clone', '--quiet', '--no-hardlinks', process.env.OBS_MUX_SOURCE_DIR, source]);
    assert.equal(clone.status, 0, clone.stderr);
    fs.mkdirSync(runtime);
    for (const file of ['obs.dll', 'w32-pthreads.dll', 'obs-ffmpeg-mux.exe', 'avcodec-61.dll',
      'avformat-61.dll', 'avutil-59.dll', 'swresample-5.dll', 'swscale-8.dll', 'zlib.dll']) {
      fs.copyFileSync(path.join(original, file), path.join(runtime, file));
    }
    if (fs.existsSync(path.join(original, 'obs.original.dll'))) {
      fs.copyFileSync(path.join(original, 'obs.original.dll'), path.join(runtime, 'obs.original.dll'));
    }
    const args = ['-SourceDir', source, '-DepsDir', process.env.OBS_MUX_DEPS_DIR,
      '-SdkDir', process.env.OBS_MUX_SDK_DIR, '-RuntimeDir', runtime];
    const baselinePipe = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'));
    const check = ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']);
    assert.equal(check.status, 0, check.stderr);
    assert.deepEqual(fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c')), baselinePipe);
    for (let i = 0; i < 2; i++) {
      const prepared = ps('prepare-mux-sdk.ps1', args);
      assert.equal(prepared.status, 0, prepared.stderr);
    }
    const text = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), inputs.patchedPipeSha256);
    fs.writeFileSync(path.join(source, 'experimental.txt'), 'forbidden');
    const dirty = ps('prepare-mux-sdk.ps1', args);
    assert.notEqual(dirty.status, 0);
    assert.match(dirty.stderr, /Unexpected SDK source change/);
    fs.unlinkSync(path.join(source, 'experimental.txt'));
    const patchedPipe = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'));
    fs.writeFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'), 'unrelated patch');
    assert.notEqual(ps('prepare-mux-sdk.ps1', args).status, 0);
    fs.writeFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'), patchedPipe);
    fs.writeFileSync(path.join(runtime, 'obs.dll'), 'wrong baseline');
    const wrongRuntime = ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']);
    assert.notEqual(wrongRuntime.status, 0);
    assert.match(wrongRuntime.stderr, /Runtime obs.dll does not match/);
    const pinnedBaseline = fs.existsSync(path.join(original, 'obs.original.dll'))
      ? path.join(original, 'obs.original.dll') : path.join(original, 'obs.dll');
    fs.copyFileSync(pinnedBaseline, path.join(runtime, 'obs.dll'));
    assert.equal(ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']).status, 0);
    const deployArgs = ['-BaseRuntime', runtime, '-BuiltObs', process.env.OBS_MUX_BUILT_OBS];
    assert.notEqual(ps('deploy-mux-runtime.ps1', [...deployArgs, '-OutputDir', runtime]).status, 0);
    for (let i = 0; i < 2; i++) {
      const deployed = ps('deploy-mux-runtime.ps1', [...deployArgs, '-OutputDir', output]);
      assert.equal(deployed.status, 0, deployed.stderr);
    }
    assert.equal(hash(path.join(output, 'obs.dll')), hash(process.env.OBS_MUX_BUILT_OBS));
    assert.equal(hash(path.join(output, 'obs-ffmpeg-mux.exe')), hash(path.join(original, 'obs-ffmpeg-mux.exe')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(output, 'mux-sdk-provenance.json'), 'utf8').replace(/^\uFEFF/, '')).commit, inputs.commit);
    assert.equal(hash(path.join(original, 'obs.dll')), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
