const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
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
  return { ...load('bridge-session'), ...load('native-transport'), ...load('settings-facade') };
}

function parameter(settings, name) {
  const found = settings.data.flatMap(group => group.parameters).find(value => value.name === name);
  assert.ok(found, `Missing setting ${name}`);
  return found;
}

test('Settings preserve General/Audio values across fresh backend processes and expose devices/video metadata', () => {
  const directory = path.join(__dirname, `.settings-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  for (const name of ['service.json', 'service1.json']) {
    writeFileSync(path.join(directory, name), JSON.stringify({
      type: 'rtmp_custom', settings: { server: 'rtmp://127.0.0.1/unused', key: '' },
    }));
  }
  const { BridgeSession, NativeBridgeTransport, createSettingsFacade } = loadModules();
  let session;
  let settingsFacade;
  const callbackErrors = [];
  function start() {
    session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    session.request('backend.init', ['ja-JP', directory, runtime]);
    settingsFacade = createSettingsFacade(session).NodeObs;
  }
  function get(category) { return settingsFacade.OBS_settings_getSettings(category); }
  function save(category, settings) { return settingsFacade.OBS_settings_saveSettings(category, settings.data); }
  try {
    start();
    const general = get('General');
    assert.equal(parameter(general, 'SnappingEnabled').currentValue, true);
    assert.equal(parameter(general, 'SnapDistance').currentValue, 10);
    parameter(general, 'SnapDistance').currentValue = 17;
    assert.equal(save('General', general), undefined);
    assert.equal(parameter(get('General'), 'SnapDistance').currentValue, 17);
    const audio = get('Audio');
    assert.equal(parameter(audio, 'SampleRate').currentValue, 44100);
    parameter(audio, 'SampleRate').currentValue = 48000;
    assert.equal(save('Audio', audio), undefined);
    assert.equal(parameter(get('Audio'), 'SampleRate').currentValue, 48000);
    for (const category of ['Stream', 'StreamSecond', 'Output', 'Advanced']) {
      const settings = get(category);
      assert.ok(settings.data.length > 0, category);
    }
    for (const [category, port] of [['Stream', 1935], ['StreamSecond', 1936]]) {
      const stream = get(category);
      parameter(stream, 'server').currentValue = `rtmp://127.0.0.1:${port}/unused`;
      assert.equal(save(category, stream), undefined);
      assert.equal(parameter(get(category), 'server').currentValue, `rtmp://127.0.0.1:${port}/unused`);
    }
    const canvas = session.request('video.create', []);
    const canvasSettings = {
      fpsNum: 30, fpsDen: 1, fpsType: 2, baseWidth: 320, baseHeight: 180,
      outputWidth: 320, outputHeight: 180, outputFormat: 2, colorspace: 2, range: 1, scaleType: 2,
    };
    session.request('video.set', [canvas.id, 'video', canvasSettings]);
    const upstream = process.env.OBS_BRIDGE_SUPPLIER === 'upstream';
    const secondaryCanvas = upstream ? null : session.request('video.create', []);
    if (upstream) assert.throws(() => session.request('video.create', []), { code: 'unsupported_feature' });
    if (secondaryCanvas) {
      session.request('video.set', [secondaryCanvas.id, 'video', { ...canvasSettings, baseWidth: 640, outputWidth: 640 }]);
    }
    const advanced = get('Advanced');
    parameter(advanced, 'ColorSpace').currentValue = '601';
    assert.equal(parameter(advanced, 'DisableAudioDucking').currentValue, false);
    // Avoid changing the shared user's Windows communications preference in this test.
    parameter(advanced, 'DisableAudioDucking').currentValue = false;
    assert.equal(save('Advanced', advanced), undefined);
    assert.deepEqual(session.request('video.get', [canvas.id, 'video']), { ...canvasSettings, colorspace: 1 });
    if (secondaryCanvas) {
      assert.deepEqual(session.request('video.get', [secondaryCanvas.id, 'video']), {
        ...canvasSettings, baseWidth: 640, outputWidth: 640, colorspace: 1,
      });
    }
    assert.equal(parameter(get('Advanced'), 'ColorSpace').currentValue, '601');
    assert.equal(parameter(get('Advanced'), 'DisableAudioDucking').currentValue, false);
    for (let attempt = 0; attempt < 2; attempt++) {
      session.request('backend.resetVideoContext', []);
      const main = session.request('backend.contextInfo', []).video;
      assert.equal(main.colorspace, 1);
      assert.deepEqual(session.request('video.get', [canvas.id, 'video']), main);
      if (secondaryCanvas) {
        assert.deepEqual(session.request('video.get', [secondaryCanvas.id, 'video']), {
          ...canvasSettings, baseWidth: 640, outputWidth: 640, colorspace: 1,
        });
      }
      session.request('backend.resetAudioContext', []);
      assert.deepEqual(session.request('backend.contextInfo', []).audio, { samplesPerSec: 48000, speakers: 2 });
      assert.equal(parameter(get('General'), 'SnapDistance').currentValue, 17);
      assert.equal(parameter(get('Advanced'), 'DisableAudioDucking').currentValue, false);
    }
    if (secondaryCanvas) session.request('video.destroy', [secondaryCanvas.id]);
    session.request('video.destroy', [canvas.id]);
    const video = get('Video');
    assert.equal(video.type, 0);
    assert.ok(video.data.length > 0);
    const devices = session.request('settings.videoDevices', []);
    assert.ok(Array.isArray(devices));
    for (const device of devices) {
      assert.equal(typeof device.description, 'string');
      assert.equal(typeof device.id, 'string');
    }
    assert.throws(() => session.request('settings.save', ['Audio', 'malformed']), { code: 'invalid_argument' });
    assert.equal(parameter(get('Audio'), 'SampleRate').currentValue, 48000);
    session.request('backend.destroy', []);
    session.close();
    start();
    assert.equal(parameter(get('General'), 'SnapDistance').currentValue, 17);
    assert.equal(parameter(get('Audio'), 'SampleRate').currentValue, 48000);
    assert.equal(parameter(get('Stream'), 'server').currentValue, 'rtmp://127.0.0.1:1935/unused');
    assert.equal(parameter(get('StreamSecond'), 'server').currentValue, 'rtmp://127.0.0.1:1936/unused');
    assert.equal(parameter(get('Advanced'), 'ColorSpace').currentValue, '601');
    assert.equal(parameter(get('Advanced'), 'DisableAudioDucking').currentValue, false);
    assert.equal(callbackErrors.length, 0);
    session.request('backend.destroy', []);
    assert.throws(() => get('General'), { code: 'not_initialized' });
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Niconico ingest settings preserve the selected service, dynamic URL and key across fresh backends', () => {
  const directory = path.join(__dirname, `.niconico-settings-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createSettingsFacade } = loadModules();
  const callbackErrors = [];
  let session;
  function start() {
    session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    session.request('backend.init', ['ja-JP', directory, runtime]);
    return createSettingsFacade(session).NodeObs;
  }
  const expected = {
    service: 'niconico ニコニコ生放送',
    server: 'rtmp://ingest.invalid/live/program',
    key: 'synthetic-niconico-key',
  };
  try {
    let settings = start();
    const stream = settings.OBS_settings_getSettings('Stream');
    for (const [name, value] of Object.entries(expected)) parameter(stream, name).currentValue = value;
    settings.OBS_settings_saveSettings('Stream', stream.data);
    for (const [name, value] of Object.entries(expected))
      assert.equal(parameter(settings.OBS_settings_getSettings('Stream'), name).currentValue, value);
    const optimized = {
      Output: { Mode: 'Simple', VBitrate: 5808, ABitrate: '192', StreamEncoder: 'x264', UseAdvanced: true, Preset: 'ultrafast' },
      Audio: { SampleRate: 48000 },
      Video: { Output: '1280x720', FPSType: 'Common FPS Values', FPSCommon: '30' },
    };
    function verifyOptimization() {
      for (const [category, values] of Object.entries(optimized)) {
        const actual = settings.OBS_settings_getSettings(category);
        for (const [name, value] of Object.entries(values)) assert.equal(parameter(actual, name).currentValue, value);
      }
    }
    for (const [category, values] of Object.entries(optimized)) {
      for (const [name, value] of Object.entries(values)) {
        const data = settings.OBS_settings_getSettings(category);
        parameter(data, name).currentValue = value;
        settings.OBS_settings_saveSettings(category, data.data);
      }
    }
    verifyOptimization();
    const saved = JSON.parse(readFileSync(path.join(directory, 'service.json'), 'utf8'));
    assert.equal(saved.type, 'rtmp_common');
    for (const [name, value] of Object.entries(expected)) assert.equal(saved.settings[name], value);
    session.request('backend.destroy', []);
    session.close();
    settings = start();
    for (const [name, value] of Object.entries(expected))
      assert.equal(parameter(settings.OBS_settings_getSettings('Stream'), name).currentValue, value);
    verifyOptimization();
    session.request('backend.resetVideoContext', []);
    session.request('backend.resetAudioContext', []);
    const context = session.request('backend.contextInfo', []);
    assert.equal(context.video.outputWidth, 1280);
    assert.equal(context.video.outputHeight, 720);
    assert.equal(context.video.fpsNum, 30);
    assert.equal(context.video.fpsDen, 1);
    assert.deepEqual(context.audio, { samplesPerSec: 48000, speakers: 2 });
    assert.deepEqual(callbackErrors, []);
    session.request('backend.destroy', []);
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Fresh settings create fixed Twitch services and Windows recording paths without streaming', () => {
  const directory = path.join(__dirname, `.settings-defaults-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createSettingsFacade } = loadModules();
  let session;
  function start() {
    session = new BridgeSession(randomUUID(),
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000), () => {});
    session.request('backend.init', ['ja-JP', directory, runtime]);
    return createSettingsFacade(session).NodeObs;
  }
  try {
    let settings = start();
    for (const file of ['service.json', 'service1.json']) {
      // Read before any settings.get: backend.init must already persist both defaults.
      const document = JSON.parse(readFileSync(path.join(directory, file), 'utf8'));
      assert.equal(document.type, 'rtmp_common');
      assert.equal(document.settings.streamType, 'rtmp_common');
      assert.equal(document.settings.service, 'Twitch');
      assert.equal(document.settings.server, 'auto');
      assert.equal(document.settings.show_all, false);
      assert.equal(document.settings.key, '');
    }
    for (const category of ['Stream', 'StreamSecond']) {
      const stream = settings.OBS_settings_getSettings(category);
      assert.equal(parameter(stream, 'streamType').currentValue, 'rtmp_common');
      assert.equal(parameter(stream, 'service').currentValue, 'Twitch');
      assert.equal(parameter(stream, 'key').currentValue, '');
    }
    const output = settings.OBS_settings_getSettings('Output');
    const recordingPath = parameter(output, 'FilePath').currentValue;
    assert.equal(typeof recordingPath, 'string');
    assert.ok(path.isAbsolute(recordingPath));
    assert.ok(recordingPath.length > 3);
    parameter(output, 'Mode').currentValue = 'Advanced';
    settings.OBS_settings_saveSettings('Output', output.data);
    const advanced = settings.OBS_settings_getSettings('Output');
    assert.equal(parameter(advanced, 'RecFilePath').currentValue, recordingPath);
    const customPath = path.join(directory, 'custom-recordings');
    parameter(advanced, 'RecFilePath').currentValue = customPath;
    settings.OBS_settings_saveSettings('Output', advanced.data);
    session.request('backend.destroy', []);
    session.close();
    settings = start();
    assert.equal(parameter(settings.OBS_settings_getSettings('Output'), 'RecFilePath').currentValue, customPath);
    assert.equal(parameter(settings.OBS_settings_getSettings('StreamSecond'), 'service').currentValue, 'Twitch');
    session.request('backend.destroy', []);
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Low latency audio uses the fixed 20ms request rounded to one libobs audio block', () => {
  const directory = path.join(__dirname, `.settings-buffering-${randomUUID()}`);
  mkdirSync(directory);
  try {
    writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\nSampleRate=48000\n');
    for (const enabled of [true, false]) {
      writeFileSync(path.join(directory, 'global.ini'), `[Audio]\nLowLatencyAudioBuffering=${enabled}\n`);
      const frames = ['backend.init', 'backend.resetAudioContext', 'backend.destroy'].map((operation, index) => {
        const body = Buffer.from(JSON.stringify({
          version: 1, session: 'buffering-test', sequence: index + 1, operation,
          args: index === 0 ? ['ja-JP', directory, runtime] : [],
        }));
        const header = Buffer.alloc(8);
        header.writeUInt32LE(index + 1, 0);
        header.writeUInt32LE(body.length, 4);
        return Buffer.concat([header, body]);
      });
      const result = spawnSync(process.env.OBS_BRIDGE_BACKEND, [], {
        input: Buffer.concat(frames), timeout: 30000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr.toString());
      const replies = [];
      for (let offset = 0; offset < result.stdout.length;) {
        const size = result.stdout.readUInt32LE(offset + 4);
        replies.push(JSON.parse(result.stdout.subarray(offset + 8, offset + 8 + size).toString()));
        offset += 8 + size;
      }
      assert.equal(replies.length, 3);
      assert.ok(replies.every(reply => reply.ok), JSON.stringify(replies));
      // libobs rounds 20ms at 48kHz to one 1024-frame block (21ms in its log).
      const expected = enabled ? ['21', 'fixed'] : ['960', 'dynamically increasing'];
      const resets = [...result.stderr.toString().matchAll(/max buffering:\s+(\d+) milliseconds\s+buffering type:\s+([^\r\n]+)/g)];
      assert.equal(resets.length, 2);
      for (const reset of resets) assert.deepEqual(reset.slice(1), expected);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
