'use strict';

// Opt-in only. The untracked configuration is never produced by ordinary CI.
// No streaming, screenshots in test output, or retained recordings.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..', '..', '..');
const configFile = path.join(root, '.local', 'obs-capture-acceptance.json');
const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : null;
const definitions = {
  monitor: ['monitor_capture', 'monitor_id', { monitor_id: 'DUMMY', capture_cursor: false }],
  window: ['window_capture', 'window', { window: '__unselected__', capture_audio: false, cursor: false }],
  camera: ['dshow_input', 'video_device_id', { active: false }],
  microphone: ['wasapi_input_capture', 'device_id', { device_id: '__unselected__' }],
  desktopAudio: ['wasapi_output_capture', 'device_id', { device_id: '__unselected__' }],
};

async function waitFor(predicate, label) {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, label);
    await delay(50);
  }
}

test('Hardware capture: explicitly authorized local acceptance', {
  skip: config?.consent !== 'local-record-delete', timeout: 180000,
}, async () => {
  assert.ok(['enumerate', 'record'].includes(config.mode));
  const runtime = process.env.OBS_BRIDGE_RUNTIME;
  assert.ok(runtime && process.env.OBS_BRIDGE_ADDON && process.env.OBS_BRIDGE_BACKEND);
  const previousPath = process.env.PATH;
  const previousLog = process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
  const fixtureRoot = path.join(root, '.local', 'capture-fixtures');
  mkdirSync(fixtureRoot, { recursive: true });
  const directory = mkdtempSync(path.join(fixtureRoot, 'hardware-'));
  let connection;
  let initialized = false;
  let pattern;
  let player;
  try {
    process.env.PATH = `${runtime};${previousPath ?? ''}`;
    process.env.NAIR_OBS_BRIDGE_STDERR_PATH = path.join(directory, 'backend.log');
    writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\n\n[SimpleOutput]\nFilePath=${directory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=HQ\nRecEncoder=x264\nRecAEncoder=aac\nPreset=veryfast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=640\nOutputCY=360\n`);
    const signals = [];
    connection = require(process.env.OBS_BRIDGE_ADDON).create(process.env.OBS_BRIDGE_BACKEND, [], body => {
      if (body === null) return;
      const event = JSON.parse(body);
      if (event.event === 'output.signal') signals.push(event.value);
    });
    let sequence = 0;
    const request = (operation, args = []) => {
      const reply = JSON.parse(connection.request(JSON.stringify({
        version: 1, session: 'hardware-capture', sequence: ++sequence, operation, args,
      }), 30000));
      assert.equal(reply.ok, true, `${operation}: ${JSON.stringify(reply.error)}`);
      return reply.value;
    };
    request('backend.init', ['ja-JP', directory, runtime]);
    initialized = true;
    const types = request('source.types');
    if (config.mode === 'enumerate') {
      for (const [kind, [type, propertyName, settings]] of Object.entries(definitions)) {
        if (config.kinds && !config.kinds.includes(kind)) continue;
        assert.ok(types.includes(type), `${type} unavailable`);
        const source = request('source.create', [type, `enumerate-${kind}`, settings]);
        const properties = request('source.properties', [source.id]);
        const property = properties.find(property => property.name === propertyName);
        assert.ok(property, `Missing capture property ${propertyName}`);
        const candidates = property.details.items;
        console.log(JSON.stringify({ kind, candidates: candidates.filter(item => item.enabled) }));
        if (kind === 'monitor') {
          const method = properties.find(property => property.name === 'method');
          assert.ok(method, 'Modern monitor capture method unavailable');
          console.log(JSON.stringify({ kind, methods: method.details.items }));
        }
        request('source.release', [source.id]);
      }
    } else {
      assert.ok(Array.isArray(config.targets) && config.targets.length > 0);
      const video = request('video.create');
      request('video.set', [video.id, 'video', {
        fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 640, baseHeight: 360,
        outputWidth: 640, outputHeight: 360, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
      }]);
      request('output.setVideo', [video.id, 0]);
      request('output.subscribe');
      for (const target of config.targets) {
        const definition = definitions[target.kind];
        assert.ok(definition, 'Unknown capture kind');
        const [type, propertyName, inactive] = definition;
        assert.ok(types.includes(type));
        assert.ok(typeof target.value === 'string' && target.value && target.value !== 'default');
        const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const helper = path.join(__dirname, 'capture-pattern.ps1');
        const title = `N Air capture acceptance ${randomUUID()}`;
        if (target.kind === 'window' || target.kind === 'monitor') {
          pattern = spawn(powershell, ['-NoProfile', '-STA', '-File', helper, '-Title', title], { stdio: 'ignore' });
          await delay(2000);
        }
        const probe = request('source.create', [type, `probe-${target.kind}`, inactive]);
        const property = request('source.properties', [probe.id])
          .find(property => property.name === propertyName);
        assert.ok(property, `Missing capture property ${propertyName}`);
        const candidates = property.details.items;
        if (target.kind === 'monitor') {
          const methods = request('source.properties', [probe.id]).find(property => property.name === 'method');
          assert.ok(methods?.details.items.some(item => item.enabled && item.value === (target.method ?? 0)),
            'Requested capture method unavailable');
        }
        const selected = target.kind === 'window' ? candidates.find(item => item.enabled && item.name.includes(title))?.value : target.value;
        assert.ok(candidates.some(item => item.enabled && item.value === selected), 'Selected capture target unavailable');
        request('source.release', [probe.id]);
        const logStart = readFileSync(path.join(directory, 'backend.log'), 'utf8').length;
        const audio = ['microphone', 'desktopAudio'].includes(target.kind);
        const source = request('source.create', [type, `acceptance-${randomUUID()}`, {
          ...inactive, [propertyName]: selected, active: true,
          method: target.method ?? 0, priority: 0, client_area: true,
          capture_audio: false, use_device_timing: target.kind === 'desktopAudio',
        }]);
        request('source.set', [source.id, 'monitoringType', 0]);
        request('source.set', [source.id, 'audioMixers', audio ? 1 : 0]);
        const scene = request('scene.create', [`acceptance-scene-${randomUUID()}`]);
        let background;
        if (audio) {
          background = request('source.create', ['color_source_v3', 'audio-background', {
            width: 640, height: 360, color: 0xff00ff00,
          }]);
          request('scene.add', [scene.id, background.id]);
          request('global.setOutputSource', [1, source.id]);
        } else {
          const item = request('scene.add', [scene.id, source.id]);
          request('item.set', [item.id, 'alignment', 5]);
          request('item.set', [item.id, 'boundsType', 2]);
          request('item.set', [item.id, 'bounds', { x: 640, y: 360 }]);
        }
        request('global.setOutputSource', [0, scene.id]);
        if (!audio) await waitFor(() => request('source.get', [source.id, 'width']) > 0
          && request('source.get', [source.id, 'height']) > 0, 'Capture dimensions unavailable');
        signals.length = 0;
        console.log(`Recording ${target.kind}: 6 seconds; ${audio ? 'provide authorized audio now' : 'move the test pattern or camera subject now'}`);
        request('output.start', ['recording', 0]);
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'Recording start');
        if (target.kind === 'desktopAudio') {
          const wave = path.join(directory, 'test-tone.wav');
          execFileSync(path.join(runtime, 'ffmpeg.exe'), [
            '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=4',
            '-af', 'volume=0.25', '-ac', '2', wave,
          ], { timeout: 15000, windowsHide: true });
          player = spawn(powershell, ['-NoProfile', '-File', helper, '-Wave', wave], { stdio: 'ignore' });
        }
        await delay(6000);
        request('output.stop', ['recording', 0, false]);
        await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'Recording stop');
        await waitFor(() => !request('output.isActive'), 'Recording idle');
        assert.ok(signals.every(info => info.code === 0));
        const file = request('output.lastFile', ['recording']);
        const run = args => execFileSync(path.join(runtime, 'ffmpeg.exe'), args,
          { timeout: 20000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
        const metadata = JSON.parse(execFileSync(path.join(runtime, 'ffprobe.exe'), [
          '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
        ], { encoding: 'utf8', timeout: 15000, windowsHide: true }));
        assert.ok(Number(metadata.format.duration) >= 5);
        const stream = metadata.streams.find(entry => entry.codec_type === 'video');
        assert.equal(stream.codec_name, 'h264');
        assert.equal(stream.width, 640);
        assert.equal(stream.height, 360);
        run(['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']);
        let evidence;
        if (audio) {
          const pcm = run(['-v', 'error', '-xerror', '-i', file, '-map', '0:a:0',
            '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']);
          let sum = 0;
          let peak = 0;
          for (let offset = 0; offset < pcm.length; offset += 4) {
            const sample = pcm.readFloatLE(offset);
            assert.ok(Number.isFinite(sample));
            sum += sample * sample;
            peak = Math.max(peak, Math.abs(sample));
          }
          const rms = Math.sqrt(sum / (pcm.length / 4));
          assert.ok(rms > 0.0001 && peak > 0.001, 'Captured audio is silent');
          evidence = { rms, peak };
        } else {
          const pixels = run(['-v', 'error', '-xerror', '-i', file, '-map', '0:v:0',
            '-vf', 'fps=5,scale=64:36', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
          const frameSize = 64 * 36 * 3;
          assert.ok(pixels.length >= frameSize * 15);
          let nonBlack = 0;
          let difference = 0;
          for (let offset = frameSize; offset < pixels.length; offset++) {
            if (pixels[offset] > 30) nonBlack++;
            difference += Math.abs(pixels[offset] - pixels[offset - frameSize]);
          }
          const activity = difference / (pixels.length - frameSize);
          assert.ok(nonBlack > (pixels.length - frameSize) * 0.01, 'Capture is black');
          assert.ok(activity > 0.05, 'No changing capture content detected');
          evidence = { nonBlackFraction: nonBlack / (pixels.length - frameSize), temporalChange: activity };
        }
        const captureMethods = target.kind === 'monitor'
          ? [...readFileSync(path.join(directory, 'backend.log'), 'utf8').slice(logStart).matchAll(/method: (DXGI|WGC)/g)].map(match => match[1])
          : [];
        console.log(JSON.stringify({ kind: target.kind, method: target.method ?? 0, captureMethods,
          seconds: Number(metadata.format.duration), ...evidence }));
        request('global.setOutputSource', [1, null]);
        request('global.setOutputSource', [0, null]);
        request('scene.release', [scene.id]);
        request('source.release', [source.id]);
        if (background) request('source.release', [background.id]);
        rmSync(file);
        pattern?.kill();
        pattern = undefined;
        player?.kill();
        player = undefined;
      }
      request('video.destroy', [video.id]);
    }
    request('backend.destroy');
    initialized = false;
  } finally {
    pattern?.kill();
    player?.kill();
    // Closing the owned connection also terminates its backend on exceptional paths.
    connection?.close();
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousLog === undefined) delete process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
    else process.env.NAIR_OBS_BRIDGE_STDERR_PATH = previousLog;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    assert.equal(existsSync(directory), false, 'Capture fixture cleanup failed');
    console.log(`Private capture data deleted; graceful destroy=${!initialized}`);
  }
});
