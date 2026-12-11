'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const ts = require('typescript');

process.env.PATH = `${process.env.OBS_BRIDGE_RUNTIME};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);
function loadModules() {
  const root = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
  const modules = new Map();
  const parent = module;
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const filename = path.join(root, `${name}.ts`);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const loaded = new Module(filename, parent);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(root);
    const originalRequire = loaded.require.bind(loaded);
    loaded.require = specifier => specifier.startsWith('./') ? load(specifier.slice(2)) : originalRequire(specifier);
    modules.set(name, loaded);
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  }
  return { ...load('bridge-session'), ...load('native-transport'), ...load('display-facade') };
}

app.whenReady().then(async () => {
  let session;
  let window;
  try {
    window = new BrowserWindow({ width: 640, height: 480, show: true });
    await window.loadURL('data:text/html,<html><body>OBS display integration fixture</body></html>');
    const handle = window.getNativeWindowHandle();
    const hwnd = (handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())).toString();
    const { BridgeSession, NativeBridgeTransport, createDisplayFacade } = loadModules();
    const callbackErrors = [];
    session = new BridgeSession('display-integration',
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    session.request('backend.init', ['ja-JP', process.env.OBS_BRIDGE_CONFIG, process.env.OBS_BRIDGE_RUNTIME]);
    assert.equal(session.request('backend.resetVideo', [{
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    }]), 0);
    const source = session.request('source.create', ['color_source_v3', 'display-color', {
      width: 320, height: 180, color: 0xff00ff00,
    }]);
    session.request('global.setOutputSource', [0, source.id]);
    assert.throws(() => session.request('display.create', [hwnd, 'missing-canvas', 0, false, 'unknown']), { code: 'invalid_reference' });
    const { NodeObs, ERenderingMode } = createDisplayFacade(session);
    NodeObs.OBS_content_createDisplay(handle, 'main', ERenderingMode.OBS_MAIN_RENDERING);
    NodeObs.OBS_content_moveDisplay('main', 20, 30);
    NodeObs.OBS_content_resizeDisplay('main', 320, 180);
    NodeObs.OBS_content_setPaddingSize('main', 0);
    assert.deepEqual(NodeObs.OBS_content_getDisplayPreviewSize('main'), { width: 320, height: 180 });
    assert.deepEqual(NodeObs.OBS_content_getDisplayPreviewOffset('main'), { x: 0, y: 0 });
    NodeObs.OBS_content_createSourcePreviewDisplay(handle, 'display-color', 'preview');
    NodeObs.OBS_content_resizeDisplay('preview', 160, 90);
    NodeObs.OBS_content_moveDisplay('preview', 360, 30);
    const previewScene = session.request('scene.create', ['非出力preview']);
    const previewColor = session.request('source.create', ['color_source_v3', 'preview-only-color', {
      width: 320, height: 180, color: 0xffff0000,
    }]);
    session.request('scene.add', [previewScene.id, previewColor.id]);
    NodeObs.OBS_content_createSourcePreviewDisplay(handle, '非出力preview', 'scene-preview');
    NodeObs.OBS_content_resizeDisplay('scene-preview', 160, 90);
    NodeObs.OBS_content_moveDisplay('scene-preview', 20, 240);
    NodeObs.OBS_content_setShouldDrawUI('scene-preview', false);
    NodeObs.OBS_content_createSourcePreviewDisplay(handle, '非出力preview', 'scene-preview-second');
    NodeObs.OBS_content_resizeDisplay('scene-preview-second', 160, 90);
    NodeObs.OBS_content_moveDisplay('scene-preview-second', 200, 240);
    assert.deepEqual(session.request('global.getOutputSource', [0]), source);
    // AUX preview shows the tree without adding it to main audio activation.
    assert.equal(session.request('source.get', [previewScene.id, 'showing']), true);
    assert.equal(session.request('source.get', [previewScene.id, 'active']), false);
    assert.equal(session.request('source.get', [previewColor.id, 'showing']), true);
    assert.equal(session.request('source.get', [previewColor.id, 'active']), false);
    const sceneFilter = session.request('filter.create', ['color_filter_v2', 'scene-preview-filter', { brightness: 0.2 }]);
    session.request('source.addFilter', [previewScene.id, sceneFilter.id]);
    session.request('source.update', [sceneFilter.id, { brightness: 0.4 }]);
    NodeObs.OBS_content_destroyDisplay('scene-preview-second');
    assert.equal(session.request('source.get', [previewScene.id, 'showing']), true);
    NodeObs.OBS_content_setShouldDrawUI('main', true);
    NodeObs.OBS_content_setDrawGuideLines('main', true);
    NodeObs.OBS_content_setDrawRotationHandle('main', true);
    NodeObs.OBS_content_setDayTheme(true);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(session.request('global.get', ['totalFrames']) > 0);
    // YUV async conversion draws with VERTEXID and does not bind a vertex
    // buffer. A preview backdrop/overlay must not leave a destroyed VB bound.
    const mediaFile = path.join(process.env.OBS_BRIDGE_CONFIG, 'preview-async.mp4');
    execFileSync(path.join(process.env.OBS_BRIDGE_RUNTIME, 'ffmpeg.exe'), [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
      '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', mediaFile,
    ], { timeout: 15000, windowsHide: true });
    const asyncSource = session.request('source.create', ['ffmpeg_source', 'preview-async', {
      local_file: mediaFile, is_local_file: true, looping: true,
    }]);
    const asyncItem = session.request('scene.add', [previewScene.id, asyncSource.id]);
    session.request('item.set', [asyncItem.id, 'selected', true]);
    session.request('global.setOutputSource', [0, previewScene.id]);
    NodeObs.OBS_content_createSourcePreviewDisplay(handle, 'preview-async', 'async-preview');
    NodeObs.OBS_content_resizeDisplay('async-preview', 160, 90);
    NodeObs.OBS_content_moveDisplay('async-preview', 360, 240);
    NodeObs.OBS_content_setShouldDrawUI('scene-preview', true);
    const initialFrames = session.request('global.get', ['totalFrames']);
    const deadline = Date.now() + 10000;
    while (session.request('global.get', ['totalFrames']) < initialFrames + 90) {
      assert.ok(Date.now() < deadline, 'Async preview rendering stalled');
      session.request('source.properties', [asyncSource.id]);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(session.request('source.get', [asyncSource.id, 'width']), 320);
    assert.equal(session.request('source.get', [asyncSource.id, 'height']), 180);
    NodeObs.OBS_content_destroyDisplay('async-preview');
    session.request('global.setOutputSource', [0, source.id]);
    session.request('item.remove', [asyncItem.id]);
    session.request('source.release', [asyncSource.id]);
    // Releasing the scene creation reference must not blank the retained display.
    session.request('scene.release', [previewScene.id]);
    assert.equal(session.request('scene.items', [previewScene.id]).length, 1);
    // Dispose any item wrapper created by the assertion before final teardown.
    session.request('scene.release', [previewScene.id]);
    NodeObs.OBS_content_destroyDisplay('scene-preview');
    const canvas = session.request('video.create', []);
    session.request('display.create', [hwnd, 'canvas', 0, false, canvas.id]);
    session.request('display.resize', ['canvas', 320, 180]);
    session.request('video.destroy', [canvas.id]);
    NodeObs.OBS_content_destroyDisplay('preview');
    assert.throws(() => NodeObs.OBS_content_destroyDisplay('preview'), { code: 'invalid_reference' });
    session.request('backend.destroy', []);
    assert.equal(callbackErrors.length, 0);
    writeFileSync(process.env.OBS_BRIDGE_LOG, JSON.stringify({ passed: true }));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally {
    session?.close();
    window?.destroy();
  }
});
