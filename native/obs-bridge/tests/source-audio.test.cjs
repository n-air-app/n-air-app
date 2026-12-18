const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

function writeTone(filename) {
  const rate = 48000;
  const wav = Buffer.alloc(44 + rate * 2 * 4);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let offset = 44, frame = 0; offset < wav.length; offset += 4, frame++) {
    const angle = 2 * Math.PI * 1000 * frame / rate;
    wav.writeInt16LE(Math.round(8192 * Math.sin(angle)), offset);
    wav.writeInt16LE(Math.round(8192 * Math.cos(angle)), offset + 2);
  }
  writeFileSync(filename, wav);
}

async function until(poll, message) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const value = poll();
    if (value) return value;
    await delay(20);
  }
  assert.fail(message);
}

function inspect(pcm) {
  let sum = 0;
  let crossings = 0;
  let previous = 0;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const sample = pcm.readInt16LE(offset);
    sum += sample * sample;
    if (previous <= 0 && sample > 0) crossings++;
    previous = sample;
  }
  const frames = pcm.length / 2;
  return { rms: Math.sqrt(sum / frames), hz: (crossings * 16000) / frames };
}

test('source audio capture pulls bounded, post-filter mono PCM without exposing muted audio', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nair-source-audio-'));
  const connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
  let sequence = 0;
  function request(operation, args = []) {
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'source-audio-test', sequence: ++sequence, operation, args,
    }), 10000));
    assert.equal(reply.sequence, sequence);
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
    return reply.value;
  }
  const start = id => request('sourceAudio.start', [{ id }]);
  const read = captureId => request('sourceAudio.read', [{ captureId }]);
  const stop = captureId => request('sourceAudio.stop', [{ captureId }]);
  function pull(captureId) {
    const text = read(captureId);
    const pcm = Buffer.from(text, 'base64');
    assert.equal(text, pcm.toString('base64'));
    assert.equal(pcm.length % 2, 0);
    assert.ok(pcm.length <= 16000, 'More than half a second of PCM was queued');
    return pcm;
  }
  async function tone(captureId, matches = () => true) {
    return until(() => {
      const pcm = pull(captureId);
      if (pcm.length < 320) return;
      const level = inspect(pcm);
      if (level.rms > 50 && Math.abs(level.hz - 1000) < 150 && matches(level)) return level;
    }, 'Expected 1 kHz tone was not received');
  }

  try {
    const ini = path.join(directory, 'basic.ini');
    writeFileSync(ini, '[Audio]\nDisableAudioDucking=false\nSampleRate=48000\nChannelSetup=Stereo\n');
    const filename = path.join(directory, 'tone.wav');
    writeTone(filename);
    request('backend.init', ['en-US', directory, runtime]);
    const media = request('source.create', ['ffmpeg_source', 'PCM tone', {
      is_local_file: true, local_file: filename, looping: true,
      restart_on_activate: false, close_when_inactive: false,
    }]);
    const color = request('source.create', ['color_source_v3', 'No audio', {}]);
    assert.throws(() => start(media.id), { code: 'invalid_argument' });
    assert.throws(() => start(Number(color.id)), { code: 'invalid_argument' });
    assert.throws(() => start(Number.MAX_SAFE_INTEGER), { code: 'invalid_reference' });

    const first = start(Number(media.id));
    assert.ok(Number.isSafeInteger(first) && first > 0);
    const baseline = await tone(first);
    const gain = request('filter.create', ['gain_filter', 'Quarter gain', { db: -12 }]);
    request('source.addFilter', [media.id, gain.id]);
    const capture = start(Number(media.id));
    assert.notEqual(capture, first);
    assert.equal(read(first), '');
    assert.equal(stop(first), null); // A delayed stop must not affect the replacement.
    const filtered = level => level.rms / baseline.rms > 0.19 && level.rms / baseline.rms < 0.32;
    await tone(capture, filtered);

    await delay(700); // Exercise overflow with no reader.
    assert.ok(pull(capture).length > 0);
    await delay(100); // Leave unread audio queued before applying mute.
    request('source.set', [media.id, 'muted', true]);
    assert.equal(read(capture), '');
    await delay(100);
    assert.equal(read(capture), '');
    request('source.set', [media.id, 'muted', false]);
    await tone(capture, filtered);
    request('source.set', [media.id, 'enabled', false]);
    assert.equal(read(capture), '');
    request('source.set', [media.id, 'enabled', true]);
    await tone(capture, filtered);

    await delay(100);
    assert.equal(request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), true);
    assert.equal(read(capture), '');
    const afterReset = start(Number(media.id));
    assert.notEqual(afterReset, capture);
    await tone(afterReset, filtered);
    request('source.remove', [media.id]);
    assert.equal(read(afterReset), '');
    assert.throws(() => start(Number(media.id)), { code: 'invalid_reference' });
    assert.equal(stop(afterReset), null);

    const idle = () => request('source.createPrivate', ['ffmpeg_source', 'Idle PCM input', {}]);
    const released = idle();
    const beforeRelease = start(Number(released.id));
    request('source.release', [released.id]);
    assert.equal(read(beforeRelease), '');
    const beforeShutdown = start(Number(idle().id));
    request('backend.destroy');
    assert.equal(stop(beforeShutdown), null);
    assert.equal(stop(beforeShutdown), null);
  } finally {
    connection.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
