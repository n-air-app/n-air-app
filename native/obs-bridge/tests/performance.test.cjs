'use strict';

const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

function loadModules() {
  const root = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const filename = path.join(root, `${name}.ts`);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(root);
    const originalRequire = loaded.require.bind(loaded);
    loaded.require = name => name.startsWith('./') ? load(name.slice(2)) : originalRequire(name);
    modules.set(name, loaded);
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  }
  return { ...load('bridge-session'), ...load('native-transport'), ...load('video-facade'),
    ...load('output-facade'), ...load('performance-facade') };
}
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function waitFor(predicate, label) {
  const end = Date.now() + 15000;
  while (!predicate()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${label}`);
    await delay(20);
  }
}

function verifyShape(stats) {
  const fields = ['CPU', 'numberDroppedFrames', 'percentageDroppedFrames', 'streamingBandwidth',
    'streamingDataOutput', 'recordingBandwidth', 'recordingDataOutput', 'frameRate',
    'averageTimeToRenderFrame', 'memoryUsage', 'streamingBandwidthSecond', 'streamingDataOutputSecond'];
  assert.deepEqual(Object.keys(stats).sort(), [...fields, 'diskSpaceAvailable'].sort());
  for (const field of fields) {
    assert.equal(typeof stats[field], 'number', field);
    assert.ok(Number.isFinite(stats[field]) && stats[field] >= 0, field);
  }
  assert.match(stats.diskSpaceAvailable, /^\d+(?:\.\d+)?(?:e\+?\d+)? (?:MB|GB|TB)$/);
}

test('performance returns real libobs/process statistics and recording byte deltas across restart',
  { timeout: 60000 }, async () => {
    const directory = path.resolve(__dirname, '..', 'build', 'performance-fixtures', randomUUID());
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\nFilenameFormatting=%CCYY-%MM-%DD %hh-%mm-%ss\n\n[SimpleOutput]\nFilePath=${directory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nStreamEncoder=x264\nStreamAudioEncoder=aac\nVBitrate=1000\nABitrate=160\nPreset=veryfast\n\n[Video]\nOutputCX=640\nOutputCY=360\n`);
    const { BridgeSession, NativeBridgeTransport, createPerformanceFacade, createOutputFacade, createVideoFacade } = loadModules();
    const callbackErrors = [];
    const session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 60000),
      error => callbackErrors.push(error));
    const performance = createPerformanceFacade(session);
    const outputs = createOutputFacade(session);
    const signals = [];
    try {
      assert.throws(performance.OBS_API_getPerformanceStatistics, { code: 'not_initialized' });
      session.request('backend.init', ['ja-JP', directory, runtime]);
      assert.throws(() => session.request('performance.statistics', [1]), { code: 'invalid_argument' });
      assert.equal(session.request('backend.resetVideo', [{
        graphicsModule: 'libobs-d3d11', fpsNum: 60, fpsDen: 1,
        baseWidth: 640, baseHeight: 360, outputWidth: 640, outputHeight: 360,
      }]), 0);
      const color = session.request('source.create', ['color_source_v3', 'performance-color', {
        width: 640, height: 360, color: 0xff00ff00,
      }]);
      session.request('global.setOutputSource', [0, color.id]);
      const canvas = createVideoFacade(session).VideoFactory.create();
      canvas.video = {
        fpsNum: 60, fpsDen: 1, fpsType: 2, baseWidth: 640, baseHeight: 360,
        outputWidth: 640, outputHeight: 360, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
      };
      outputs.OBS_service_setVideoInfo(canvas, 'default');
      outputs.OBS_service_connectOutputSignals(info => signals.push(info));
      const idle = performance.OBS_API_getPerformanceStatistics();
      verifyShape(idle);
      const snapshot = performance.OBS_API_getPerformanceSnapshot(canvas);
      verifyShape(snapshot.statistics);
      for (const key of ['lagged', 'rendered', 'skipped', 'encoded']) {
        assert.ok(Number.isFinite(snapshot[key]) && snapshot[key] >= 0, key);
      }
      verifyShape(performance.OBS_API_getPerformanceSnapshot().statistics);
      assert.throws(() => session.request('performance.snapshot', ['unknown-canvas', 'extra']), { code: 'invalid_argument' });
      assert.throws(() => session.request('performance.snapshot', ['unknown-canvas']), { code: 'invalid_reference' });
      for (let sample = 0; sample < 20; ++sample) {
        verifyShape(performance.OBS_API_getPerformanceStatistics());
        verifyShape(performance.OBS_API_getPerformanceSnapshot(canvas).statistics);
      }
      assert.equal(idle.recordingBandwidth, 0);
      assert.equal(idle.recordingDataOutput, 0);
      assert.ok(idle.memoryUsage > 0);
      assert.notEqual(idle.diskSpaceAvailable, '0 MB');
      for (let iteration = 0; iteration < 2; ++iteration) {
        signals.length = 0;
        outputs.OBS_service_startRecording();
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'recording start');
        await delay(1500);
        const first = performance.OBS_API_getPerformanceStatistics();
        await delay(1000);
        const second = performance.OBS_API_getPerformanceStatistics();
        verifyShape(first);
        verifyShape(second);
        assert.ok(second.frameRate > 30 && second.frameRate <= 65);
        assert.ok(second.averageTimeToRenderFrame > 0);
        assert.ok(first.recordingDataOutput > 0);
        assert.ok(second.recordingDataOutput > first.recordingDataOutput);
        assert.ok(second.recordingBandwidth > 0);
        const byteDelta = (second.recordingDataOutput - first.recordingDataOutput) * 1024 * 1024;
        const inferredSeconds = byteDelta * 8 / 1000 / second.recordingBandwidth;
        assert.ok(inferredSeconds > 0.75 && inferredSeconds < 2, `kbps/MiB units: ${inferredSeconds}`);
        assert.equal(second.streamingBandwidth, 0);
        assert.equal(second.streamingBandwidthSecond, 0);
        assert.equal(second.streamingDataOutput, 0);
        assert.equal(second.streamingDataOutputSecond, 0);
        assert.equal(second.numberDroppedFrames, 0);
        assert.equal(second.percentageDroppedFrames, 0);
        outputs.OBS_service_stopRecording();
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'recording stop');
        // A stop signal can arrive before libobs finishes deactivating the output.
        await waitFor(() => session.request('output.isActive', []) === false, 'recording inactive');
        const stopped = performance.OBS_API_getPerformanceStatistics();
        assert.equal(stopped.recordingBandwidth, 0);
        assert.equal(stopped.recordingDataOutput, 0);
      }
      session.request('backend.destroy');
      assert.throws(performance.OBS_API_getPerformanceStatistics, { code: 'not_initialized' });
      assert.deepEqual(callbackErrors, []);
    } finally {
      session.close();
      await delay(300);
      rmSync(directory, { recursive: true, force: true });
    }
  });
