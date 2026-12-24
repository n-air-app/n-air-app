'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdirSync, writeFileSync, rmSync, statSync } = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);
const video = {
  graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
  baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
};

function fixture() {
  const directory = path.join(__dirname, `.substream-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), `[Output]\nMode=Simple\nReconnect=false\n\n[SimpleOutput]\nFilePath=${directory.replace(/\\/g, '\\\\')}\nRecFormat=mkv\nRecQuality=Stream\nStreamEncoder=x264\nStreamAudioEncoder=aac\nVBitrate=1000\nABitrate=160\nPreset=ultrafast\n\n[Audio]\nDisableAudioDucking=false\n\n[Video]\nOutputCX=320\nOutputCY=180\n`);
  writeFileSync(path.join(directory, 'service.json'), JSON.stringify({
    type: 'rtmp_custom', settings: { server: 'rtmp://127.0.0.1:9/live', key: 'synthetic-main-key' },
  }));
  const events = [];
  const connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], body => {
    if (body) events.push(JSON.parse(body));
  });
  let sequence = 0;
  const session = randomUUID();
  function request(operation, args = []) {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session, sequence: current, operation, args,
    }), 60000));
    assert.equal(reply.sequence, current);
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
    return reply.value;
  }
  request('backend.init', ['ja-JP', directory, runtime]);
  request('backend.resetVideo', [video]);
  const canvas = request('video.create');
  request('video.set', [canvas.id, 'video', {
    fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
    outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
  }]);
  request('output.setVideo', [canvas.id, 0]);
  const source = request('source.create', ['color_source_v3', 'substream-color', {
    width: 320, height: 180, color: 0xff00ff00,
  }]);
  request('global.setOutputSource', [0, source.id]);
  return { directory, request, events, canvas, close() { connection.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } };
}
function param(port, exact = false) {
  return {
    videoId: exact ? 'obs_x264' : 'h264', audioId: exact ? 'ffmpeg_aac' : 'aac',
    output: {}, service: { server: `rtmp://127.0.0.1:${port}/live`, key: 'synthetic-substream-key' },
    video: { bitrate: 700, keyint_sec: 2, preset: 'ultrafast' }, audio: { bitrate: 96 },
  };
}
async function waitFor(predicate, label) {
  const deadline = Date.now() + 15000;
  while (!predicate()) { assert.ok(Date.now() < deadline, `Timed out: ${label}`); await delay(20); }
}
async function unusedPort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function peer() {
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const net = require('node:net');
    const server = net.createServer(socket => {
      socket.on('error', () => {});
      parentPort.postMessage('connected');
      setTimeout(() => socket.destroy(), 8000);
    });
    server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
  `, { eval: true });
  return worker;
}

test('substream protocol, aliases, refused/stalled retry, independent main outputs and cleanup', { timeout: 90000 }, async () => {
  const server = peer();
  const port = await new Promise((resolve, reject) => { server.once('message', resolve); server.once('error', reject); });
  const connections = { count: 0 };
  server.on('message', value => { if (value === 'connected') connections.count++; });
  const f = fixture();
  const { request, events } = f;
  try {
    assert.deepEqual(request('substream.status'), { active: false, status: 'stopped', error: '', busy: false, streaming: false });
    const encoders = request('substream.enumEncoderTypes').encoders;
    assert.ok(encoders.video.some(item => item.id === 'obs_x264' && typeof item.name === 'string'));
    assert.ok(encoders.audio.some(item => item.id === 'ffmpeg_aac' && typeof item.name === 'string'));
    for (const operation of ['substream.enumEncoderTypes', 'substream.stop', 'substream.status'])
      assert.throws(() => request(operation, [null]), { code: 'invalid_argument' });
    for (const args of [[], [null], [{}], [param(port), param(port)], [{ ...param(port), videoId: 1 }],
      [{ ...param(port), output: [] }], [{ ...param(port), service: null }], [{ ...param(port), video: false }],
      [{ ...param(port), audio: 'bad' }]])
      assert.throws(() => request('substream.start', args), { code: 'invalid_argument' });
    assert.deepEqual(request('substream.start', [{ ...param(port), videoId: 'missing-encoder' }]), { error: 'video encoder create failed' });
    request('output.subscribe');
    request('output.start', ['recording', 0]);
    await waitFor(() => events.some(event => event.event === 'output.signal' && event.value.type === 'recording' && event.value.signal === 'start'), 'recording start');
    const refused = await unusedPort();
    for (const exact of [false, true]) {
      assert.deepEqual(request('substream.start', [param(refused, exact)]), { result: 'OK' });
      await waitFor(() => request('substream.status').error === 'connect failed', 'refused stream');
      assert.equal(request('substream.status').streaming, false);
      assert.equal(request('output.isActive'), true);
      assert.deepEqual(request('substream.stop'), { result: 'OK' });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const previous = connections.count;
      assert.deepEqual(request('substream.start', [param(port)]), { result: 'OK' });
      await waitFor(() => connections.count > previous, 'stalled handshake');
      const state = request('substream.status');
      assert.equal(state.busy, true);
      assert.equal(state.status, 'starting');
      assert.throws(() => request('backend.resetVideo', [video]), { code: 'output_active' });
      assert.throws(() => request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), { code: 'output_active' });
      assert.throws(() => request('substream.start', [{ ...param(port), audio: [] }]), { code: 'invalid_argument' });
      assert.equal(request('substream.status').busy, true);
      // Main stream failure cannot cancel the independent pending substream.
      const eventCursor = events.length;
      request('output.start', ['streaming', 0]);
      await waitFor(() => events.slice(eventCursor).some(event => event.event === 'output.signal' && event.value.type === 'streaming' && event.value.signal === 'stop'), 'main stop');
      assert.equal(request('substream.status').busy, true);
      assert.deepEqual(request('substream.stop'), { result: 'OK' });
      assert.equal(request('substream.status').active, false);
      assert.equal(request('substream.status').busy, false);
      assert.equal(request('output.isActive'), true);
    }
    assert.ok(!events.some(event => event.event === 'output.signal' && event.value.type === 'recording' && event.value.signal === 'stop'));
    await delay(700);
    request('output.stop', ['recording', 0, false]);
    await waitFor(() => !request('output.isActive'), 'recording stop');
    const file = request('output.lastFile', ['recording']);
    assert.ok(statSync(file).size > 0);
    const media = JSON.parse(execFileSync(path.join(runtime, 'ffprobe.exe'), ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }));
    assert.ok(media.streams.some(stream => stream.codec_type === 'video' && stream.width === 320 && stream.height === 180));
    assert.ok(media.streams.some(stream => stream.codec_type === 'audio'));
    assert.deepEqual(request('substream.stop'), { result: 'OK' });
    assert.equal(request('backend.resetVideo', [video]), 0);
    assert.ok(!JSON.stringify(events).includes('synthetic-substream-key'));
    const previous = connections.count;
    request('substream.start', [param(port)]);
    await waitFor(() => connections.count > previous, 'shutdown handshake');
    assert.equal(request('output.isActive'), false);
    assert.throws(() => request('backend.resetVideo', [video]), { code: 'output_active' });
    assert.throws(() => request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), { code: 'output_active' });
    assert.throws(() => request('backend.resetVideoContext'), { code: 'output_active' });
    assert.throws(() => request('backend.resetAudioContext'), { code: 'output_active' });
    assert.throws(() => request('video.destroy', [f.canvas.id]), { code: 'output_active' });
    const shutdownBegan = Date.now();
    request('backend.destroy');
    assert.ok(Date.now() - shutdownBegan < 60000, 'shutdown must fit the frontend transport deadline');
    assert.throws(() => request('backend.init', ['ja-JP', f.directory, runtime]), { code: 'restart_required' });
  } finally { try { f.close(); } finally { await server.terminate(); } }
  // Restart owns a fresh isolated process, with no surviving worker or callback.
  const restarted = fixture();
  try { assert.equal(restarted.request('substream.status').status, 'stopped'); restarted.request('backend.destroy'); } finally { restarted.close(); }
});
