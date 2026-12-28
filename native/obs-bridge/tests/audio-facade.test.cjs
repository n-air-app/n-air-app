const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const ts = require('typescript');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

function loadFacades() {
  const sourceDirectory = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const filename = path.join(sourceDirectory, `${name}.ts`);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(sourceDirectory);
    const originalRequire = loaded.require.bind(loaded);
    loaded.require = specifier => specifier.startsWith('./') ? load(specifier.slice(2)) : originalRequire(specifier);
    modules.set(name, loaded);
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  }
  return { ...load('bridge-session'), ...load('native-transport'), ...load('source-facade'),
    ...load('audio-facade'), ...load('loudness-facade') };
}

async function until(predicate, message) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(message);
    await delay(20);
  }
}

function writeTone(filename) {
  const sampleRate = 48000, channels = 2, frames = sampleRate * 2;
  const wav = Buffer.alloc(44 + frames * channels * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.round(8192 * Math.sin(2 * Math.PI * 1000 * frame / sampleRate));
    for (let channel = 0; channel < channels; channel++) wav.writeInt16LE(sample, 44 + (frame * channels + channel) * 2);
  }
  writeFileSync(filename, wav);
}

function hasTone(info) {
  return info && info.peak.length === 2 && [info.magnitude, info.peak, info.inputPeak]
    .every(levels => levels.every(level => Number.isFinite(level) && level < -1 && level > -40));
}

function isSilent(info) {
  return info && [info.magnitude, info.peak, info.inputPeak].every(levels => levels.every(level => level === -65535));
}

function isStereoSilence(info) {
  return info && info.peak.length === 2 && isSilent(info);
}

function assertBatch(batch) {
  assert.ok(Array.isArray(batch));
  for (const info of batch) {
    assert.deepEqual(Object.keys(info).sort(), ['inputPeak', 'magnitude', 'peak', 'sourceName']);
    assert.equal(typeof info.sourceName, 'string');
    assert.equal(info.peak.length, info.magnitude.length);
    assert.equal(info.peak.length, info.inputPeak.length);
    assert.ok(info.peak.length <= 8);
    for (const values of [info.magnitude, info.peak, info.inputPeak]) {
      assert.ok(values.every(Number.isFinite));
    }
  }
}

test('audio facade controls real fader volume and device-free meter lifecycle with asynchronous batches', async () => {
  const directory = path.join(__dirname, `.audio-facade-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createSourceFacade, createAudioFacade } = loadFacades();
  const callbackErrors = [];
  let session;
  let fresh;
  const failures = [];
  try {
    session = new BridgeSession('audio-facade-integration',
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    session.request('backend.init', ['ja-JP', directory, runtime]);
    assert.equal(session.request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), true);
    const { InputFactory } = createSourceFacade(session);
    const source = InputFactory.create('wasapi_input_capture', 'meter-no-device', { device_id: 'nair-test-no-device' });
    assert.ok(source);
    const { Fader, FaderFactory, Volmeter, VolmeterFactory, NodeObs } = createAudioFacade(session);
    assert.equal(Fader, FaderFactory);
    assert.equal(Volmeter, VolmeterFactory);
    assert.throws(() => FaderFactory.create(99), { code: 'invalid_argument' });
    assert.throws(() => VolmeterFactory.create(99), { code: 'invalid_argument' });
    const fader = FaderFactory.create(1);
    assert.equal(fader.attach(source), undefined);
    fader.mul = 0.5;
    assert.ok(Math.abs(source.volume - 0.5) < 1e-6);
    source.volume = 0.25;
    assert.ok(Math.abs(fader.mul - 0.25) < 1e-6);
    assert.ok(Math.abs(fader.db - 20 * Math.log10(0.25)) < 1e-5);
    fader.db = -6;
    assert.ok(Math.abs(source.volume - Math.pow(10, -6 / 20)) < 1e-6);
    fader.deflection = 0.5;
    assert.ok(Math.abs(fader.deflection - 0.5) < 1e-6);
    fader.db = -Infinity;
    assert.equal(fader.db, -Infinity);
    assert.equal(source.volume, 0);
    fader.detach();
    source.volume = 0.75;
    assert.equal(fader.mul, 0);
    fader.attach(source);
    assert.ok(Math.abs(fader.mul - 0.75) < 1e-6);
    fader.destroy();
    assert.throws(() => fader.mul, { code: 'invalid_reference' });
    assert.throws(() => fader.destroy(), { code: 'invalid_reference' });

    const meter = VolmeterFactory.create(1);
    assert.equal(meter.updateInterval, undefined);
    meter.updateInterval = 1000;
    assert.equal(meter.updateInterval, 1000);
    assert.equal(meter.attach(source), undefined);
    const batches = [];
    assert.equal(NodeObs.RegisterVolmeterCallback(batch => {
      assertBatch(batch);
      batches.push(batch);
    }), true);
    await until(() => batches.some(batch => batch.some(info => info.sourceName === 'meter-no-device')),
      'No batch arrived for the device-free source');
    const silent = batches.flat().find(info => info.sourceName === 'meter-no-device');
    assert.ok(silent.peak.every(value => value === -65535));
    source.name = 'meter-renamed';
    await until(() => batches.some(batch => batch.some(info => info.sourceName === 'meter-renamed')),
      'Meter did not reflect source rename');
    meter.detach();
    batches.length = 0;
    await until(() => batches.some(batch => batch.length === 0), 'Detached meter did not produce an empty batch');
    meter.attach(source);
    batches.length = 0;
    await until(() => batches.some(batch => batch.some(info => info.sourceName === 'meter-renamed')),
      'Meter did not resume after reattach');

    const wav = path.join(directory, 'tone.wav');
    writeTone(wav);
    const mediaSettings = { is_local_file: true, local_file: wav, looping: true,
      restart_on_activate: false, close_when_inactive: false, clear_on_media_end: false };
    const media = InputFactory.create('ffmpeg_source', 'pcm-tone', mediaSettings);
    assert.ok(media);
    meter.attach(media);
    batches.length = 0;
    await until(() => batches.flat().some(info => info.sourceName === 'pcm-tone' && hasTone(info)),
      'PCM WAV did not produce a real stereo magnitude/peak/inputPeak callback');

    // Reattach immediately while loud data is fresh: none may be attributed to WASAPI.
    meter.attach(source);
    batches.length = 0;
    await until(() => batches.flat().some(info => info.sourceName === 'meter-renamed'), 'Reattach batch missing');
    assert.ok(batches.flat().filter(info => info.sourceName === 'meter-renamed').every(isSilent));
    source.muted = true;
    batches.length = 0;
    await until(() => batches.flat().some(info => info.sourceName === 'meter-renamed'),
      'Muted device-free WASAPI source was incorrectly omitted');
    source.muted = false;
    meter.attach(media);
    batches.length = 0;
    await until(() => batches.flat().some(info => hasTone(info)), 'Tone did not resume');

    media.muted = true;
    await delay(120);
    batches.length = 0;
    await until(() => batches.some(batch => batch.length === 0), 'Fresh muted non-WASAPI meter was not omitted');
    await until(() => batches.flat().some(info =>     info.sourceName === 'pcm-tone' && isStereoSilence(info)),
      'Muted stale meter did not publish the fixed-OSN periodic silence fallback');
    await delay(450);
    assert.ok(batches.flat().every(isSilent));
    assert.ok(batches.filter(batch => batch.length === 0).length > 1);
    media.muted = false;
    batches.length = 0;
    await until(() => batches.flat().some(hasTone), 'Unmuted PCM did not resume real callbacks');

    // A finite file reaches EOF without device input; its last snapshot must expire.
    const ending = InputFactory.create('ffmpeg_source', 'pcm-ending', { ...mediaSettings, looping: false });
    assert.ok(ending);
    meter.attach(ending);
    batches.length = 0;
    await until(() => batches.flat().some(info => info.sourceName === 'pcm-ending' && hasTone(info)),
      'Finite PCM source did not publish real levels');
    batches.length = 0;
    await until(() => batches.flat().some(info =>     info.sourceName === 'pcm-ending' && isStereoSilence(info)),
      'PCM EOF did not become stale silence');
    meter.attach(media);
    ending.release();
    batches.length = 0;
    await until(() => batches.flat().some(hasTone), 'Looping PCM did not resume');

    const replacement = [];
    NodeObs.RegisterVolmeterCallback(batch => replacement.push(batch));
    const replacedCount = batches.length;
    await until(() => replacement.some(batch => batch.length > 0), 'Replacement callback did not run');
    assert.equal(batches.length, replacedCount);
    NodeObs.RemoveVolmeterCallback();
    const canceledCount = replacement.length;
    await delay(160);
    assert.equal(replacement.length, canceledCount);
    replacement.length = 0;
    NodeObs.RegisterVolmeterCallback(batch => replacement.push(batch));
    await until(() => replacement.some(batch => batch.length > 0), 'Registration did not resume');
    meter.destroy();
    replacement.length = 0;
    await until(() => replacement.some(batch => batch.length === 0), 'Destroyed meter continued to appear');
    await delay(160);
    assert.ok(replacement.every(batch => batch.length === 0), 'Queued destroyed meter leaked into public callback');
    assert.throws(() => meter.detach(), { code: 'invalid_reference' });
    assert.throws(() => meter.destroy(), { code: 'invalid_reference' });
    source.release();

    const live = VolmeterFactory.create(1);
    live.attach(media);
    const finalBatches = [];
    NodeObs.RegisterVolmeterCallback(batch => finalBatches.push(batch));
    await until(() => finalBatches.flat().some(hasTone), 'Live PCM callback did not publish before disconnect');
    session.close();
    const closedCount = finalBatches.length;
    await delay(160);
    assert.equal(finalBatches.length, closedCount);
    assert.throws(() => live.detach(), { code: 'session_closed' });

    fresh = new BridgeSession('audio-facade-fresh',
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    fresh.request('backend.init', ['ja-JP', directory, runtime]);
    assert.equal(fresh.request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), true);
    const freshFacade = createAudioFacade(fresh);
    const freshBatches = [];
    freshFacade.NodeObs.RegisterVolmeterCallback(batch => freshBatches.push(batch));
    await until(() => freshBatches.length > 0, 'Fresh backend callback did not run');
    assert.deepEqual(freshBatches[0], []);
    const freshMeter = freshFacade.VolmeterFactory.create(1);
    assert.throws(() => freshMeter.attach(source), { code: 'invalid_handle' });
    freshMeter.destroy();
    freshFacade.NodeObs.RemoveVolmeterCallback();
    fresh.close();
    assert.deepEqual(callbackErrors, []);
  } catch (error) {
    failures.push(error);
  } finally {
    fresh?.close();
    session?.close();
    // Transport close returns before the child exits and releases its media file.
    for (let attempt = 0; ; attempt++) {
      try {
        rmSync(directory, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt >= 50) {
          failures.push(error);
          break;
        }
        await delay(100);
      }
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Audio test and media cleanup failed');
});

test('loudness facade reads the real OBS mix and releases it without a dedicated plugin', async () => {
  const directory = path.join(__dirname, `.loudness-facade-${randomUUID()}`);
  mkdirSync(directory);
  const { BridgeSession, NativeBridgeTransport, createLoudnessFacade } = loadFacades();
  const session = new BridgeSession('loudness-integration',
    new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000));
  const failures = [];
  try {
    session.request('backend.init', ['ja-JP', directory, runtime]);
    const reset = () => session.request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]);
    assert.equal(reset(), true);
    const { OBS_loudness_supported, OBS_loudness_call: call } = createLoudnessFacade(session);
    assert.equal(OBS_loudness_supported(), true);
    assert.throws(() => call('get', 0), { code: 'invalid_reference' });
    assert.throws(() => call('create', 6), { code: 'invalid_argument' });

    const wav = path.join(directory, 'tone.wav');
    writeTone(wav);
    const media = session.request('source.create', ['ffmpeg_source', 'loudness-tone', {
      is_local_file: true, local_file: wav, looping: true, restart_on_activate: false,
    }]);
    session.request('source.set', [media.id, 'audioMixers', 1]);
    session.request('global.setOutputSource', [0, media.id]);
    const { meterId } = call('create', 0);
    assert.equal(call('get', meterId).shortTerm, null);
    const near = (value, expected) => Number.isFinite(value) && Math.abs(value - expected) < 0.3;
    await until(() => near(call('get', meterId).shortTerm, -12), 'Stereo tone was not approximately -12 LUFS');

    const { meterId: silent } = call('create', 1);
    assert.throws(() => call('get', meterId), { code: 'invalid_reference' });
    call('destroy', meterId);
    assert.equal(call('get', silent).momentary, null);
    assert.equal(reset(), true);
    assert.equal(call('get', silent).shortTerm, null);
    call('destroy', silent);
    assert.throws(() => call('get', silent), { code: 'invalid_reference' });
    assert.equal(reset(), true);
    session.request('global.setOutputSource', [0, null]);
    session.request('source.release', [media.id]);
    call('create', 0); // Shutdown also has to detach the audio callback and join its worker.
  } catch (error) {
    failures.push(error);
  } finally {
    session.close();
    // The transport returns before the backend releases the file.
    for (let attempt = 0; ; attempt++) {
      try {
        rmSync(directory, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt >= 50) {
          failures.push(error);
          break;
        }
        await delay(100);
      }
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Loudness test and media cleanup failed');
});
