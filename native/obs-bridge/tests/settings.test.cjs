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
    const secondaryCanvas = session.request('video.create', []);
    session.request('video.set', [secondaryCanvas.id, 'video', { ...canvasSettings, baseWidth: 640, outputWidth: 640 }]);
    const advanced = get('Advanced');
    parameter(advanced, 'ColorSpace').currentValue = '601';
    assert.equal(save('Advanced', advanced), undefined);
    assert.deepEqual(session.request('video.get', [canvas.id, 'video']), { ...canvasSettings, colorspace: 1 });
    assert.deepEqual(session.request('video.get', [secondaryCanvas.id, 'video']), {
      ...canvasSettings, baseWidth: 640, outputWidth: 640, colorspace: 1,
    });
    assert.equal(parameter(get('Advanced'), 'ColorSpace').currentValue, '601');
    session.request('video.destroy', [secondaryCanvas.id]);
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
    assert.equal(callbackErrors.length, 0);
    session.request('backend.destroy', []);
    assert.throws(() => get('General'), { code: 'not_initialized' });
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
