'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const runtime = process.env.OBS_BRIDGE_RUNTIME;

test('RTVC transformed microphone audio records and decodes as non-silent AAC', {
  skip: !runtime || process.env.RTVC_MICROPHONE_TEST !== '1', timeout: 90000,
}, async () => {
  const common = process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files';
  assert.equal(existsSync(path.join(common, 'VVFX', 'rtvc.vvfx')), false,
    'This pinned-runtime test refuses a system VVFX override');
  const directory = path.join(__dirname, '..', 'build', `rtvc-recording-${randomUUID()}`);
  mkdirSync(directory);
  const previousPath = process.env.PATH;
  const previousLog = process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
  const signals = [];
  let connection;
  try {
    writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\n\n[SimpleOutput]\nFilePath=${directory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=Stream\nStreamEncoder=x264\nStreamAudioEncoder=aac\nVBitrate=1000\nABitrate=160\nPreset=ultrafast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
    const addon = require(process.env.OBS_BRIDGE_ADDON);
    process.env.NAIR_OBS_BRIDGE_STDERR_PATH = path.join(directory, 'backend.log');
    process.env.PATH = `${runtime};${previousPath ?? ''}`;
    try {
      connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], body => {
        if (body === null) return;
        const event = JSON.parse(body);
        if (event.event === 'output.signal') signals.push(event.value);
      });
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
    let sequence = 0;
    function request(operation, args = []) {
      const reply = JSON.parse(connection.request(JSON.stringify({
        version: 1, session: 'rtvc-recording', sequence: ++sequence, operation, args,
      }), 30000));
      assert.equal(reply.ok, true, JSON.stringify(reply.error));
      return reply.value;
    }
    async function waitFor(predicate, label) {
      const deadline = Date.now() + 15000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, label);
        await delay(20);
      }
    }
    request('backend.init', ['ja-JP', directory, runtime]);
    const video = request('video.create');
    request('video.set', [video.id, 'video', {
      fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
      outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
    }]);
    const color = request('source.create', ['color_source_v3', 'RTVC recording canvas', {
      width: 320, height: 180, color: 0xff00ff00,
    }]);
    const source = request('source.create', ['nair-rtvc-source', 'RTVC recording microphone', {
      device: 0, primary_voice: 101, pitch_shift: 100,
    }]);
    const devices = request('source.properties', [source.id]).find(property => property.name === 'device');
    assert.ok(devices.details.items.some(device => device.value === 0),
      'RTVC microphone device 0 is unavailable; connect the authorized microphone before this opt-in test');
    assert.equal(request('source.get', [source.id, 'monitoringType']), 0);
    request('global.setOutputSource', [0, color.id]);
    request('global.setOutputSource', [1, source.id]);
    request('output.setVideo', [video.id, 0]);
    request('output.subscribe');
    request('output.start', ['recording', 0]);
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'start'), 'recording start');
    await delay(5000);
    request('output.stop', ['recording', 0, false]);
    await waitFor(() => signals.some(info => info.type === 'recording' && info.signal === 'stop'), 'recording stop');
    const stopped = signals.find(info => info.type === 'recording' && info.signal === 'stop');
    assert.equal(stopped.code, 0);
    const file = request('output.lastFile', ['recording']);
    const metadata = JSON.parse(execFileSync(path.join(runtime, 'ffprobe.exe'), [
      '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
    ], { encoding: 'utf8', timeout: 15000 }));
    assert.ok(Number(metadata.format.duration) >= 4);
    assert.equal(metadata.streams.find(stream => stream.codec_type === 'audio').codec_name, 'aac');
    const pcm = execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1',
    ], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
    assert.ok(pcm.length > 48000 * 4);
    let maximum = 0;
    let squares = 0;
    for (let position = 0; position < pcm.length; position += 4) {
      const value = pcm.readFloatLE(position);
      assert.ok(Number.isFinite(value));
      maximum = Math.max(maximum, Math.abs(value));
      squares += value * value;
    }
    const rms = Math.sqrt(squares / (pcm.length / 4));
    assert.ok(maximum > 1e-6 && rms > 1e-7, `Silent RTVC recording: peak=${maximum}, rms=${rms}`);
    const settings = request('source.get', [source.id, 'settings']);
    assert.equal(settings.primary_voice, 101);
    assert.equal(settings.pitch_shift, 100);
    request('global.setOutputSource', [1, null]);
    request('global.setOutputSource', [0, null]);
    request('source.release', [source.id]);
    request('source.release', [color.id]);
    request('video.destroy', [video.id]);
    request('backend.destroy');
    const log = readFileSync(path.join(directory, 'backend.log'), 'utf8');
    assert.ok(log.includes('version: 2.0.1'));
    assert.ok(log.includes('rtvc start'));
    assert.ok(log.includes('rtvc stop'));
    console.log(JSON.stringify({ rtvc: { primary_voice: 101, pitch_shift: 100 },
      duration: metadata.format.duration, audioCodec: 'aac', samples: pcm.length / 4, peak: maximum, rms }));
  } finally {
    connection?.close();
    if (previousLog === undefined) delete process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
    else process.env.NAIR_OBS_BRIDGE_STDERR_PATH = previousLog;
    await delay(200);
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
