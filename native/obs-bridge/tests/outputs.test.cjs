'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const Module = require('node:module');
const { Worker } = require('node:worker_threads');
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
    loaded.require = specifier => specifier.startsWith('./') ? load(specifier.slice(2)) : originalRequire(specifier);
    modules.set(name, loaded);
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  }
  return {
    ...load('bridge-session'), ...load('native-transport'), ...load('output-facade'), ...load('video-facade'),
    ...load('source-facade'), ...load('transition-facade'),
  };
}
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitFor(predicate, label) {
  const end = Date.now() + 15000;
  while (!predicate()) {
    assert.ok(Date.now() < end, `Timed out waiting for ${label}`);
    await delay(20);
  }
}

function verifyMedia(file) {
  assert.ok(statSync(file).size > 0);
  const result = JSON.parse(execFileSync(path.join(runtime, 'ffprobe.exe'), [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
  ], { encoding: 'utf8', timeout: 15000 }));
  const video = result.streams.find(stream => stream.codec_type === 'video');
  assert.equal(video.codec_name, 'h264');
  assert.equal(video.width, 320);
  assert.equal(video.height, 180);
  assert.ok(result.streams.some(stream => stream.codec_type === 'audio'));
  assert.ok(Number(result.format.duration) > 0.5);
  execFileSync(path.join(runtime, 'ffmpeg.exe'), [
    '-v', 'error', '-xerror', '-i', file, '-map', '0', '-f', 'null', '-',
  ], { timeout: 15000, stdio: 'pipe' });
  return result;
}

test('Failed stream connection reports stop, permits retry and preserves concurrent recording', { timeout: 60000 }, async () => {
  const directory = path.join(__dirname, `.stream-failure-${randomUUID()}`);
  mkdirSync(directory);
  // The facade is synchronous, so the peer must close stalled handshakes on another thread.
  const peer = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const net = require('node:net');
    let hold = false;
    parentPort.on('message', () => { hold = true; parentPort.postMessage('holding'); });
    const server = net.createServer(socket => {
      socket.on('error', () => {});
      parentPort.postMessage('connected');
      if (hold) setTimeout(() => socket.destroy(), 250);
      else socket.destroy();
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true });
  const peerState = { connections: 0 };
  peer.on('message', message => { if (message === 'connected') peerState.connections++; });
  let session;
  try {
    const port = await new Promise((resolve, reject) => {
      peer.once('error', reject);
      peer.once('message', resolve);
    });
    writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\nReconnect=false\n\n[SimpleOutput]\nFilePath=${directory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=Stream\nStreamEncoder=x264\nStreamAudioEncoder=aac\nVBitrate=1000\nABitrate=160\nPreset=ultrafast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
    writeFileSync(path.join(directory, 'service.json'), JSON.stringify({
      type: 'rtmp_common', settings: {
        service: 'niconico ニコニコ生放送',
        server: `rtmp://127.0.0.1:${port}/live/program`,
        key: 'synthetic-niconico-key',
      },
    }));
    const { BridgeSession, NativeBridgeTransport, createOutputFacade, createVideoFacade } = loadModules();
    const callbackErrors = [];
    session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 60000),
      error => callbackErrors.push(error));
    session.request('backend.init', ['ja-JP', directory, runtime]);
    const canvas = createVideoFacade(session).VideoFactory.create();
    canvas.video = {
      fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
      outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
    };
    const color = session.request('source.create', ['color_source_v3', 'stream-color', {
      width: 320, height: 180, color: 0xff00ff00,
    }]);
    session.request('global.setOutputSource', [0, color.id]);
    const outputs = createOutputFacade(session);
    const signals = [];
    outputs.OBS_service_setVideoInfo(canvas, 'horizontal');
    outputs.OBS_service_connectOutputSignals(info => signals.push(info));
    outputs.OBS_service_startRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'recording start');
    for (let attempt = 0; attempt < 2; attempt++) {
      const previous = signals.length;
      outputs.OBS_service_startStreaming('horizontal');
      await waitFor(() => signals.slice(previous).some(info => info.type === 'streaming' && info.signal === 'stop'), 'failed streaming stop');
      const stopped = signals.slice(previous).find(info => info.type === 'streaming' && info.signal === 'stop');
      assert.notEqual(stopped.code, 0);
      assert.equal(stopped.service, 'default');
      assert.ok(!signals.slice(previous).some(info => info.type === 'streaming' && info.signal === 'start'));
      assert.ok(!JSON.stringify(signals).includes('synthetic-niconico-key'));
      assert.ok(!JSON.stringify(signals).includes('rtmp://'));
      assert.ok(!signals.some(info => info.type === 'recording' && info.signal === 'stop'));
      outputs.OBS_service_stopStreaming(false, 'horizontal');
    }
    await new Promise(resolve => {
      peer.once('message', resolve);
      peer.postMessage('hold');
    });
    for (const force of [false, true]) {
      const previous = signals.length;
      const previousConnections = peerState.connections;
      outputs.OBS_service_startStreaming('horizontal');
      await waitFor(() => peerState.connections > previousConnections, 'pending RTMP handshake');
      assert.ok(!signals.slice(previous).some(info => info.type === 'streaming' && ['start', 'stop'].includes(info.signal)));
      outputs.OBS_service_stopStreaming(force, 'horizontal');
      await waitFor(() => signals.slice(previous).some(info => info.type === 'streaming' && info.signal === 'stop'), 'cancelled streaming stop');
      assert.ok(!signals.some(info => info.type === 'recording' && info.signal === 'stop'));
    }
    await delay(1000);
    outputs.OBS_service_stopRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'recording stop');
    verifyMedia(outputs.OBS_service_getLastRecording());
    await waitFor(() => !session.request('output.isActive', []), 'all outputs inactive');
    assert.ok(!JSON.stringify(signals).includes('synthetic-niconico-key'));
    assert.ok(!JSON.stringify(signals).includes('rtmp://'));
    assert.deepEqual(callbackErrors, []);
    session.request('backend.destroy', []);
  } finally {
    session?.close();
    await peer.terminate();
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

for (const { recordFirst, lifecycle, container = 'mkv', concurrent = false, advanced = false } of [
  { recordFirst: true, lifecycle: 'repeated saves' },
  { recordFirst: false, lifecycle: 'repeated saves' },
  { recordFirst: true, lifecycle: 'stop while saving and restart' },
  { recordFirst: false, lifecycle: 'destroy while saving and close session' },
  { recordFirst: false, lifecycle: 'failed save then destroy' },
  { recordFirst: true, concurrent: true, container: 'mp4', lifecycle: 'repeated saves' },
  { recordFirst: false, advanced: true, lifecycle: 'repeated saves' },
]) {
  test(`${recordFirst ? 'Recording then replay' : 'Replay only'}: ${lifecycle} (${container}${concurrent ? ', concurrent' : ''}${advanced ? ', multitrack' : ''})`, { timeout: 90000 }, async () => {
    const fixtureRoot = path.resolve(__dirname, '..', 'build', 'output-fixtures');
    mkdirSync(fixtureRoot, { recursive: true });
    const directory = mkdtempSync(path.join(fixtureRoot, 'output-'));
    const mediaDirectory = path.join(directory, 'media');
    mkdirSync(mediaDirectory);
    writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\nFilenameFormatting=%CCYY-%MM-%DD %hh-%mm-%ss\nOverwriteIfExists=false\n\n[SimpleOutput]\nFilePath=${mediaDirectory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nStreamEncoder=x264\nStreamAudioEncoder=aac\nVBitrate=1000\nABitrate=160\nPreset=veryfast\nProfile=main\nUseAdvanced=false\nRecRBTime=10\nRecRBSize=64\nRecRBPrefix=Replay\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
    let config = readFileSync(path.join(directory, 'basic.ini'), 'utf8').replace('RecFormat=mkv', `RecFormat=${container}`);
    if (advanced) {
      config = config.replace('Mode=Simple', 'Mode=Advanced');
      config += `\n[AdvOut]\nRecType=Standard\nRecFilePath=${mediaDirectory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecEncoder=obs_x264\nRecAEncoder=ffmpeg_aac\nRecTracks=3\nTrack1Bitrate=160\nTrack2Bitrate=192\nRecRBTime=3\nRecRBSize=64\n`;
    }
    writeFileSync(path.join(directory, 'basic.ini'), config);
    const { BridgeSession, NativeBridgeTransport, createOutputFacade, createVideoFacade } = loadModules();
    const callbackErrors = [];
    const session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 60000),
      error => callbackErrors.push(error));
    const signals = [];
    try {
      session.request('backend.init', ['ja-JP', directory, runtime]);
      assert.equal(session.request('backend.resetVideo', [{
        graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
        baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
      }]), 0);
      const color = session.request('source.create', ['color_source_v3', 'record-color', {
        width: 320, height: 180, color: 0xff00ff00,
      }]);
      session.request('global.setOutputSource', [0, color.id]);
      const { VideoFactory } = createVideoFacade(session);
      const canvas = VideoFactory.create();
      canvas.video = {
        fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
        outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
      };
      const outputs = createOutputFacade(session);
      outputs.OBS_service_setVideoInfo(canvas, 'default');
      assert.equal(outputs.OBS_service_connectOutputSignals(info => signals.push(info)), true);
      if (recordFirst) {
        outputs.OBS_service_startRecording();
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'recording start');
        assert.throws(() => session.request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), { code: 'output_active' });
        assert.throws(() => outputs.OBS_service_resetAudioContext(), { code: 'output_active' });
        assert.throws(() => outputs.OBS_service_resetVideoContext(), { code: 'output_active' });
        await delay(1500);
        outputs.OBS_service_stopRecording();
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'recording stop');
        verifyMedia(outputs.OBS_service_getLastRecording());
      }
      if (concurrent) {
        outputs.OBS_service_startRecording();
        await waitFor(() => signals.filter(info => info.type === 'recording' && info.signal === 'start').length === 2, 'concurrent recording start');
      }
      outputs.OBS_service_startReplayBuffer();
      await waitFor(() => signals.some(info => info.type === 'replay-buffer' && info.signal === 'start'), 'replay start');
      const replayFiles = new Set();
      if (lifecycle === 'failed save then destroy') {
        await delay(2000);
        // A file in place of the directory prevents the local mux helper opening
        // its destination without changing SDK/plugin configuration.
        rmSync(mediaDirectory, { recursive: true });
        writeFileSync(mediaDirectory, 'destination blocked');
        outputs.OBS_service_processReplayBufferHotkey();
        await waitFor(() => signals.some(info => info.type === 'replay-buffer'
          && (info.signal === 'writing_error' || (info.signal === 'stop' && info.code !== 0))), 'save failure');
        assert.ok(signals.some(info => info.type === 'replay-buffer' && info.signal === 'writing'));
        assert.ok(!signals.some(info => info.type === 'replay-buffer' && info.signal === 'wrote'));
        if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream')
          assert.equal(outputs.OBS_service_getLastReplay(), '', 'A failed save must not expose a nonexistent file');
        rmSync(mediaDirectory);
        mkdirSync(mediaDirectory);
        outputs.OBS_service_processReplayBufferHotkey();
        await waitFor(() => signals.some(info => info.type === 'replay-buffer' && info.signal === 'wrote'), 'save retry after failure');
        verifyMedia(outputs.OBS_service_getLastReplay());
        const started = Date.now();
        session.request('backend.destroy', []);
        assert.ok(Date.now() - started < 45000, 'Failed save cleanup must finish within the shutdown budget');
        assert.deepEqual(callbackErrors, []);
        return;
      }
      if (lifecycle !== 'repeated saves') {
        await delay(10000);
        let interrupted = false;
        let interruptError;
        const unsubscribe = session.subscribe('output.signal', info => {
          if (interrupted || info.type !== 'replay-buffer' || info.signal !== 'writing') return;
          interrupted = true;
          try {
            assert.ok(!signals.some(signal => signal.type === 'replay-buffer' && signal.signal === 'wrote'),
              'Lifecycle action must happen before save completion');
            if (lifecycle.startsWith('stop')) outputs.OBS_service_stopReplayBuffer(false);
            else session.request('backend.destroy', []);
          } catch (error) { interruptError = error; }
        });
        outputs.OBS_service_processReplayBufferHotkey();
        await waitFor(() => interrupted, 'save interruption');
        unsubscribe();
        if (interruptError) throw interruptError;
        if (lifecycle.startsWith('destroy')) {
          session.close();
          const files = readdirSync(mediaDirectory).filter(file => file.endsWith('.mkv'));
          assert.equal(files.length, 1, 'Teardown must finish the pending replay');
          for (const file of files) verifyMedia(path.join(mediaDirectory, file));
          assert.deepEqual(callbackErrors, []);
          assert.throws(() => session.request('output.isActive', []), { code: 'session_closed' });
          return;
        }
        await waitFor(() => signals.some(info => info.type === 'replay-buffer' && info.signal === 'stop'), 'stop during save');
        await waitFor(() => signals.some(info => info.type === 'replay-buffer' && info.signal === 'wrote'), 'save completed after stop');
        await waitFor(() => session.request('output.isActive', []) === false, 'all outputs idle');
        const replayFile = outputs.OBS_service_getLastReplay();
        verifyMedia(replayFile);
        replayFiles.add(replayFile);
        outputs.OBS_service_startRecording();
        await waitFor(() => signals.filter(info => info.type === 'recording' && info.signal === 'start').length === 2, 'recording restart');
        await delay(1500);
        outputs.OBS_service_stopRecording();
        await waitFor(() => signals.filter(info => info.type === 'recording' && info.signal === 'stop').length === 2, 'restarted recording stop');
        verifyMedia(outputs.OBS_service_getLastRecording());
        outputs.OBS_service_startReplayBuffer();
        await waitFor(() => signals.filter(info => info.type === 'replay-buffer' && info.signal === 'start').length === 2, 'replay restart');
      }
      for (const milliseconds of lifecycle === 'repeated saves' ? [2000, 10000] : [2000]) {
        await delay(milliseconds);
        const previous = signals.filter(info => info.type === 'replay-buffer' && info.signal === 'wrote').length;
        outputs.OBS_service_processReplayBufferHotkey();
        await waitFor(() => signals.filter(info => info.type === 'replay-buffer' && info.signal === 'wrote').length > previous, 'replay save');
        const replayFile = outputs.OBS_service_getLastReplay();
        assert.ok(!replayFiles.has(replayFile), 'Repeated saves must not overwrite earlier files');
        replayFiles.add(replayFile);
        const wrote = signals.filter(info => info.type === 'replay-buffer' && info.signal === 'wrote').at(-1);
        console.log('Replay diagnostics', JSON.stringify({ size: statSync(replayFile).size, diagnostics: wrote.diagnostics }));
        const media = verifyMedia(replayFile);
        assert.equal(path.extname(replayFile), `.${container}`);
        if (advanced) {
          assert.equal(media.streams.filter(stream => stream.codec_type === 'audio').length, 2);
          assert.ok(Number(media.format.duration) < 6, 'Replay must purge old GOPs at the configured time limit');
        }
        const videoStart = Number(media.streams.find(stream => stream.codec_type === 'video').start_time);
        for (const audio of media.streams.filter(stream => stream.codec_type === 'audio'))
          assert.ok(Math.abs(Number(audio.start_time) - videoStart) < 0.1, 'Audio and video must retain a common timeline');
      }
      const previousStops = signals.filter(info => info.type === 'replay-buffer' && info.signal === 'stop').length;
      outputs.OBS_service_stopReplayBuffer(false);
      await waitFor(() => signals.filter(info => info.type === 'replay-buffer' && info.signal === 'stop').length > previousStops, 'replay stop');
      if (concurrent) {
        assert.equal(session.request('output.isActive', []), true, 'Recording must survive replay stop');
        outputs.OBS_service_stopRecording();
        await waitFor(() => signals.filter(info => info.type === 'recording' && info.signal === 'stop').length === 2, 'concurrent recording stop');
        verifyMedia(outputs.OBS_service_getLastRecording());
      }
      await waitFor(() => session.request('output.isActive', []) === false, 'final outputs idle');
      assert.ok(signals.every(info => info.code === 0), JSON.stringify(signals));
      assert.deepEqual(callbackErrors, []);
      outputs.OBS_service_removeCallback();
      session.request('backend.destroy', []);
    } finally {
      session.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}

test('Repeated recording retains audio across three fresh backends and three starts per backend', { timeout: 120000 }, async () => {
  const fixtureRoot = path.resolve(__dirname, '..', 'build', 'output-fixtures');
  mkdirSync(fixtureRoot, { recursive: true });
  const directory = mkdtempSync(path.join(fixtureRoot, 'repeat-'));
  const tone = path.join(directory, 'tone.wav');
  const { BridgeSession, NativeBridgeTransport, createOutputFacade, createVideoFacade } = loadModules();
  try {
    execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
      '-ac', '2', tone,
    ], { timeout: 15000, stdio: 'pipe' });
    for (let run = 0; run < 3; run++) {
      const profile = path.join(directory, `backend-${run}`);
      mkdirSync(profile);
      writeFileSync(path.join(profile, 'basic.ini'), `[Output]\nMode=Simple\nOverwriteIfExists=false\n\n[SimpleOutput]\nFilePath=${profile.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nPreset=ultrafast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
      const callbackErrors = [];
      const session = new BridgeSession(randomUUID(),
        new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
        error => callbackErrors.push(error));
      try {
        session.request('backend.init', ['ja-JP', profile, runtime]);
        const canvas = createVideoFacade(session).VideoFactory.create();
        canvas.video = {
          fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
          outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
        };
        const color = session.request('source.create', ['color_source_v3', 'repeat-color', {
          width: 320, height: 180, color: 0xff00ff00,
        }]);
        const audio = session.request('source.create', ['ffmpeg_source', 'repeat-tone', {
          is_local_file: true, local_file: tone, looping: true, restart_on_activate: false,
          close_when_inactive: false,
        }]);
        session.request('global.setOutputSource', [0, color.id]);
        session.request('global.setOutputSource', [1, audio.id]);
        const outputs = createOutputFacade(session);
        const signals = [];
        outputs.OBS_service_setVideoInfo(canvas, 'default');
        outputs.OBS_service_connectOutputSignals(info => signals.push(info));
        const files = new Set();
        for (let attempt = 0; attempt < 3; attempt++) {
          const previous = signals.length;
          outputs.OBS_service_startRecording();
          await waitFor(() => signals.slice(previous).some(info => info.type === 'recording' && info.signal === 'start'), 'repeated recording start');
          assert.equal(session.request('output.isActive', []), true);
          await delay(1500);
          outputs.OBS_service_stopRecording();
          await waitFor(() => signals.slice(previous).some(info => info.type === 'recording' && info.signal === 'stop'), 'repeated recording stop');
          await waitFor(() => !session.request('output.isActive', []), 'repeated recording idle');
          const file = outputs.OBS_service_getLastRecording();
          assert.ok(!files.has(file), 'Restarted recording must not overwrite a previous file');
          files.add(file);
          verifyMedia(file);
          const pcm = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
            '-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1',
          ], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
          assert.ok(pcm.length > 48000 * 4);
          let squares = 0;
          for (let offset = 0; offset < pcm.length; offset += 4) {
            const sample = pcm.readFloatLE(offset);
            assert.ok(Number.isFinite(sample));
            squares += sample * sample;
          }
          assert.ok(Math.sqrt(squares / (pcm.length / 4)) > 0.01, 'Restarted recording must retain synthetic audio');
          assert.equal(signals.slice(previous).filter(info => info.type === 'recording' && info.signal === 'start').length, 1);
          assert.equal(signals.slice(previous).filter(info => info.type === 'recording' && info.signal === 'stop').length, 1);
        }
        assert.ok(signals.every(info => info.code === 0), JSON.stringify(signals));
        outputs.OBS_service_removeCallback();
        session.request('backend.destroy', []);
        assert.deepEqual(callbackErrors, []);
      } finally {
        session.close();
      }
      assert.throws(() => session.request('output.isActive', []), { code: 'session_closed' });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Fade renders intermediate pixels and cut switches without blended frames', { timeout: 30000 }, async () => {
  const fixtureRoot = path.resolve(__dirname, '..', 'build', 'output-fixtures');
  mkdirSync(fixtureRoot, { recursive: true });
  const directory = mkdtempSync(path.join(fixtureRoot, 'transition-'));
  const mediaDirectory = path.join(directory, 'media');
  mkdirSync(mediaDirectory);
  writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\n\n[SimpleOutput]\nFilePath=${mediaDirectory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nPreset=veryfast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
  const {
    BridgeSession, NativeBridgeTransport, createOutputFacade, createVideoFacade,
    createSourceFacade, createTransitionFacade, resolveTransitionSource,
  } = loadModules();
  const callbackErrors = [];
  const session = new BridgeSession(randomUUID(),
    new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 60000),
    error => callbackErrors.push(error));
  try {
    session.request('backend.init', ['ja-JP', directory, runtime]);
    assert.equal(session.request('backend.resetVideo', [{
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    }]), 0);
    const { InputFactory } = createSourceFacade(session);
    const red = InputFactory.create('color_source_v3', 'transition-red', {
      width: 320, height: 180, color: 0xff0000ff,
    });
    const green = InputFactory.create('color_source_v3', 'transition-green', {
      width: 320, height: 180, color: 0xff00ff00,
    });
    const { TransitionFactory } = createTransitionFacade(session);
    const fade = TransitionFactory.createPrivate('fade_transition', 'pixel-fade');
    const cut = TransitionFactory.createPrivate('cut_transition', 'pixel-cut');
    fade.set(red);
    session.request('global.setOutputSource', [0, resolveTransitionSource(session, fade)]);
    const { VideoFactory } = createVideoFacade(session);
    const canvas = VideoFactory.create();
    canvas.video = {
      fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
      outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
    };
    const outputs = createOutputFacade(session);
    outputs.OBS_service_setVideoInfo(canvas, 'default');
    const signals = [];
    outputs.OBS_service_connectOutputSignals(info => signals.push(info));
    outputs.OBS_service_startRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'pixel recording start');
    await delay(1000);
    assert.equal(fade.start(2000, green), true);
    await delay(3000);
    cut.set(green);
    // Keep both transitions showing through output 0; only synthetic colors are captured.
    session.request('global.setOutputSource', [0, resolveTransitionSource(session, cut)]);
    assert.equal(cut.start(2000, red), true);
    await delay(1000);
    outputs.OBS_service_stopRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'pixel recording stop');
    const file = outputs.OBS_service_getLastRecording();
    verifyMedia(file);
    const pixels = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-v', 'error', '-xerror', '-i', file, '-vf', 'crop=16:16:152:82,scale=1:1',
      '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ], { timeout: 15000, maxBuffer: 1024 * 1024 });
    const frames = [];
    for (let offset = 0; offset < pixels.length; offset += 3) frames.push([...pixels.subarray(offset, offset + 3)]);
    const isRed = ([r, g, b]) => r > 220 && g < 25 && b < 25;
    const isGreen = ([r, g, b]) => g > 220 && r < 25 && b < 25;
    assert.ok(frames.length >= 120, `Insufficient rendered frames: ${frames.length}`);
    assert.ok(frames.slice(0, 15).every(isRed), 'Initial frames must show red');
    assert.ok(frames.slice(-15).every(isRed), 'Cut must finish on red');
    const firstGreen = frames.findIndex(isGreen);
    assert.ok(firstGreen > 15, 'Fade must finish on green after the initial hold');
    const blended = frames.slice(15, firstGreen).filter(([r, g, b]) => r > 35 && g > 35 && b < 25);
    assert.ok(blended.length >= 15, `Fade must render intermediate red/green pixels: ${blended.length}`);
    const afterFade = frames.slice(firstGreen);
    const firstCutRed = afterFade.findIndex(isRed);
    assert.ok(firstCutRed >= 15, 'Green must be held before the cut');
    assert.ok(afterFade.slice(0, firstCutRed).every(isGreen), 'Cut must not render blended frames');
    assert.ok(afterFade.slice(firstCutRed).every(isRed), 'Cut must remain on its target');
    assert.ok(signals.every(info => info.code === 0), JSON.stringify(signals));
    assert.deepEqual(callbackErrors, []);
    outputs.OBS_service_removeCallback();
    session.request('backend.destroy', []);
  } finally {
    session.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
