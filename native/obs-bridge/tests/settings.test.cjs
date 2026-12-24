const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const { getPriority, constants: { priority } } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const { windowsProcesses } = require('./windows-processes.cjs');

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

test('Legacy NVENC forms preserve semantics until an explicit modern update across fresh backends', t => {
  const directory = path.join(__dirname, `.settings-nvenc-${randomUUID()}`);
  mkdirSync(directory);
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
  function stop() {
    session.request('backend.destroy', []);
    session.close();
  }
  function verify(settings, name, value) {
    const form = settings.OBS_settings_getSettings('Output');
    const preset = parameter(form, name);
    assert.equal(preset.currentValue, value);
    const choices = preset.values.flatMap(item => Object.values(item));
    assert.ok(choices.includes(value), `Saved ${value} must not display the first choice`);
    if (name === 'NVENCPreset') {
      assert.deepEqual(choices, ['mq', 'hq', 'hp', 'default', 'll', 'llhq', 'llhp']);
      const modern = parameter(form, 'NVENCPreset2');
      assert.equal(modern.currentValue, '');
      const modernChoices = modern.values.flatMap(item => Object.values(item));
      assert.equal(modernChoices[0], '');
      assert.ok(modernChoices.includes('p3'));
    } else {
      assert.ok(choices.includes('p3') && !choices.includes(''));
      assert.ok(!form.data.flatMap(group => group.parameters).some(p => p.name === 'NVENCPreset'));
    }
    return form;
  }
  function availableForm(settings, name, value, encoder) {
    const id = encoder === 'nvenc' ? 'ffmpeg_nvenc' : encoder;
    const registered = session.request('substream.enumEncoderTypes', []).encoders.video.some(item => item.id === id);
    if (!registered) {
      assert.throws(() => settings.OBS_settings_getSettings('Output'), {
        code: 'settings_dependency_unavailable', message: 'NVENC preset properties are unavailable',
      });
      t.diagnostic(`${id} is not registered; hardware-independent encoder-config covers its translation`);
      return null;
    }
    return verify(settings, name, value);
  }
  try {
    const encoders = ['nvenc', 'jim_nvenc', 'ffmpeg_nvenc'];
    const presets = ['mq', 'hq', 'hp', 'default', 'll', 'llhq', 'llhp'];
    for (const [index, legacy] of presets.entries()) {
      const encoder = encoders[index % encoders.length];
      writeFileSync(path.join(directory, 'basic.ini'),
        `[Audio]\nDisableAudioDucking=false\n[SimpleOutput]\nStreamEncoder=${encoder}\nUseAdvanced=true\nNVENCPreset=${legacy}\n`);
      let settings = start();
      const original = readFileSync(path.join(directory, 'basic.ini'));
      if (!availableForm(settings, 'NVENCPreset', legacy, encoder)) {
        assert.deepEqual(readFileSync(path.join(directory, 'basic.ini')), original);
        stop();
        continue;
      }
      verify(settings, 'NVENCPreset', legacy);
      const form = verify(settings, 'NVENCPreset', legacy);
      assert.deepEqual(readFileSync(path.join(directory, 'basic.ini')), original);
      settings.OBS_settings_saveSettings('Output', form.data);
      const saved = readFileSync(path.join(directory, 'basic.ini'), 'utf8');
      assert.match(saved, new RegExp(`^NVENCPreset=${legacy}\\r?$`, 'm'));
      assert.doesNotMatch(saved, /^NVENCPreset2=/m);
      stop();
      settings = start();
      const changed = verify(settings, 'NVENCPreset', legacy);
      parameter(changed, 'NVENCPreset').currentValue = 'llhq';
      settings.OBS_settings_saveSettings('Output', changed.data);
      verify(settings, 'NVENCPreset', 'llhq');
      assert.doesNotMatch(readFileSync(path.join(directory, 'basic.ini'), 'utf8'), /^NVENCPreset2=/m);
      stop();
      settings = start();
      const modern = verify(settings, 'NVENCPreset', 'llhq');
      parameter(modern, 'NVENCPreset2').currentValue = 'p3';
      settings.OBS_settings_saveSettings('Output', modern.data);
      verify(settings, 'NVENCPreset2', 'p3');
      const updated = readFileSync(path.join(directory, 'basic.ini'), 'utf8');
      assert.match(updated, /^NVENCPreset2=p3\r?$/m);
      assert.match(updated, /^NVENCPreset=llhq\r?$/m);
      stop();
      settings = start();
      const restarted = verify(settings, 'NVENCPreset2', 'p3');
      settings.OBS_settings_saveSettings('Output', restarted.data);
      verify(settings, 'NVENCPreset2', 'p3');
      stop();
    }
    for (const [saved, name, expected] of [
      ['', 'NVENCPreset2', 'p5'],
      ['NVENCPreset2=p7\nNVENCPreset=hp\n', 'NVENCPreset2', 'p7'],
      ['NVENCPreset2=\nNVENCPreset=mq\n', 'NVENCPreset', 'mq'],
    ]) {
      writeFileSync(path.join(directory, 'basic.ini'),
        `[Audio]\nDisableAudioDucking=false\n[SimpleOutput]\nStreamEncoder=nvenc\nUseAdvanced=true\n${saved}`);
      let settings = start();
      const form = availableForm(settings, name, expected, 'nvenc');
      if (!form) {
        assert.match(readFileSync(path.join(directory, 'basic.ini'), 'utf8'), /StreamEncoder=nvenc/);
        stop();
        continue;
      }
      settings.OBS_settings_saveSettings('Output', form.data);
      stop();
      settings = start();
      verify(settings, name, expected);
      stop();
    }
    assert.deepEqual(callbackErrors, []);
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Simple hardware settings preserve NVENC B-frames and map current QSV without requiring encoder initialization', t => {
  const directory = path.join(__dirname, `.settings-hardware-${randomUUID()}`);
  mkdirSync(directory);
  const config = path.join(directory, 'basic.ini');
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
  function stop() {
    session.request('backend.destroy', []);
    session.close();
  }
  function has(settings, name) {
    return settings.data.flatMap(group => group.parameters).some(p => p.name === name);
  }
  try {
    for (const encoder of ['nvenc', 'jim_nvenc', 'ffmpeg_nvenc']) {
      writeFileSync(config, `[Audio]\nDisableAudioDucking=false\n[SimpleOutput]\nStreamEncoder=${encoder}\nUseAdvanced=false\nNVENCBFrames=4\n`);
      let settings = start();
      const registered = session.request('substream.enumEncoderTypes', []).encoders.video;
      const id = encoder === 'nvenc' ? 'ffmpeg_nvenc' : encoder;
      let form = settings.OBS_settings_getSettings('Output');
      const choices = parameter(form, 'StreamEncoder').values.flatMap(Object.values);
      assert.equal(choices.includes('jim_nvenc'), encoder === 'jim_nvenc' && registered.some(item => item.id === 'jim_nvenc'));
      assert.equal(choices.includes('nvenc'), registered.some(item => item.id === 'ffmpeg_nvenc'));
      assert.equal(has(form, 'NVENCBFrames'), false);
      settings.OBS_settings_saveSettings('Output', form.data);
      assert.match(readFileSync(config, 'utf8'), /^NVENCBFrames=4\r?$/m);
      stop();
      settings = start();
      form = settings.OBS_settings_getSettings('Output');
      assert.equal(has(form, 'NVENCBFrames'), false);
      assert.match(readFileSync(config, 'utf8'), /^NVENCBFrames=4\r?$/m);
      if (!registered.some(item => item.id === id)) {
        t.diagnostic(`${id} is not registered; saved B-frames preserved with advanced controls disabled`);
        stop();
        continue;
      }
      parameter(form, 'UseAdvanced').currentValue = true;
      settings.OBS_settings_saveSettings('Output', form.data);
      form = settings.OBS_settings_getSettings('Output');
      const frames = parameter(form, 'NVENCBFrames');
      assert.equal(frames.type, 'OBS_PROPERTY_INT');
      assert.equal(frames.currentValue, 4);
      assert.equal(frames.minVal, 0);
      assert.equal(frames.maxVal, 4);
      assert.equal(frames.stepVal, 1);
      const validationSettings = settings;
      for (const invalid of [-1, 5, 1.5, '0']) {
        const changed = structuredClone(form);
        parameter(changed, 'NVENCBFrames').currentValue = invalid;
        const before = readFileSync(config);
        assert.throws(() => validationSettings.OBS_settings_saveSettings('Output', changed.data), { code: 'invalid_argument' });
        assert.deepEqual(readFileSync(config), before);
        assert.equal(parameter(settings.OBS_settings_getSettings('Output'), 'NVENCBFrames').currentValue, 4);
      }
      for (const value of [0, 2, 4]) {
        parameter(form, 'NVENCBFrames').currentValue = value;
        settings.OBS_settings_saveSettings('Output', form.data);
        assert.match(readFileSync(config, 'utf8'), new RegExp(`^NVENCBFrames=${value}\\r?$`, 'm'));
        stop();
        settings = start();
        form = settings.OBS_settings_getSettings('Output');
        assert.equal(parameter(form, 'NVENCBFrames').currentValue, value);
      }
      parameter(form, 'StreamEncoder').currentValue = 'x264';
      settings.OBS_settings_saveSettings('Output', form.data);
      form = settings.OBS_settings_getSettings('Output');
      assert.equal(has(form, 'NVENCBFrames'), false);
      settings.OBS_settings_saveSettings('Output', form.data);
      assert.match(readFileSync(config, 'utf8'), /^NVENCBFrames=4\r?$/m);
      stop();
      writeFileSync(config, `[Audio]\nDisableAudioDucking=false\n[SimpleOutput]\nStreamEncoder=${encoder}\nUseAdvanced=true\n`);
      settings = start();
      assert.equal(parameter(settings.OBS_settings_getSettings('Output'), 'NVENCBFrames').currentValue, 2);
      stop();
    }
    // Form/persistence do not create an encoder or start output. QSV may be
    // absent on this machine; only assert registration-dependent choices if present.
    for (const encoder of ['qsv', 'obs_qsv11_v2', 'obs_qsv11']) {
      writeFileSync(config, `[Audio]\nDisableAudioDucking=false\n[SimpleOutput]\nStreamEncoder=${encoder}\nUseAdvanced=true\nQSVPreset=balanced\nNVENCBFrames=3\n`);
      let settings = start();
      const registered = session.request('substream.enumEncoderTypes', []).encoders.video;
      let form = settings.OBS_settings_getSettings('Output');
      const options = parameter(form, 'StreamEncoder').values;
      const values = options.flatMap(item => Object.values(item));
      assert.equal(values.includes('obs_qsv11'), encoder === 'obs_qsv11' && registered.some(item => item.id === 'obs_qsv11'));
      assert.equal(values.includes('obs_qsv11_v2'), encoder === 'obs_qsv11_v2' && registered.some(item => item.id === 'obs_qsv11_v2'));
      assert.equal(values.filter(value => value === 'qsv').length,
        encoder !== 'obs_qsv11_v2' && registered.some(item => item.id === 'obs_qsv11_v2') ? 1 : 0);
      assert.equal(parameter(form, 'QSVPreset').currentValue, 'balanced');
      assert.equal(has(form, 'NVENCBFrames'), false);
      parameter(form, 'QSVPreset').currentValue = 'quality';
      settings.OBS_settings_saveSettings('Output', form.data);
      stop();
      settings = start();
      form = settings.OBS_settings_getSettings('Output');
      assert.equal(parameter(form, 'StreamEncoder').currentValue, encoder);
      assert.equal(parameter(form, 'QSVPreset').currentValue, 'quality');
      assert.match(readFileSync(config, 'utf8'), /^NVENCBFrames=3\r?$/m);
      stop();
    }
    writeFileSync(config, '[Audio]\nDisableAudioDucking=false\n[Output]\nMode=Advanced\n[AdvOut]\nEncoder=obs_x264\nRecEncoder=none\n');
    let settings = start();
    const registered = session.request('substream.enumEncoderTypes', []).encoders.video;
    let form = settings.OBS_settings_getSettings('Output');
    const hiddenIds = ['ffmpeg_nvenc', 'obs_qsv11', 'obs_qsv11_soft_v2'];
    for (const name of ['Encoder', 'RecEncoder']) {
      const values = parameter(form, name).values.flatMap(Object.values);
      assert.ok(values.includes('obs_x264'));
      for (const id of hiddenIds) assert.ok(!values.includes(id), `${id} must be hidden from ${name}`);
    }
    stop();
    const legacy = hiddenIds.find(id => registered.some(item => item.id === id));
    if (legacy) {
      writeFileSync(config, `[Audio]\nDisableAudioDucking=false\n[Output]\nMode=Advanced\n[AdvOut]\nEncoder=obs_x264\nRecEncoder=${legacy}\n`);
      settings = start();
      form = settings.OBS_settings_getSettings('Output');
      assert.equal(parameter(form, 'RecEncoder').currentValue, legacy);
      assert.ok(parameter(form, 'RecEncoder').values.flatMap(Object.values).includes(legacy));
      assert.ok(!parameter(form, 'Encoder').values.flatMap(Object.values).includes(legacy));
      settings.OBS_settings_saveSettings('Output', form.data);
      assert.equal(parameter(settings.OBS_settings_getSettings('Output'), 'RecEncoder').currentValue, legacy);
      stop();
    }
    assert.deepEqual(callbackErrors, []);
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function backendPriority() {
  // Observe the child from Windows, not from a new production/debug RPC.
  const executable = path.basename(process.env.OBS_BRIDGE_BACKEND).toLowerCase();
  const children = windowsProcesses().filter(child => child.ParentProcessId === process.pid
    && child.Name.toLowerCase() === executable);
  assert.equal(children.length, 1, 'Expected exactly one owned backend');
  return getPriority(children[0].ProcessId);
}

test('Startup preserves browser acceleration preferences and applies saved process priority before settings.get', () => {
  const directory = path.join(__dirname, `.settings-startup-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  writeFileSync(path.join(directory, 'global.ini'), '');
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
  function stop() {
    session.request('backend.destroy', []);
    session.close();
  }
  try {
    let settings = start();
    assert.equal(backendPriority(), priority.PRIORITY_NORMAL);
    const advanced = settings.OBS_settings_getSettings('Advanced');
    assert.equal(parameter(advanced, 'BrowserHWAccel').currentValue, true);
    assert.equal(parameter(advanced, 'ProcessPriority').currentValue, 'Normal');
    const invalid = structuredClone(advanced);
    parameter(invalid, 'ProcessPriority').currentValue = 'Realtime';
    const beforeInvalidSave = readFileSync(path.join(directory, 'global.ini'), 'utf8');
    assert.throws(() => settings.OBS_settings_saveSettings('Advanced', invalid.data), { code: 'invalid_argument' });
    assert.equal(readFileSync(path.join(directory, 'global.ini'), 'utf8'), beforeInvalidSave);
    assert.equal(backendPriority(), priority.PRIORITY_NORMAL);
    assert.equal(parameter(settings.OBS_settings_getSettings('Advanced'), 'ProcessPriority').currentValue, 'Normal');
    parameter(advanced, 'BrowserHWAccel').currentValue = false;
    parameter(advanced, 'ProcessPriority').currentValue = 'BelowNormal';
    assert.equal(settings.OBS_settings_saveSettings('Advanced', advanced.data), undefined);
    assert.equal(backendPriority(), priority.PRIORITY_BELOW_NORMAL);
    assert.equal(parameter(settings.OBS_settings_getSettings('Advanced'), 'BrowserHWAccel').currentValue, false);
    const saved = readFileSync(path.join(directory, 'global.ini'), 'utf8');
    assert.match(saved, /^BrowserHWAccel=false\r?$/m);
    assert.match(saved, /^ProcessPriority=BelowNormal\r?$/m);
    stop();
    settings = start();
    assert.equal(backendPriority(), priority.PRIORITY_BELOW_NORMAL);
    const restarted = settings.OBS_settings_getSettings('Advanced');
    assert.equal(parameter(restarted, 'BrowserHWAccel').currentValue, false);
    assert.equal(parameter(restarted, 'ProcessPriority').currentValue, 'BelowNormal');
    parameter(restarted, 'BrowserHWAccel').currentValue = true;
    parameter(restarted, 'ProcessPriority').currentValue = 'Normal';
    settings.OBS_settings_saveSettings('Advanced', restarted.data);
    assert.equal(backendPriority(), priority.PRIORITY_NORMAL);
    stop();
    settings = start();
    assert.equal(backendPriority(), priority.PRIORITY_NORMAL);
    assert.equal(parameter(settings.OBS_settings_getSettings('Advanced'), 'BrowserHWAccel').currentValue, true);
    assert.deepEqual(callbackErrors, []);
    stop();
    // A saved unknown value must fail startup, not silently select another class.
    for (const priority of ['Realtime', 'normal', '']) {
      const global = `[General]\nProcessPriority=${priority}\nBrowserHWAccel=false\n`;
      writeFileSync(path.join(directory, 'global.ini'), global);
      assert.throws(() => start(), { code: 'invalid_argument' });
      session.close();
      assert.equal(readFileSync(path.join(directory, 'global.ini'), 'utf8'), global);
    }
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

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
    assert.ok(!advanced.data.some(group => group.parameters.some(param => param.name === 'ForceGPUAsRenderDevice')));
    parameter(advanced, 'ColorSpace').currentValue = '601';
    parameter(advanced, 'ColorRange').currentValue = 'Full';
    assert.equal(parameter(advanced, 'DisableAudioDucking').currentValue, false);
    // Avoid changing the shared user's Windows communications preference in this test.
    parameter(advanced, 'DisableAudioDucking').currentValue = false;
    assert.equal(save('Advanced', advanced), undefined);
    const fullRange = { ...canvasSettings, colorspace: 1, range: 2 };
    assert.deepEqual(session.request('video.get', [canvas.id, 'video']), fullRange);
    if (secondaryCanvas) {
      assert.deepEqual(session.request('video.get', [secondaryCanvas.id, 'video']), {
        ...fullRange, baseWidth: 640, outputWidth: 640,
      });
    }
    assert.equal(parameter(get('Advanced'), 'ColorSpace').currentValue, '601');
    assert.equal(parameter(get('Advanced'), 'DisableAudioDucking').currentValue, false);
    for (let attempt = 0; attempt < 2; attempt++) {
      session.request('backend.resetVideoContext', []);
      const main = session.request('backend.contextInfo', []).video;
      assert.equal(main.colorspace, 1);
      assert.equal(main.range, 2);
      assert.deepEqual(session.request('video.get', [canvas.id, 'video']), main);
      if (secondaryCanvas) {
        assert.deepEqual(session.request('video.get', [secondaryCanvas.id, 'video']), {
          ...fullRange, baseWidth: 640, outputWidth: 640,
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
    const restoredAdvanced = get('Advanced');
    assert.equal(parameter(restoredAdvanced, 'ColorRange').currentValue, 'Full');
    assert.equal(session.request('backend.contextInfo', []).video.range, 2);
    parameter(restoredAdvanced, 'ColorRange').currentValue = 'Partial';
    parameter(restoredAdvanced, 'ColorFormat').currentValue = 'RGB';
    assert.equal(save('Advanced', restoredAdvanced), undefined);
    assert.equal(session.request('backend.contextInfo', []).video.range, 1);
    assert.equal(session.request('backend.contextInfo', []).video.outputFormat, 7);
    for (const [format, outputFormat] of [['P216', 22], ['P416', 23]]) {
      const changed = get('Advanced');
      const colorFormat = parameter(changed, 'ColorFormat');
      assert.ok(colorFormat.values.flatMap(Object.values).includes(format));
      colorFormat.currentValue = format;
      assert.equal(save('Advanced', changed), undefined);
      assert.equal(session.request('backend.contextInfo', []).video.outputFormat, outputFormat);
    }
    session.request('backend.resetVideoContext', []);
    assert.equal(session.request('backend.contextInfo', []).video.outputFormat, 23);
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
        try {
          settings.OBS_settings_saveSettings(category, data.data);
        } catch (error) {
          error.message += ` (saving ${category}/${name})`;
          throw error;
        }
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

test('Settings temp write failure preserves the previous file and reports failure before a subsequent save', () => {
  const directory = path.join(__dirname, `.settings-save-failure-${randomUUID()}`);
  mkdirSync(directory);
  const config = path.join(directory, 'basic.ini');
  const temporary = `${config}.tmp`;
  writeFileSync(config, '[Audio]\nDisableAudioDucking=false\nSampleRate=48000\n');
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
    const data = settings.OBS_settings_getSettings('Audio');
    parameter(data, 'SampleRate').currentValue = 44100;
    const previous = readFileSync(config);
    // A directory at the fixed temp path deterministically prevents opening
    // the temp file. Do not inject sleeps, automatic retries, or real secrets.
    mkdirSync(temporary);
    assert.throws(() => settings.OBS_settings_saveSettings('Audio', data.data), error => {
      assert.equal(error.code, 'settings_save_failed');
      assert.match(error.message, /status=-?\d+, last_error_observed=\d+/);
      return true;
    });
    assert.deepEqual(readFileSync(config), previous);
    rmSync(temporary, { recursive: true });
    settings.OBS_settings_saveSettings('Audio', data.data);
    assert.match(readFileSync(config, 'utf8'), /^SampleRate=44100\r?$/m);
    session.request('backend.destroy', []);
    session.close();
    settings = start();
    assert.equal(parameter(settings.OBS_settings_getSettings('Audio'), 'SampleRate').currentValue, 44100);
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
