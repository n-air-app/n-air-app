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
  const fixtureParent = path.dirname(process.env.OBS_MUX_BUILT_OBS);
  const root = fs.mkdtempSync(path.join(fixtureParent, 'mux-setup-test-'));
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
    const coreFromSource = process.env.OBS_MUX_CORE_FROM_SOURCE === 'ON';
    const sdk = path.join(root, 'sdk');
    fs.mkdirSync(path.join(sdk, 'include', 'util'), { recursive: true });
    fs.mkdirSync(path.join(sdk, 'lib'));
    for (const file of ['include/obs.h', 'include/util/pipe.h', 'lib/obs.lib']) {
      fs.copyFileSync(path.join(process.env.OBS_MUX_SDK_DIR, file), path.join(sdk, file));
    }
    const args = ['-SourceDir', source, '-DepsDir', process.env.OBS_MUX_DEPS_DIR,
      '-SdkDir', coreFromSource ? sdk : process.env.OBS_MUX_SDK_DIR, '-RuntimeDir', runtime,
      ...(coreFromSource ? ['-BuildCoreFromSource'] : [])];
    if (coreFromSource) {
      const legacy = args.filter(arg => arg !== '-BuildCoreFromSource');
      assert.notEqual(ps('prepare-mux-sdk.ps1', [...legacy, '-CheckOnly']).status, 0);
    }
    if (coreFromSource) fs.unlinkSync(path.join(runtime, 'w32-pthreads.dll'));
    const wrapperPath = path.join(source, 'CMakeLists.txt');
    const currentWrapper = fs.readFileSync(path.join(patches, 'libobs-only.cmake'), 'utf8').replace(/\r\n/g, '\n');
    const coreWrapper = currentWrapper.slice(0, currentWrapper.indexOf('function(setup_plugin_target'));
    assert.equal(crypto.createHash('sha256').update(coreWrapper).digest('hex'), inputs.previousCoreWrapperSha256);
    const oldWrapper = coreWrapper.replace(
      /option\(NAIR_MUX_BUILD_CORE_FROM_SOURCE[^\n]*\nif\(NAIR_MUX_BUILD_CORE_FROM_SOURCE\)\n {2}add_subdirectory\(deps\/w32-pthreads\)\nelse\(\)\n([\s\S]*?)\nendif\(\)/,
      (_match, imported) => imported.split('\n').map(line => line.slice(2)).join('\n'),
    );
    assert.equal(crypto.createHash('sha256').update(oldWrapper).digest('hex'), inputs.previousWrapperSha256);
    fs.writeFileSync(wrapperPath, oldWrapper);
    const initialCheck = ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']);
    assert.equal(initialCheck.status, 0, initialCheck.stderr);
    const transitionPath = path.join(source, 'libobs', 'obs-source-transition.c');
    const baselineTransition = fs.readFileSync(transitionPath);
    const slideshowPath = path.join(source, 'plugins', 'image-source', 'obs-slideshow.c');
    const baselineSlideshow = fs.readFileSync(slideshowPath);
    const baselinePipe = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'));
    assert.equal(ps('prepare-mux-sdk.ps1', args).status, 0);
    for (const file of ['obs-30.2.4sl41-windows-mux-drain.patch', 'obs-30.2.4sl41-transition-clear-ownership.patch',
      'obs-30.2.4sl41-slideshow-transition-ownership.patch']) {
      assert.equal(run('git', ['-C', source, 'apply', '--reverse', path.join(patches, file)]).status, 0);
    }
    assert.deepEqual(fs.readFileSync(transitionPath), baselineTransition);
    assert.deepEqual(fs.readFileSync(slideshowPath), baselineSlideshow);
    fs.writeFileSync(wrapperPath, oldWrapper);
    // Emulate a previously prepared mux-only checkout without the ownership patch.
    assert.equal(run('git', ['-C', source, 'apply', path.join(patches, 'obs-30.2.4sl41-windows-mux-drain.patch')]).status, 0);
    const check = ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']);
    assert.equal(check.status, 0, check.stderr);
    const migrationPipe = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'));
    assert.notDeepEqual(migrationPipe, baselinePipe);
    assert.deepEqual(fs.readFileSync(transitionPath), baselineTransition);
    fs.writeFileSync(transitionPath, 'unrecognized transition edit');
    assert.notEqual(ps('prepare-mux-sdk.ps1', args).status, 0);
    assert.deepEqual(fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c')), migrationPipe);
    assert.equal(fs.readFileSync(wrapperPath, 'utf8'), oldWrapper);
    fs.writeFileSync(transitionPath, baselineTransition);
    assert.equal(fs.readFileSync(wrapperPath, 'utf8'), oldWrapper);
    for (let i = 0; i < 2; i++) {
      const prepared = ps('prepare-mux-sdk.ps1', args);
      assert.equal(prepared.status, 0, prepared.stderr);
    }
    const text = fs.readFileSync(path.join(source, 'libobs', 'util', 'pipe-windows.c'), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), inputs.patchedPipeSha256);
    assert.equal(fs.readFileSync(wrapperPath, 'utf8'), currentWrapper);
    const patchedSlideshow = fs.readFileSync(slideshowPath);
    assert.equal(crypto.createHash('sha256').update(patchedSlideshow.toString('utf8').replace(/\r\n/g, '\n')).digest('hex'), inputs.patchedSlideshowSha256);
    fs.writeFileSync(slideshowPath, Buffer.concat([patchedSlideshow, Buffer.from('\n// unknown edit\n')]));
    assert.notEqual(ps('prepare-mux-sdk.ps1', args).status, 0);
    fs.writeFileSync(slideshowPath, patchedSlideshow);
    const patchedTransition = fs.readFileSync(transitionPath);
    assert.equal(crypto.createHash('sha256').update(patchedTransition.toString('utf8').replace(/\r\n/g, '\n')).digest('hex'), inputs.patchedTransitionSha256);
    assert.equal(ps('prepare-mux-sdk.ps1', [...args, '-CheckOnly']).status, 0);
    assert.deepEqual(fs.readFileSync(transitionPath), patchedTransition);
    fs.writeFileSync(transitionPath, Buffer.concat([patchedTransition, Buffer.from('\n// unknown edit\n')]));
    assert.notEqual(ps('prepare-mux-sdk.ps1', args).status, 0);
    fs.writeFileSync(transitionPath, patchedTransition);
    const wrapper = path.join(source, 'CMakeLists.txt');
    const preparedWrapper = fs.readFileSync(wrapper);
    fs.writeFileSync(wrapper, Buffer.concat([preparedWrapper, Buffer.from('\n# unknown wrapper edit\n')]));
    assert.notEqual(ps('prepare-mux-sdk.ps1', args).status, 0);
    fs.writeFileSync(wrapper, preparedWrapper);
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
    const deployArgs = ['-BaseRuntime', runtime, '-BuiltObs', process.env.OBS_MUX_BUILT_OBS,
      ...(coreFromSource ? ['-BuildCoreFromSource', '-BuiltPthreads', process.env.OBS_MUX_BUILT_PTHREADS] : [])];
    if (coreFromSource) {
      assert.notEqual(ps('deploy-mux-runtime.ps1', ['-BaseRuntime', runtime,
        '-BuiltObs', process.env.OBS_MUX_BUILT_OBS, '-BuildCoreFromSource', '-OutputDir', output]).status, 0);
    }
    assert.notEqual(ps('deploy-mux-runtime.ps1', [...deployArgs, '-OutputDir', runtime]).status, 0);
    for (let i = 0; i < 2; i++) {
      const deployed = ps('deploy-mux-runtime.ps1', [...deployArgs, '-OutputDir', output]);
      assert.equal(deployed.status, 0, deployed.stderr);
    }
    assert.equal(hash(path.join(output, 'obs.dll')), hash(process.env.OBS_MUX_BUILT_OBS));
    assert.equal(hash(path.join(output, 'obs-ffmpeg-mux.exe')), hash(path.join(original, 'obs-ffmpeg-mux.exe')));
    const provenance = JSON.parse(fs.readFileSync(path.join(output, 'mux-sdk-provenance.json'), 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(provenance.commit, inputs.commit);
    assert.equal(provenance.transitionPatchSha256, hash(path.join(patches, 'obs-30.2.4sl41-transition-clear-ownership.patch')));
    assert.equal(provenance.coreBuildMode, coreFromSource ? 'source-libobs-w32-pthreads' : 'libobs-imported-w32-pthreads');
    assert.equal(provenance.w32PthreadsSha256, hash(path.join(output, 'w32-pthreads.dll')));
    assert.equal(hash(path.join(output, 'w32-pthreads.dll')),
      hash(coreFromSource ? process.env.OBS_MUX_BUILT_PTHREADS : path.join(runtime, 'w32-pthreads.dll')));
    const builtPlugin = path.resolve(path.dirname(process.env.OBS_MUX_BUILT_OBS), '..', 'plugins', 'image-source', 'image-source.dll');
    if (fs.existsSync(builtPlugin + '.provenance.json')) {
      const pluginDir = path.join(output, 'obs-plugins', '64bit');
      fs.mkdirSync(pluginDir, { recursive: true });
      const destination = path.join(pluginDir, 'image-source.dll');
      fs.copyFileSync(path.join(original, 'obs-plugins', '64bit', 'image-source.dll'), destination);
      for (let i = 0; i < 2; i++) {
        const deployed = ps('deploy-mux-image-source.ps1', ['-BuiltImageSource', builtPlugin, '-OutputDir', output]);
        assert.equal(deployed.status, 0, deployed.stderr);
      }
      const record = JSON.parse(fs.readFileSync(path.join(output, 'mux-sdk-provenance.json'), 'utf8').replace(/^\uFEFF/, ''));
      assert.equal(record.imageSourceSha256, hash(builtPlugin));
      assert.equal(record.slideshowPatchSha256, hash(path.join(patches, 'obs-30.2.4sl41-slideshow-transition-ownership.patch')));
      assert.equal(record.slideshowSourceSha256, inputs.patchedSlideshowSha256);
      assert.equal(record.wrapperSha256, provenance.wrapperSha256);
      const counterfeit = path.join(root, 'counterfeit.dll');
      fs.writeFileSync(counterfeit, 'not the recorded build');
      fs.copyFileSync(builtPlugin + '.provenance.json', counterfeit + '.provenance.json');
      assert.notEqual(ps('deploy-mux-image-source.ps1', ['-BuiltImageSource', counterfeit, '-OutputDir', output]).status, 0);
      assert.equal(hash(destination), hash(builtPlugin));
      fs.writeFileSync(destination, 'unknown plugin');
      assert.notEqual(ps('deploy-mux-image-source.ps1', ['-BuiltImageSource', builtPlugin, '-OutputDir', output]).status, 0);
    }
    assert.equal(hash(path.join(original, 'obs.dll')), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
