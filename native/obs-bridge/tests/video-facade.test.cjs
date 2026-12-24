const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

function loadFacadeModules() {
  const sourceDirectory = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const filename = path.join(sourceDirectory, `${name}.ts`);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const module = new Module(filename, moduleParent);
    module.filename = filename;
    module.paths = Module._nodeModulePaths(sourceDirectory);
    const originalRequire = module.require.bind(module);
    module.require = specifier => specifier.startsWith('./')
      ? load(specifier.slice(2)) : originalRequire(specifier);
    modules.set(name, module);
    module._compile(compiled.outputText, filename);
    return module.exports;
  }
  const moduleParent = module;
  return {
    ...load('bridge-session'),
    ...load('native-transport'),
    ...load('video-facade'),
  };
}

const fields = [
  'fpsNum', 'fpsDen', 'baseWidth', 'baseHeight', 'outputWidth', 'outputHeight',
  'outputFormat', 'colorspace', 'range', 'scaleType', 'fpsType',
];
function assertVideoInfo(info) {
  assert.deepEqual(Object.keys(info).sort(), [...fields].sort());
  for (const field of fields) {
    assert.ok(Number.isInteger(info[field]) && info[field] >= 0 && info[field] <= 0xffffffff, field);
  }
}

const settings = {
  fpsNum: 30, fpsDen: 1, baseWidth: 320, baseHeight: 180,
  outputWidth: 320, outputHeight: 180,
  outputFormat: 1, colorspace: 1, range: 2, scaleType: 2, fpsType: 2,
};
const normalized = (value, mainFps = value) => ({
  ...value,
  fpsNum: mainFps.fpsNum || 1,
  fpsDen: mainFps.fpsDen || 1,
  outputWidth: value.outputWidth & ~3,
  outputHeight: value.outputHeight & ~1,
  outputFormat: 2, colorspace: 2, range: 1,
});

const upstream = process.env.OBS_BRIDGE_SUPPLIER === 'upstream';

test('Video facade controls independent libobs canvases, global legacy config and lifecycle', { skip: upstream }, () => {
  const directory = path.join(__dirname, `.video-facade-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createVideoFacade, resolveVideoContext } = loadFacadeModules();
  let session;
  try {
    const callbackErrors = [];
    session = new BridgeSession('video-facade-integration',
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    const { Video, VideoFactory } = createVideoFacade(session);
    assert.equal(Video, VideoFactory);
    assert.throws(() => VideoFactory.create(), { code: 'not_initialized' });
    assert.throws(() => session.request('video.get', ['unused', 'legacySettings']), { code: 'not_initialized' });
    assert.throws(() => session.request('video.set', ['unused', 'legacySettings', settings]), { code: 'not_initialized' });
    session.request('backend.init', ['ja-JP', directory, runtime]);

    const horizontal = VideoFactory.create();
    const vertical = VideoFactory.create();
    const horizontalId = resolveVideoContext(session, horizontal);
    const verticalId = resolveVideoContext(session, vertical);
    assert.notEqual(horizontalId, verticalId);
    assertVideoInfo(horizontal.video);
    assertVideoInfo(vertical.video);
    assert.ok(horizontal.video.baseWidth > 0 && horizontal.video.baseHeight > 0);
    assert.ok(horizontal.video.outputWidth > 0 && horizontal.video.outputHeight > 0);
    const defaults = horizontal.video;
    defaults.baseWidth = 1;
    assert.notEqual(horizontal.video.baseWidth, 1);
    assert.throws(() => horizontal.skippedFrames, { code: 'not_initialized' });
    assert.throws(() => horizontal.encodedFrames, { code: 'not_initialized' });
    assertVideoInfo(horizontal.legacySettings);
    assert.deepEqual(vertical.legacySettings, horizontal.legacySettings);

    const zeroFpsSettings = { ...settings, fpsNum: 0, fpsDen: 0 };
    horizontal.video = zeroFpsSettings;
    assert.deepEqual(horizontal.video, normalized(zeroFpsSettings));
    assert.deepEqual(session.request('video.get', [horizontalId, 'video']), normalized(zeroFpsSettings));
    horizontal.video = settings;
    assert.deepEqual(horizontal.video, normalized(settings));
    const verticalSettings = {
      ...settings, baseWidth: 180, baseHeight: 320, outputWidth: 183, outputHeight: 321,
      fpsNum: 0, fpsDen: 0,
    };
    vertical.video = verticalSettings;
    // libobs auxiliary mixes inherit the main mix frame rate.
    assert.deepEqual(vertical.video, normalized(verticalSettings, horizontal.video));
    assert.deepEqual(session.request('video.get', [horizontalId, 'video']), normalized(settings));
    assert.deepEqual(session.request('video.get', [verticalId, 'video']), normalized(verticalSettings, horizontal.video));

    const changed = { ...settings, baseWidth: 640, outputWidth: 640 };
    assert.equal(session.request('video.set', [horizontalId, 'video', changed]), null);
    assert.deepEqual(session.request('video.get', [horizontalId, 'video']), normalized(changed));
    assert.deepEqual(horizontal.video, normalized(settings));
    horizontal.video = changed;
    assert.deepEqual(horizontal.video, normalized(changed));
    assert.deepEqual(vertical.video, normalized(verticalSettings, horizontal.video));
    horizontal.video = { ...changed, baseWidth: 0 };
    assert.deepEqual(horizontal.video, normalized(changed));

    const legacy = {
      ...settings, fpsNum: 30000, fpsDen: 1001, outputWidth: 317, outputHeight: 179,
      outputFormat: 2, colorspace: 2, range: 1,
    };
    horizontal.legacySettings = legacy;
    assert.deepEqual(horizontal.legacySettings, legacy);
    assert.deepEqual(vertical.legacySettings, legacy);
    assert.deepEqual(horizontal.video, normalized(changed));
    assert.deepEqual(vertical.video, normalized(verticalSettings, horizontal.video));
    const saved = readFileSync(path.join(directory, 'basic.ini'), 'utf8');
    assert.match(saved, /\[Video\]/);
    for (const [key, value] of Object.entries({
      FPSNum: 30000, FPSDen: 1001, BaseCX: 320, BaseCY: 180,
      OutputCX: 317, OutputCY: 179, FPSType: 2,
      ColorFormat: 'NV12', ColorSpace: '709', ColorRange: 'Partial', ScaleType: 'bicubic',
    })) {
      assert.match(saved, new RegExp(`^${key}=${value}\\r?$`, 'm'));
    }
    vertical.legacySettings = { ...legacy, fpsNum: 60, fpsDen: 0 };
    assert.deepEqual(horizontal.legacySettings, { ...legacy, fpsNum: 60, fpsDen: 1 });
    vertical.legacySettings = { ...legacy, fpsNum: 48, fpsDen: 5, fpsType: 1 };
    assert.deepEqual(horizontal.legacySettings, { ...legacy, fpsNum: 48, fpsDen: 1, fpsType: 1 });
    horizontal.legacySettings = { ...legacy, fpsType: 0 };
    assert.deepEqual(vertical.legacySettings, { ...legacy, fpsType: 0 });
    horizontal.video = changed;
    assert.deepEqual(horizontal.video, normalized(changed));
    for (const canvas of [horizontal, vertical]) {
      for (const count of [canvas.skippedFrames, canvas.encodedFrames]) {
        assert.ok(Number.isInteger(count) && count >= 0 && count <= 0xffffffff);
      }
    }

    const cached = horizontal.video;
    horizontal.destroy();
    assert.deepEqual(horizontal.video, cached);
    assert.throws(() => session.request('video.get', [horizontalId, 'video']), { code: 'invalid_reference' });
    assert.throws(() => horizontal.skippedFrames, { code: 'invalid_reference' });
    assert.throws(() => horizontal.encodedFrames, { code: 'invalid_reference' });
    assert.doesNotThrow(() => horizontal.destroy());
    assert.equal(session.request('video.destroy', [horizontalId]), null);
    assert.equal(session.request('video.set', [horizontalId, 'video', settings]), null);
    assert.deepEqual(vertical.video, normalized(verticalSettings, cached));
    assert.ok(Number.isInteger(vertical.encodedFrames));
    const retained = VideoFactory.create();
    assert.equal(session.request('backend.destroy'), null);
    assert.throws(() => retained.video, { code: 'not_initialized' });
    assert.throws(() => vertical.legacySettings, { code: 'not_initialized' });
    assert.throws(() => vertical.encodedFrames, { code: 'not_initialized' });
    assert.throws(() => VideoFactory.create(), { code: 'not_initialized' });
    session.close();
    assert.throws(() => vertical.video, { code: 'session_closed' });
    assert.throws(() => vertical.destroy(), { code: 'session_closed' });
    assert.deepEqual(callbackErrors, []);
  } finally {
    session?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Video legacy config survives a fresh backend and AdvVideo controls canvas output', { skip: upstream }, () => {
  const directory = path.join(__dirname, `.video-facade-${randomUUID()}`);
  mkdirSync(directory);
  const { BridgeSession, NativeBridgeTransport, createVideoFacade } = loadFacadeModules();
  const sessions = [];
  const callbackErrors = [];
  function start() {
    const session = new BridgeSession(`video-config-${sessions.length}`,
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
      error => callbackErrors.push(error));
    sessions.push(session);
    session.request('backend.init', ['ja-JP', directory, runtime]);
    return { session, canvas: createVideoFacade(session).VideoFactory.create() };
  }
  try {
    writeFileSync(path.join(directory, 'basic.ini'),
      '[Audio]\nDisableAudioDucking=false\n\n[AdvVideo]\nColorFormat=I420\nColorSpace=601\nColorRange=Full\n');
    const first = start();
    first.canvas.video = { ...settings, outputFormat: 2, colorspace: 2, range: 0 };
    const configuredVideo = { ...normalized(settings), outputFormat: 1, colorspace: 1, range: 2 };
    assert.deepEqual(first.canvas.video, configuredVideo);

    const legacy = {
      ...settings, fpsNum: 30000, fpsDen: 1001,
      outputWidth: 317, outputHeight: 179, outputFormat: 2, colorspace: 2, range: 1,
    };
    for (const [colorspace, name] of [[3, 'sRGB'], [4, '2100PQ'], [5, '2100HLG']]) {
      first.canvas.legacySettings = { ...legacy, colorspace };
      assert.deepEqual(first.canvas.legacySettings, { ...legacy, colorspace });
      assert.match(readFileSync(path.join(directory, 'basic.ini'), 'utf8'),
        new RegExp(`^ColorSpace=${name}\\r?$`, 'm'));
    }
    first.canvas.legacySettings = { ...legacy, range: 2 };
    assert.deepEqual(first.canvas.legacySettings, { ...legacy, range: 2 });
    assert.match(readFileSync(path.join(directory, 'basic.ini'), 'utf8'), /^ColorRange=Full\r?$/m);

    first.canvas.legacySettings = { ...legacy, fpsNum: 48, fpsDen: 5, fpsType: 1 };
    assert.deepEqual(first.canvas.legacySettings, { ...legacy, fpsNum: 48, fpsDen: 1, fpsType: 1 });
    const integerConfig = readFileSync(path.join(directory, 'basic.ini'), 'utf8');
    assert.match(integerConfig, /^FPSInt=48\r?$/m);
    assert.match(integerConfig, /^FPSNum=48\r?$/m);
    assert.match(integerConfig, /^FPSDen=5\r?$/m);

    for (const [fpsNum, name] of [[24000, '24 NTSC'], [30000, '29.97'], [60000, '59.94']]) {
      first.canvas.legacySettings = { ...legacy, fpsNum, fpsType: 0 };
      assert.deepEqual(first.canvas.legacySettings, { ...legacy, fpsNum, fpsType: 0 });
      const saved = readFileSync(path.join(directory, 'basic.ini'), 'utf8');
      assert.ok(saved.split(/\r?\n/).includes(`FPSCommon=${name}`));
    }
    first.canvas.legacySettings = { ...legacy, fpsNum: 25, fpsDen: 1, fpsType: 0 };
    assert.deepEqual(first.canvas.legacySettings, { ...legacy, fpsNum: 60000, fpsType: 0 });
    first.canvas.legacySettings = {
      ...legacy, outputFormat: 999, colorspace: 999, range: 999, scaleType: 999,
    };
    assert.deepEqual(first.canvas.legacySettings, {
      ...legacy, outputFormat: 1, colorspace: 2, range: 1, scaleType: 3,
    });
    first.canvas.legacySettings = { ...legacy, fpsType: 99 };
    assert.deepEqual(first.canvas.legacySettings, { ...legacy, fpsNum: 30, fpsDen: 1, fpsType: 99 });

    const persisted = {
      ...legacy, fpsNum: 60000, outputFormat: 18, colorspace: 5, scaleType: 4, range: 2,
    };
    first.canvas.legacySettings = persisted;
    const restored = persisted;
    assert.deepEqual(first.canvas.legacySettings, restored);
    // Legacy writes [Video]; the pre-existing [AdvVideo] settings remain independent.
    first.canvas.video = settings;
    assert.deepEqual(first.canvas.video, configuredVideo);
    assert.equal(first.session.request('backend.destroy'), null);
    first.session.close();

    const second = start();
    assert.deepEqual(second.canvas.legacySettings, restored);
    const sibling = createVideoFacade(second.session).VideoFactory.create();
    assert.deepEqual(sibling.legacySettings, restored);
    second.canvas.video = settings;
    assert.deepEqual(second.canvas.video, configuredVideo);
    assert.equal(second.session.request('backend.destroy'), null);
    second.session.close();

    writeFileSync(path.join(directory, 'basic.ini'), [
      '[Audio]', 'DisableAudioDucking=false', '',
      '[Video]', 'FPSType=0', 'FPSCommon=unknown',
      'BaseCX=320', 'BaseCY=180', 'OutputCX=317', 'OutputCY=179',
      'ColorFormat=unknown', 'ColorSpace=unknown', 'ColorRange=unknown', 'ScaleType=unknown', '',
    ].join('\n'));
    const third = start();
    assert.deepEqual(third.canvas.legacySettings, {
      ...legacy, fpsNum: 30, fpsDen: 1, fpsType: 0,
      outputFormat: 1, colorspace: 0, range: 0, scaleType: 3,
    });
    assert.equal(third.session.request('backend.destroy'), null);
    third.session.close();
    assert.deepEqual(callbackErrors, []);
  } finally {
    for (const session of sessions) session.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Upstream video facade supports main canvas lifecycle and rejects independent canvases', { skip: !upstream }, () => {
  const directory = path.join(__dirname, `.video-facade-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createVideoFacade, resolveVideoContext } = loadFacadeModules();
  let session;
  try {
    session = new BridgeSession('upstream-video-facade',
      new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000));
    session.request('backend.init', ['ja-JP', directory, runtime]);
    const { VideoFactory } = createVideoFacade(session);
    const main = VideoFactory.create();
    const id = resolveVideoContext(session, main);
    assertVideoInfo(main.video);
    assert.throws(() => VideoFactory.create(), { code: 'unsupported_feature' });
    main.video = settings;
    const info = session.request('video.get', [id, 'video']);
    assertVideoInfo(info);
    for (const key of ['fpsNum', 'fpsDen', 'baseWidth', 'baseHeight', 'outputWidth', 'outputHeight', 'fpsType']) {
      assert.equal(info[key], settings[key], key);
    }
    main.legacySettings = settings;
    assert.deepEqual(main.legacySettings, settings);
    for (const [outputFormat, token] of [[7, 'RGB'], [22, 'P216'], [23, 'P416']]) {
      main.legacySettings = { ...settings, outputFormat };
      assert.equal(main.legacySettings.outputFormat, outputFormat);
      assert.ok(readFileSync(path.join(directory, 'basic.ini'), 'utf8').split(/\r?\n/).includes(`ColorFormat=${token}`));
    }
    main.destroy();
    assert.throws(() => session.request('video.get', [id, 'video']), { code: 'invalid_reference' });
    const replacement = VideoFactory.create();
    replacement.video = settings;
    replacement.destroy();
  } finally {
    if (session) { session.request('backend.destroy', []); session.close(); }
    rmSync(directory, { recursive: true, force: true });
  }
});
