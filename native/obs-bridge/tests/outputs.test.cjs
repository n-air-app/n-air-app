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

// Sample each quadrant away from edges to tolerate H.264/YUV conversion.
const quadrantSamples = [
  [72, 37, [255, 0, 0]], [232, 37, [0, 255, 0]],
  [72, 127, [0, 0, 255]], [232, 127, [255, 255, 0]],
];

function verifyQuadrantPixels(file, states = [quadrantSamples.map(sample => sample[2])]) {
  const samples = quadrantSamples.map(([x, y]) => execFileSync(path.join(runtime, 'ffmpeg.exe'), [
    '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0',
    '-vf', `crop=16:16:${x}:${y},scale=1:1`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
  ], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true }));
  assert.ok(samples[0].length > 0, 'Expected decoded video frames');
  assert.equal(samples[0].length % 3, 0);
  for (const bytes of samples) assert.equal(bytes.length, samples[0].length);
  let consecutive = 0;
  let longest = 0;
  let state = 0;
  for (let offset = 0; offset < samples[0].length; offset += 3) {
    const expectedColors = states[state];
    const matches = samples.every((bytes, index) => expectedColors[index].every(
      (expected, channel) => Math.abs(bytes[offset + channel] - expected) <= 30,
    ));
    consecutive = matches ? consecutive + 1 : 0;
    longest = Math.max(longest, consecutive);
    if (consecutive >= 15 && state < states.length - 1) {
      state++;
      consecutive = 0;
      longest = 0;
    }
  }
  assert.ok(state === states.length - 1 && longest >= 15,
    `Expected ordered colors for 15 consecutive frames; state=${state}/${states.length}, longest=${longest}; last samples: ${JSON.stringify(samples.map(bytes => [...bytes.subarray(-3)]))}`);
}

function verifyTextPixels(file) {
  const pixels = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
    '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-vf', 'fps=5',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
  ], { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const frameSize = 320 * 180 * 3;
  assert.equal(pixels.length % frameSize, 0);
  let state = 0;
  let consecutive = 0;
  for (let frame = 0; frame < pixels.length; frame += frameSize) {
    let glyphPixels = 0;
    for (let y = 25; y < 155; y++) {
      for (let x = 20; x < 300; x++) {
        const offset = frame + (y * 320 + x) * 3;
        const [r, g, b] = pixels.subarray(offset, offset + 3);
        if (b < 40 && (state === 0 ? r > 200 && g < 40 : g > 200 && r < 40)) glyphPixels++;
      }
    }
    const cornersBlue = [[8, 8], [311, 8], [8, 171], [311, 171]].every(([x, y]) => {
      const offset = frame + (y * 320 + x) * 3;
      const [r, g, b] = pixels.subarray(offset, offset + 3);
      return r < 30 && g < 30 && b > 220;
    });
    consecutive = glyphPixels >= 500 && cornersBlue ? consecutive + 1 : 0;
    if (consecutive >= 3) {
      if (state === 1) return;
      state = 1;
      consecutive = 0;
    }
  }
  assert.fail(`Expected red then green glyphs on blue background; reached state ${state}`);
}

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

for (const kind of ['browser', 'image', 'media', 'browser-dynamic', 'text', 'filter']) {
  test(`DLL pixels: ${kind} renders offline quadrant colors`, { timeout: 60000 }, async () => {
    const fixtureRoot = path.resolve(__dirname, '..', 'build', 'output-fixtures');
    mkdirSync(fixtureRoot, { recursive: true });
    const directory = mkdtempSync(path.join(fixtureRoot, `${kind}-pixels-`));
    const mediaDirectory = path.join(directory, 'recordings');
    mkdirSync(mediaDirectory);
    let session;
    try {
      writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\n\n[SimpleOutput]\nFilePath=${mediaDirectory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nPreset=veryfast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
      let sourceType;
      let settings;
      if (kind.startsWith('browser')) {
        const html = path.join(directory, 'colors.html');
        if (kind === 'browser-dynamic') {
          const wav = path.join(directory, 'tone.wav');
          execFileSync(path.join(runtime, 'ffmpeg.exe'), [
            '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
            '-ac', '2', wav,
          ], { timeout: 15000, stdio: 'pipe', windowsHide: true });
          writeFileSync(html, `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; media-src data:">
<style>html,body{margin:0;width:100%;height:100%;background:red}</style>
<audio autoplay loop src="data:audio/wav;base64,${readFileSync(wav).toString('base64')}"></audio>
<script>const colors=['red','lime','blue'];let index=0;
setInterval(()=>{document.body.style.background=colors[++index%3]},1500);</script>`);
        } else writeFileSync(html, `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}
body{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr}</style>
<div style="background:#ff0000"></div><div style="background:#00ff00"></div>
<div style="background:#0000ff"></div><div style="background:#ffff00"></div>`);
        sourceType = 'browser_source';
        settings = { is_local_file: true, local_file: html, width: 320, height: 180,
          fps_custom: true, fps: 30, shutdown: false, restart_when_active: false,
          reroute_audio: true, webpage_control_level: 0, css: '' };
      } else if (kind === 'text') {
        sourceType = 'text_gdiplus_v3';
        settings = { font: { face: 'Arial', size: 64, flags: 0 }, text: 'HHHH', read_from_file: false,
          color: 0x000000ff, opacity: 100, bk_color: 0x00ff0000, bk_opacity: 100,
          gradient: false, vertical: false, outline: false, chatlog: false,
          extents: true, extents_wrap: false, extents_cx: 320, extents_cy: 180,
          align: 'center', valign: 'center', transform: 0, antialiasing: true };
      } else {
        // Hand-written PPM fixture: no device capture or external resources.
        const rgb = Buffer.alloc(320 * 180 * 3);
        for (let y = 0; y < 180; y++) {
          for (let x = 0; x < 320; x++) {
            const color = quadrantSamples[(y >= 90 ? 2 : 0) + (x >= 160 ? 1 : 0)][2];
            for (let channel = 0; channel < 3; channel++) rgb[(y * 320 + x) * 3 + channel] = color[channel];
          }
        }
        const ppm = path.join(directory, 'colors.ppm');
        const png = path.join(directory, 'colors.png');
        writeFileSync(ppm, Buffer.concat([Buffer.from('P6\n320 180\n255\n'), rgb]));
        execFileSync(path.join(runtime, 'ffmpeg.exe'), [
          '-v', 'error', '-i', ppm, '-frames:v', '1', png,
        ], { timeout: 15000, stdio: 'pipe', windowsHide: true });
        sourceType = 'image_source';
        settings = { file: png, unload: false };
        if (kind === 'media') {
          const video = path.join(directory, 'colors.mp4');
          execFileSync(path.join(runtime, 'ffmpeg.exe'), [
            '-v', 'error', '-loop', '1', '-framerate', '30', '-i', png,
            '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000',
            '-t', '2', '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709',
            '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
            '-c:a', 'aac', '-ac', '2', video,
          ], { timeout: 15000, stdio: 'pipe', windowsHide: true });
          sourceType = 'ffmpeg_source';
          settings = { is_local_file: true, local_file: video, looping: true,
            restart_on_activate: true, close_when_inactive: false, caching: true };
        }
      }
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
      assert.ok(session.request('source.types', []).includes(sourceType), `${sourceType} plugin must be loaded`);
      const source = session.request('source.create', [sourceType, `${kind}-pixels`, settings]);
      if (kind === 'media') {
        session.request('source.save', [source.id]);
        const saved = session.request('source.get', [source.id, 'settings']);
        assert.equal(saved.caching, true);
        assert.notEqual(saved.full_decode, true);
      }
      if (kind === 'browser-dynamic') {
        session.request('source.set', [source.id, 'monitoringType', 0]);
        session.request('source.set', [source.id, 'audioMixers', 1]);
      }
      session.request('global.setOutputSource', [0, source.id]);
      const outputs = createOutputFacade(session);
      const signals = [];
      outputs.OBS_service_setVideoInfo(canvas, 'default');
      if (kind === 'media') {
        session.request('source.mediaControl', [source.id, 'restart']);
        await waitFor(() => session.request('source.mediaGet', [source.id, 'duration']) > 0
          && session.request('source.mediaGet', [source.id, 'state']) === 1, 'media fixture playing');
        assert.equal(session.request('source.mediaGet', [source.id, 'state']), 1);
      }
      outputs.OBS_service_connectOutputSignals(info => signals.push(info));
      const neutralFilter = { gamma: 0, contrast: 0, brightness: 0, saturation: 0,
        hue_shift: 0, opacity: 1, color_multiply: 0x00ffffff, color_add: 0 };
      let filter;
      if (kind === 'filter') {
        filter = session.request('filter.create', ['color_filter_v2', 'pixel-filter', neutralFilter]);
        session.request('source.addFilter', [source.id, filter.id]);
      }
      outputs.OBS_service_startRecording();
      await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'DLL pixel recording start');
      if (kind === 'filter') {
        await delay(1000);
        session.request('source.update', [filter.id, { ...neutralFilter, color_multiply: 0x000000ff }]);
        await delay(1000);
        session.request('source.set', [filter.id, 'enabled', false]);
        await delay(1000);
        session.request('source.set', [filter.id, 'enabled', true]);
        await delay(1000);
        session.request('source.removeFilter', [source.id, filter.id]);
        await delay(1000);
      } else if (kind === 'text') {
        await delay(1500);
        session.request('source.update', [source.id, { ...settings, color: 0x0000ff00 }]);
        await delay(1500);
      } else await delay(kind === 'browser' ? 8000 : kind === 'browser-dynamic' ? 10000 : 2500);
      outputs.OBS_service_stopRecording();
      await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'DLL pixel recording stop');
      await waitFor(() => !session.request('output.isActive', []), 'DLL pixel recording idle');
      const file = outputs.OBS_service_getLastRecording();
      verifyMedia(file);
      if (kind === 'text') verifyTextPixels(file);
      else if (kind === 'browser-dynamic') {
        verifyQuadrantPixels(file, [[255, 0, 0], [0, 255, 0], [0, 0, 255]].map(color => [color, color, color, color]));
      } else if (kind === 'filter') {
        const normal = quadrantSamples.map(sample => sample[2]);
        const redOnly = [[255, 0, 0], [0, 0, 0], [0, 0, 0], [255, 0, 0]];
        verifyQuadrantPixels(file, [normal, redOnly, normal, redOnly, normal]);
      } else verifyQuadrantPixels(file);
      if (kind === 'media' || kind === 'browser-dynamic') {
        const pcm = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
          '-v', 'error', '-xerror', '-i', file, '-map', '0:a:0',
          '-f', 'f32le', '-acodec', 'pcm_f32le', '-',
        ], { timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
        assert.ok(pcm.length > 48000 * 4);
        let squares = 0;
        for (let offset = 0; offset < pcm.length; offset += 4) {
          const sample = pcm.readFloatLE(offset);
          assert.ok(Number.isFinite(sample));
          squares += sample * sample;
        }
        assert.ok(Math.sqrt(squares / (pcm.length / 4)) > 0.01, `${kind} source must output synthetic audio`);
      }
      assert.ok(signals.every(info => info.code === 0), JSON.stringify(signals));
      assert.deepEqual(callbackErrors, []);
      outputs.OBS_service_removeCallback();
      session.request('backend.destroy', []);
    } finally {
      if (session) session.close();
      rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

test('Motion renders a shared scene source moving between saved transforms', { timeout: 30000 }, async () => {
  const directory = mkdtempSync(path.join(require('node:os').tmpdir(), 'nair-motion-pixels-'));
  const mediaDirectory = path.join(directory, 'media');
  mkdirSync(mediaDirectory);
  writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\n\n[SimpleOutput]\nFilePath=${mediaDirectory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nPreset=veryfast\n\n[Video]\nBaseCX=320\nBaseCY=180\nOutputCX=320\nOutputCY=180\n`);
  const { BridgeSession, NativeBridgeTransport, createOutputFacade, createVideoFacade } = loadModules();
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
    const source = session.request('source.create', ['color_source_v3', 'Motion square', {
      width: 40, height: 40, color: 0xff0000ff,
    }]);
    const scenes = [0, 240].map((x, index) => {
      const scene = session.request('scene.create', [`Motion scene ${index}`]);
      const item = session.request('scene.add', [scene.id, source.id]);
      session.request('item.set', [item.id, 'alignment', 5]);
      session.request('item.set', [item.id, 'position', { x, y: 60 }]);
      return scene;
    });
    const transition = session.request('transition.create', ['motion_transition', 'saved Motion animation', {
      bezier_x: 0.25, bezier_y: -0.25,
    }]);
    session.request('transition.set', [transition.id, scenes[0].id]);
    session.request('global.setOutputSource', [0, transition.id]);
    const canvas = createVideoFacade(session).VideoFactory.create();
    canvas.video = {
      fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
      outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
    };
    const outputs = createOutputFacade(session);
    outputs.OBS_service_setVideoInfo(canvas, 'default');
    const signals = [];
    outputs.OBS_service_connectOutputSignals(info => signals.push(info));
    outputs.OBS_service_startRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'Motion recording start');
    await delay(1000);
    assert.equal(session.request('transition.start', [transition.id, 2000, scenes[1].id]), true);
    await delay(3000);
    outputs.OBS_service_stopRecording();
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'Motion recording stop');
    const pixels = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-v', 'error', '-xerror', '-i', outputs.OBS_service_getLastRecording(),
      '-vf', 'crop=320:2:0:78', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-',
    ], { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true });
    const frameSize = 320 * 2 * 3;
    assert.equal(pixels.length % frameSize, 0);
    const positions = [];
    for (let offset = 0; offset < pixels.length; offset += frameSize) {
      const red = [];
      for (let x = 0; x < 320; x++) {
        const [r, g, b] = pixels.subarray(offset + x * 3, offset + x * 3 + 3);
        if (r > 200 && g < 40 && b < 40) red.push(x);
      }
      assert.ok(red.length >= 30 && red.length <= 45, `Motion must preserve square width: ${red.length}`);
      positions.push(red.reduce((sum, x) => sum + x, 0) / red.length - 19.5);
    }
    assert.ok(positions.length >= 120, `Insufficient Motion frames: ${positions.length}`);
    assert.ok(positions.slice(0, 15).every(x => Math.abs(x) < 3), 'Motion must start at the saved source position');
    assert.ok(positions.slice(-15).every(x => Math.abs(x - 240) < 3), 'Motion must finish at the saved target position');
    const moving = positions.filter(x => x > 5 && x < 235);
    assert.ok(moving.length >= 40, `Motion must render intermediate positions, not a cut: ${moving.length}`);
    assert.ok(new Set(moving.map(Math.round)).size >= 30, 'Motion must continuously move the source');
    const first = positions.findIndex(x => x > 3);
    const last = positions.findIndex(x => x > 237);
    const midpoint = positions[Math.round((first + last) / 2)];
    assert.ok(midpoint > 75 && midpoint < 110, `Saved Bezier x=0.25 must affect rendering (linear midpoint is 120): ${midpoint}`);
    assert.deepEqual(callbackErrors, []);
    assert.ok(signals.every(info => info.code === 0), JSON.stringify(signals));
    outputs.OBS_service_removeCallback();
    session.request('backend.destroy', []);
  } finally {
    session.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    createSourceFacade, resolveInputSource, createTransitionFacade, resolveTransitionSource,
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
    const redScene = session.request('scene.create', ['studio-red']);
    session.request('scene.add', [redScene.id, resolveInputSource(session, red)]);
    const outgoing = session.request('scene.duplicate', [redScene.id, 'studio-outgoing', 1]);
    session.request('transition.set', [resolveTransitionSource(session, fade), outgoing.id]);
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
    session.request('scene.release', [outgoing.id]);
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
