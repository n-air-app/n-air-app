const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { rm } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const ts = require('typescript');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

test('OSN source, filter and scene facades run synchronously against the real libobs process', async () => {
  const directory = path.join(__dirname, `.source-facade-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  let activeSession;
  try {
    const sourceDirectory = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
    for (const name of ['bridge-session', 'native-transport', 'source-properties', 'source-audio', 'source-facade', 'video-facade', 'scene-facade', 'transition-facade', 'global-facade', 'audio-facade', 'loudness-facade', 'display-facade', 'settings-facade', 'output-facade', 'substream-facade', 'performance-facade', 'lifecycle-facade', 'compatibility-values', 'compatibility-helpers', 'compatibility-facade', 'compatibility-host']) {
      const filename = path.join(sourceDirectory, `${name}.ts`);
      const result = ts.transpileModule(readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      writeFileSync(path.join(directory, `${name}.js`), result.outputText);
    }
    const { BridgeSession } = require(path.join(directory, 'bridge-session.js'));
    const { NativeBridgeTransport } = require(path.join(directory, 'native-transport.js'));
    const { resolveInputSource } = require(path.join(directory, 'source-facade.js'));
    const { CompatibilityHost, EIPCError } = require(path.join(directory, 'compatibility-host.js'));
    const callbackErrors = [];
    let generation = 0;
    const host = new CompatibilityHost(() => {
      activeSession = new BridgeSession(`source-facade-integration-${++generation}`,
        new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000),
        error => callbackErrors.push(error));
      return activeSession;
    }, runtime);
    assert.equal(host.IPC.host('source-facade'), EIPCError.NORMAL_EXIT);
    const session = activeSession;
    const resolveInputSourceUid = source => resolveInputSource(session, source);
    assert.equal(host.IPC.host('duplicate'), EIPCError.STILL_RUNNING);
    assert.equal(host.IPC.connect('source-facade'), EIPCError.NORMAL_EXIT);
    const facade = host.facade;
    assert.throws(() => facade.NodeObs.SetWorkingDirectory(path.join(directory, 'missing')), { code: 'invalid_runtime' });
    facade.NodeObs.SetWorkingDirectory(directory);
    assert.throws(() => facade.NodeObs.OBS_API_initAPI('ja-JP', directory, 'nair-bridge-test'), { code: 'invalid_runtime' });
    facade.NodeObs.SetWorkingDirectory(runtime);
    assert.equal(facade.NodeObs.OBS_API_initAPI('ja-JP', directory, 'nair-bridge-test'), facade.EVideoCodes.Success);
    const originalCategories = facade.NodeObs.OBS_settings_getListCategories();
    assert.throws(() => facade.NodeObs.OBS_API_initAPI('en-US', directory, 'duplicate-init'), { code: 'already_initialized' });
    assert.deepEqual(facade.NodeObs.OBS_settings_getListCategories(), originalCategories);
    assert.equal(facade.Global.locale, 'ja-JP');
    assert.throws(() => facade.NodeObs.SetWorkingDirectory(runtime), { code: 'already_initialized' });
    for (const property of ['laggedFrames', 'totalFrames']) {
      if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream') {
        assert.equal(typeof session.request('global.get', [property]), 'number');
      } else {
        assert.throws(() => session.request('global.get', [property]), { code: 'not_initialized' });
      }
    }
    for (const channel of [-1, 0.5, 4294967296]) {
      assert.throws(() => session.request('global.setOutputSource', [channel, null]), { code: 'out_of_bounds' });
    }
    const { InputFactory, FilterFactory } = facade;
    assert.ok(facade.NodeObs.OBS_settings_getListCategories().includes('StreamSecond'));
    assert.ok(facade.NodeObs.OBS_settings_getSettings('General').data.length > 0);
    assert.throws(() => facade.NodeObs.OBS_service_getLastRecording(), { code: 'invalid_output' });
    assert.ok(FilterFactory.types().includes('gain_filter'));
    const initializedGain = FilterFactory.create('gain_filter', '初期化済み');
    assert.ok(initializedGain);
    assert.equal(initializedGain.id, 'gain_filter');
    initializedGain.release();
    assert.equal(session.request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), true);
    const audio = InputFactory.create('wasapi_input_capture', '音声入力', { device_id: 'nair-test-no-device' });
    const gain = FilterFactory.create('gain_filter', '音量補正', { db: 2 });
    const secondGain = FilterFactory.create('gain_filter', '音量補正2');
    assert.equal(gain.id, 'gain_filter');
    assert.deepEqual(audio.filters, []);
    assert.equal(audio.findFilter('missing'), undefined);
    audio.addFilter(gain);
    audio.addFilter(secondGain);
    const filterNames = () => audio.filters.map(filter => filter.name);
    assert.deepEqual(filterNames(), ['音量補正', '音量補正2']);
    const filterLookup = audio.findFilter('音量補正');
    assert.notEqual(filterLookup, gain);
    gain.update({ db: 5 });
    gain.save();
    assert.equal(filterLookup.settings.db, 5);
    gain.name = 'ゲイン';
    assert.equal(filterLookup.name, 'ゲイン');
    gain.enabled = false;
    assert.equal(filterLookup.enabled, false);
    audio.setFilterOrder(secondGain, 0);
    assert.deepEqual(filterNames(), ['音量補正2', 'ゲイン']);
    audio.setFilterOrder(secondGain, 3);
    assert.deepEqual(filterNames(), ['ゲイン', '音量補正2']);
    audio.removeFilter(secondGain);
    assert.deepEqual(filterNames(), ['ゲイン']);
    assert.equal(secondGain.name, '音量補正2');
    secondGain.release();
    assert.throws(() => secondGain.name, { code: 'invalid_reference' });
    filterLookup.release();
    assert.deepEqual(filterNames(), ['ゲイン']);
    assert.equal(filterLookup.name, 'ゲイン');
    assert.equal(gain.name, 'ゲイン');
    filterLookup.release();
    assert.deepEqual(filterNames(), ['ゲイン']);
    audio.removeFilter(gain);
    assert.deepEqual(filterNames(), []);
    assert.throws(() => gain.name, { code: 'invalid_reference' });
    const removedFilter = FilterFactory.create('gain_filter', 'remove');
    audio.addFilter(removedFilter);
    const removedLookup = audio.findFilter('remove');
    removedFilter.remove();
    assert.throws(() => removedFilter.name, { code: 'invalid_handle' });
    audio.removeFilter(removedLookup);
    assert.deepEqual(filterNames(), []);
    assert.throws(() => removedLookup.name, { code: 'invalid_reference' });
    audio.release();
    assert.ok(InputFactory.types().includes('color_source_v3'));
    assert.equal(InputFactory.fromName('missing'), null);
    const source = InputFactory.create('color_source_v3', '日本語 🎨', { width: 320, height: 180 });
    assert.ok(source);
    assert.equal(source.id, 'color_source_v3');
    assert.equal(source.name, '日本語 🎨');
    assert.equal(source.width, 320);
    assert.equal(source.height, 180);
    assert.equal(source.status, 1);
    assert.equal(typeof source.configurable, 'boolean');
    assert.equal(source.settings.width, 320);
    assert.equal(source.slowUncachedSettings.height, 180);
    if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream') {
      FilterFactory.create('color_filter_v2', '初期化済み映像').release();
    } else {
      assert.throws(() => FilterFactory.create('color_filter_v2', '映像未初期化'), { code: 'not_initialized' });
    }
    assert.equal(session.request('backend.resetVideo', [{
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    }]), 0);
    const colorFilter = FilterFactory.create('color_filter_v2', '色補正', { brightness: 0.2 });
    source.addFilter(colorFilter);
    const colorLookup = source.findFilter('色補正');
    assert.equal(colorLookup.settings.brightness, 0.2);
    colorFilter.release();
    assert.equal(colorLookup.name, '色補正');
    assert.equal(source.filters.length, 1);
    source.removeFilter(colorLookup);
    assert.deepEqual(source.filters, []);
    assert.throws(() => colorLookup.name, { code: 'invalid_reference' });
    function propertyEntries(properties) {
      assert.ok(properties);
      const entries = [];
      for (let property = properties.first(); property; property = property.next()) {
        assert.equal(typeof property.name, 'string');
        assert.equal(typeof property.description, 'string');
        assert.equal(typeof property.longDescription, 'string');
        assert.equal(typeof property.enabled, 'boolean');
        assert.equal(typeof property.visible, 'boolean');
        assert.equal(properties.get(property.name).type, property.type);
        entries.push(property);
      }
      assert.equal(entries.length, properties.count());
      assert.equal(properties.get('nair_missing_property'), undefined);
      return entries;
    }
    const privateInput = InputFactory.createPrivate('color_source', 'private input', { width: 64, height: 32 });
    assert.equal(privateInput.width, 64);
    assert.equal(InputFactory.fromName('private input'), null);
    privateInput.load();
    privateInput.release();
    const hotkeyInput = InputFactory.create('color_source', 'hotkey input', { width: 32, height: 32 }, {});
    assert.equal(hotkeyInput.width, 32);
    hotkeyInput.release();
    const colorProperties = source.properties;
    const colorEntries = propertyEntries(colorProperties);
    assert.ok(colorEntries.length >= 3);
    const widthProperty = colorProperties.get('width');
    assert.equal(widthProperty.type, 2);
    assert.equal(widthProperty.value, 320);
    assert.equal(typeof widthProperty.details.min, 'number');
    assert.equal(typeof widthProperty.details.max, 'number');
    assert.ok(widthProperty.details.step > 0);
    assert.equal(colorProperties.get('color').type, 7);
    assert.equal(typeof colorProperties.get('color').value, 'number');
    source.enabled = false;
    source.update({ width: 480, color: 0x00123456 });
    source.save();
    assert.equal(source.enabled, false);
    assert.equal(source.settings.width, 480);
    assert.equal(source.settings.color, 0x00123456);
    assert.equal(source.properties.get('width').value, 480);
    assert.equal(source.properties.get('color').value, 0x00123456);
    assert.equal(widthProperty.value, 320);
    source.enabled = true;
    source.load();
    source.sendMouseMove({ modifiers: 0, x: -3, y: 5 }, false);
    source.sendMouseClick({ modifiers: 0, x: 3, y: 5 }, 0, false, 1);
    source.sendMouseWheel({ modifiers: 0, x: 3, y: 5 }, 0, -120);
    source.sendFocus(true);
    source.sendKeyClick({ modifiers: 0, text: 'あ', nativeModifiers: 0, nativeScancode: 0, nativeVkey: 65 }, false);
    assert.throws(() => source.sendMouseClick({ modifiers: 0, x: 0, y: 0 }, 3, false, 1), { code: 'invalid_argument' });
    assert.equal(source.settings.width, 480);

    const propertyGain = FilterFactory.create('gain_filter', 'property gain', { db: -4.5 });
    const gainProperties = propertyGain.properties;
    propertyEntries(gainProperties);
    const dbProperty = gainProperties.get('db');
    assert.equal(dbProperty.type, 3);
    assert.equal(dbProperty.value, -4.5);
    assert.ok(dbProperty.details.min < dbProperty.details.max);
    assert.ok(dbProperty.details.step > 0);
    propertyGain.update({ db: 1.25 });
    propertyGain.save();
    assert.equal(propertyGain.settings.db, 1.25);
    assert.equal(propertyGain.properties.get('db').value, 1.25);
    propertyGain.release();
    assert.throws(() => propertyGain.properties, { code: 'invalid_reference' });
    assert.throws(() => dbProperty.modified({ db: 0 }), { code: 'invalid_reference' });

    // No file/URL is supplied: property callbacks must not start external media or UI.
    const media = InputFactory.create('ffmpeg_source', 'property media', {
      is_local_file: true, local_file: '', input: '', looping: false,
    });
    const mediaProperties = media.properties;
    const mediaEntries = propertyEntries(mediaProperties);
    assert.ok(mediaEntries.some(property => property.type === 6 && Array.isArray(property.details.items)));
    assert.equal(mediaProperties.get('local_file').type, 5);
    assert.equal(typeof mediaProperties.get('local_file').details.filter, 'string');
    assert.equal(typeof mediaProperties.get('local_file').details.defaultPath, 'string');
    assert.equal(mediaProperties.get('local_file').value, '');
    const localFileProperty = mediaProperties.get('is_local_file');
    assert.equal(localFileProperty.type, 1);
    assert.equal(localFileProperty.value, true);
    assert.equal(mediaProperties.get('local_file').visible, true);
    assert.equal(mediaProperties.get('input').visible, false);
    const mediaSettings = media.settings;
    assert.equal(localFileProperty.modified({ ...mediaSettings, is_local_file: false }), true);
    assert.deepEqual(media.settings, mediaSettings);
    media.update({ is_local_file: false });
    media.save();
    const remoteProperties = media.properties;
    propertyEntries(remoteProperties);
    assert.equal(remoteProperties.get('is_local_file').value, false);
    assert.equal(remoteProperties.get('local_file').visible, false);
    assert.equal(remoteProperties.get('input').visible, true);
    assert.equal(remoteProperties.get('input').type, 4);
    const mediaUid = resolveInputSourceUid(media);
    const unchangedMediaSettings = media.settings;
    for (const operation of ['source.propertyModified', 'source.propertyClicked']) {
      const args = operation === 'source.propertyModified'
        ? [mediaUid, 'nair_missing_property', { is_local_file: true }] : [mediaUid, 'nair_missing_property'];
      assert.throws(() => session.request(operation, args), { code: 'invalid_property' });
      assert.deepEqual(media.settings, unchangedMediaSettings);
      assert.equal(media.properties.get('local_file').visible, false);
    }
    media.release();
    assert.throws(() => media.properties, { code: 'invalid_handle' });
    assert.throws(() => localFileProperty.modified({ is_local_file: true }), { code: 'invalid_reference' });
    assert.throws(() => session.request('source.properties', [mediaUid]), { code: 'invalid_reference' });

    const slideFile = path.join(directory, 'slide-日本語.png');
    execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x32',
      '-frames:v', '1', '-threads', '1', slideFile,
    ], { timeout: 10000, windowsHide: true });
    const slideFiles = [{ value: slideFile }];
    const slideshow = InputFactory.create('slideshow', 'property slideshow', { files: slideFiles });
    const slideshowProperties = slideshow.properties;
    propertyEntries(slideshowProperties);
    const filesProperty = slideshowProperties.get('files');
    assert.equal(filesProperty.type, 10);
    assert.deepEqual(filesProperty.value, slideFiles);
    assert.equal(typeof filesProperty.details.type, 'number');
    assert.equal(typeof filesProperty.details.filter, 'string');
    assert.equal(typeof filesProperty.details.defaultPath, 'string');
    const detachedFiles = filesProperty.value;
    detachedFiles[0].value = 'changed snapshot';
    assert.deepEqual(filesProperty.value, slideFiles);
    assert.deepEqual(slideshow.settings.files, slideFiles);
    slideshow.update({ files: [] });
    slideshow.save();
    assert.deepEqual(slideshow.properties.get('files').value, []);
    assert.deepEqual(filesProperty.value, slideFiles);
    slideshow.update({ files: slideFiles });
    slideshow.save();
    assert.deepEqual(slideshow.properties.get('files').value, slideFiles);
    const slideshowUid = resolveInputSourceUid(slideshow);
    slideshow.release();
    // A property keeps the source UID, not the released JS handle. Wait for libobs
    // to drop any remaining references before checking that the UID is invalid.
    await until(() => {
      try {
        session.request('source.get', [slideshowUid, 'name']);
        return false;
      } catch (error) {
        if (error.code !== 'invalid_reference') throw error;
        return true;
      }
    }, 'Released slideshow still has a live source reference');
    assert.throws(() => filesProperty.modified({ files: [] }), { code: 'invalid_reference' });
    for (let attempt = 0; attempt < 20; attempt++) {
      const name = `slideshow lifecycle ${attempt}`;
      const repeated = InputFactory.create('slideshow', name, { files: slideFiles, transition: 'fade' });
      repeated.update({ files: [], transition: 'cut' });
      repeated.update({ files: slideFiles, transition: 'fade' });
      repeated.release();
      assert.throws(() => repeated.name, { code: 'invalid_handle' });
      await delay(100);
      assert.equal(InputFactory.fromName(name), null);
    }

    const textType = InputFactory.types().find(type => /^text_gdiplus(?:_v\d+)?$/.test(type));
    assert.ok(textType, 'Windows runtime must expose a text_gdiplus source');
    const text = InputFactory.create(textType, 'property text', { text: 'N Air property test', read_from_file: false });
    const textProperties = text.properties;
    const textEntries = propertyEntries(textProperties);
    assert.equal(textProperties.get('text').type, 4);
    assert.equal(textProperties.get('text').value, 'N Air property test');
    assert.equal(typeof textProperties.get('text').details.type, 'number');
    assert.equal(typeof textProperties.get('text').details.infoType, 'number');
    const fontProperty = textProperties.get('font');
    assert.equal(fontProperty.type, 9);
    for (const field of ['face', 'style', 'path']) assert.equal(typeof fontProperty.value[field], 'string');
    assert.equal(typeof fontProperty.value.size, 'number');
    assert.equal(typeof fontProperty.value.flags, 'number');
    // Group-capable versions flatten outline children; older plugins expose a boolean toggle.
    const outlineProperty = textProperties.get('outline');
    if (outlineProperty) assert.equal(outlineProperty.type, 1);
    assert.equal(textProperties.get('outline_size').type, 2);
    assert.equal(textProperties.get('outline_color').type, 7);
    assert.ok(textEntries.every(property => property.type !== 12));
    text.update({ text: 'Updated text' });
    text.save();
    assert.equal(text.settings.text, 'Updated text');
    assert.equal(text.properties.get('text').value, 'Updated text');
    text.release();

    const lookup = InputFactory.fromName(source.name);
    assert.ok(lookup);
    assert.notEqual(lookup, source);
    source.name = '変更済み';
    assert.equal(lookup.name, '変更済み');
    source.update({ width: 640 });
    source.save();
    assert.equal(lookup.settings.width, 640);
    assert.equal(lookup.settings.height, 180);
    source.syncOffset = { sec: -1, nsec: -250000000 };
    assert.deepEqual(lookup.syncOffset, { sec: -1, nsec: -250000000 });
    source.muted = true;
    assert.equal(lookup.muted, true);
    lookup.release();
    assert.equal(InputFactory.fromName('変更済み'), null);
    assert.throws(() => source.name, { code: 'invalid_reference' });
    lookup.release();
    const removed = InputFactory.create('color_source_v3', 'remove', {});
    removed.remove();
    assert.equal(InputFactory.fromName('remove'), null);
    assert.throws(() => removed.name, { code: 'invalid_reference' });
    const { SceneFactory, scenes } = facade;
    const scene = SceneFactory.create('シーン 🎬');
    assert.ok(scene);
    assert.equal(SceneFactory.fromName('missing'), null);
    assert.equal(SceneFactory.fromName('シーン 🎬').name, scene.name);
    assert.equal(scenes().length, 1);
    const retained = InputFactory.create('color_source_v3', 'shutdown', { width: 128 });
    const item = scene.add(retained);
    const sibling = scene.add(retained);
    assert.equal(item.source.name, retained.name);
    assert.equal(item.scene.name, scene.name);
    assert.deepEqual(scene.getItems().map(value => value.id), [item.id, sibling.id]);
    assert.equal(scene.findItem(item.id).id, item.id);
    assert.equal(scene.findItem(sibling.id).id, sibling.id);
    assert.equal(scene.findItem(retained.name).id, item.id);
    assert.throws(() => scene.findItem(-1), { code: 'not_found' });
    assert.throws(() => scene.findItem('missing scene source'), { code: 'not_found' });
    item.position = { x: 25, y: 50 };
    item.crop = { left: 1, top: 2, right: 3, bottom: 4 };
    assert.deepEqual(item.position, { x: 25, y: 50 });
    assert.deepEqual(item.crop, { left: 1, top: 2, right: 3, bottom: 4 });
    const transform = {
      pos: { x: 30, y: 40 }, rot: 45, scale: { x: 2, y: 3 }, alignment: 5,
      boundsType: 2, boundsAlignment: 10, bounds: { x: 400, y: 300 },
    };
    item.transformInfo = transform;
    assert.deepEqual(item.transformInfo, transform);
    item.blendingMethod = 1;
    item.blendingMode = 2;
    assert.equal(item.blendingMethod, 1);
    assert.equal(item.blendingMode, 2);
    item.moveTop();
    assert.deepEqual(scene.getItems().map(value => value.id), [sibling.id, item.id]);
    item.moveBottom();
    scene.moveItem(0, 1);
    assert.deepEqual(scene.getItems().map(value => value.id), [sibling.id, item.id]);
    scene.orderItems([item.id, sibling.id]);
    assert.deepEqual(scene.getItems().map(value => value.id), [sibling.id, item.id]);
    const { resolveVideoContext } = require(path.join(directory, 'video-facade.js'));
    const { VideoFactory } = facade;
    const initial = {
      name: 'Ignored', scaleX: -1, scaleY: 2, visible: false, x: 12, y: -24, rotation: 90,
      crop: { left: 1, top: 2, right: 3, bottom: 4 }, streamVisible: false, recordingVisible: true,
      scaleFilter: 2, blendingMode: 2, blendingMethod: 1,
    };
    if (process.env.OBS_BRIDGE_SUPPLIER !== 'upstream') {
      const firstCanvas = VideoFactory.create();
      const secondCanvas = VideoFactory.create();
      const canvasSettings = {
        fpsNum: 30, fpsDen: 1, baseWidth: 320, baseHeight: 180,
        outputWidth: 320, outputHeight: 180, outputFormat: 2,
        colorspace: 2, range: 1, scaleType: 2, fpsType: 2,
      };
      firstCanvas.video = canvasSettings;
      secondCanvas.video = canvasSettings;
      const firstCanvasId = resolveVideoContext(session, firstCanvas);
      const secondCanvasId = resolveVideoContext(session, secondCanvas);
      assert.equal(item.streamVisible, true);
      assert.equal(item.recordingVisible, true);
      assert.throws(() => item.video, { code: 'invalid_reference' });
      const canvasItem = scene.add(retained, initial, firstCanvas);
      assert.ok(canvasItem);
      assert.deepEqual(canvasItem.position, { x: 12, y: -24 });
      assert.deepEqual(canvasItem.scale, { x: -1, y: 2 });
      assert.equal(canvasItem.rotation, 90);
      assert.deepEqual(canvasItem.crop, initial.crop);
      assert.equal(canvasItem.visible, false);
      assert.equal(canvasItem.streamVisible, false);
      assert.equal(canvasItem.recordingVisible, true);
      assert.equal(canvasItem.scaleFilter, 2);
      assert.equal(canvasItem.blendingMode, 2);
      assert.equal(canvasItem.blendingMethod, 1);
      assert.equal(resolveVideoContext(session, canvasItem.video), firstCanvasId);
      assert.notEqual(canvasItem.video, firstCanvas);
      const plainTransformItem = scene.add(retained, initial);
      assert.ok(plainTransformItem);
      assert.equal(plainTransformItem.streamVisible, false);
      assert.throws(() => plainTransformItem.video, { code: 'invalid_reference' });
      plainTransformItem.remove();

      canvasItem.streamVisible = true;
      canvasItem.recordingVisible = false;
      assert.equal(canvasItem.streamVisible, true);
      assert.equal(canvasItem.recordingVisible, false);
      canvasItem.streamVisible = false;
      canvasItem.recordingVisible = true;
      assert.equal(canvasItem.streamVisible, false);
      assert.equal(canvasItem.recordingVisible, true);
      canvasItem.video = secondCanvas;
      assert.equal(resolveVideoContext(session, canvasItem.video), secondCanvasId);
      assert.throws(() => { canvasItem.video = null; }, { code: 'invalid_handle' });
      const canvasItemUid = session.request('scene.items', [resolveInputSourceUid(scene.source)])
        .find(descriptor => session.request('item.get', [descriptor.id, 'id']) === canvasItem.id).id;
      for (const [value, code] of [[null, 'invalid_argument'], ['unknown-canvas', 'invalid_reference']]) {
        assert.throws(() => session.request('item.set', [canvasItemUid, 'video', value]), { code });
        assert.equal(resolveVideoContext(session, canvasItem.video), secondCanvasId);
      }
      for (const property of ['streamVisible', 'recordingVisible']) {
        assert.throws(() => session.request('item.set', [canvasItemUid, property, 1]), { code: 'invalid_argument' });
      }

      const otherScene = SceneFactory.create('canvas cleanup');
      const borrowed = otherScene.add(retained, initial, firstCanvas);
      const sameCanvas = scene.add(retained, initial, firstCanvas);
      const stale = borrowed.video;
      firstCanvas.destroy();
      for (const removedCanvasItem of [borrowed, sameCanvas]) {
        assert.throws(() => removedCanvasItem.video, { code: 'invalid_reference' });
        assert.equal(removedCanvasItem.source.name, retained.name);
      }
      assert.equal(resolveVideoContext(session, canvasItem.video), secondCanvasId);
      assert.throws(() => { canvasItem.video = stale; }, { code: 'invalid_reference' });
      assert.equal(resolveVideoContext(session, canvasItem.video), secondCanvasId);
      assert.throws(() => session.request('item.set', [canvasItemUid, 'video', firstCanvasId]), { code: 'invalid_reference' });
      const beforeInvalidAdd = scene.getItems().map(value => value.id);
      assert.throws(() => scene.add(retained, initial, stale), { code: 'invalid_reference' });
      assert.deepEqual(scene.getItems().map(value => value.id), beforeInvalidAdd);
      for (const [value, code] of [[null, 'invalid_argument'], ['unknown-canvas', 'invalid_reference']]) {
        assert.throws(() => session.request('scene.add', [resolveInputSourceUid(scene.source),
          resolveInputSourceUid(retained), initial, value]), { code });
        assert.deepEqual(scene.getItems().map(value => value.id), beforeInvalidAdd);
      }
      sameCanvas.remove();
      otherScene.release();
      assert.throws(() => borrowed.video, { code: 'invalid_reference' });
      const surviving = canvasItem.video;
      canvasItem.remove();
      assert.ok(surviving.video.baseWidth > 0);
      secondCanvas.destroy();
    } else {
      const canvas = VideoFactory.create();
      canvas.video = {
        fpsNum: 30, fpsDen: 1, baseWidth: 320, baseHeight: 180,
        outputWidth: 320, outputHeight: 180, outputFormat: 2,
        colorspace: 2, range: 1, scaleType: 2, fpsType: 2,
      };
      assert.throws(() => VideoFactory.create(), { code: 'unsupported_feature' });
      canvas.destroy();
    }

    const { TransitionFactory, Global } = facade;
    assert.equal(Global.locale, 'ja-JP');
    Global.locale = 'en-US';
    assert.equal(Global.locale, 'en-US');
    Global.locale = 'ja-JP';
    const flagsFilter = FilterFactory.create('gain_filter', 'global flags fixture');
    assert.equal(Global.getOutputFlagsFromId('gain_filter'), flagsFilter.outputFlags);
    flagsFilter.release();
    assert.equal(Global.getOutputFlagsFromId('missing_bridge_type'), 0);
    assert.ok(Number.isInteger(Global.laggedFrames) && Global.laggedFrames >= 0);
    assert.ok(Number.isInteger(Global.totalFrames) && Global.totalFrames >= 0);
    assert.equal(Global.getOutputSource(0), undefined);
    Global.setOutputSource(0, retained);
    assert.equal(Global.getOutputSource(0).name, retained.name);
    Global.setOutputSource(0, scene);
    assert.equal(Global.getOutputSource(0).name, scene.name);
    Global.setOutputSource(0, scene.source);
    assert.equal(Global.getOutputSource(0).name, scene.name);
    for (const channel of [64, 4294967295]) {
      assert.throws(() => Global.setOutputSource(channel, retained), { code: 'out_of_bounds' });
      assert.throws(() => Global.getOutputSource(channel), { code: 'out_of_bounds' });
      assert.equal(Global.getOutputSource(0).name, scene.name);
    }
    assert.throws(() => session.request('global.setOutputSource', [0, 'unknown-source']), { code: 'invalid_reference' });
    assert.equal(Global.getOutputSource(0).name, scene.name);
    Global.setOutputSource(0, null);
    assert.throws(() => Global.setOutputSource(64, retained), { code: 'out_of_bounds' });
    assert.throws(() => Global.getOutputSource(64), { code: 'out_of_bounds' });
    assert.equal(Global.getOutputSource(0), undefined);
    assert.ok(TransitionFactory.types().includes('cut_transition'));
    assert.ok(TransitionFactory.types().includes('fade_transition'));
    const cut = TransitionFactory.create('cut_transition', '切替 🎬');
    assert.equal(cut.id, 'cut_transition');
    assert.equal(cut.type, 2);
    assert.equal(cut.name, '切替 🎬');
    assert.throws(() => cut.getActiveSource(), { code: 'invalid_reference' });
    const cutLookup = TransitionFactory.fromName(cut.name);
    assert.notEqual(cutLookup, cut);
    cut.name = 'cut renamed';
    assert.equal(cutLookup.name, 'cut renamed');
    cut.update({ bridge_test: 7 });
    cut.save();
    assert.equal(cutLookup.settings.bridge_test, 7);
    assert.equal(cut.slowUncachedSettings.bridge_test, 7);
    assert.equal(typeof cut.outputFlags, 'number');
    assert.equal(typeof cut.configurable, 'boolean');
    assert.equal(cut.properties, undefined);
    cut.set(retained);
    assert.equal(cut.getActiveSource().name, retained.name);
    assert.equal(cut.start(100, scene), true);
    assert.equal(cut.getActiveSource().name, scene.name);
    cut.clear();
    assert.throws(() => cut.getActiveSource(), { code: 'invalid_reference' });
    if (TransitionFactory.types().includes('obs_stinger_transition')) {
      const stinger = TransitionFactory.createPrivate('obs_stinger_transition', 'checkable group facade', {
        track_matte_enabled: false,
      });
      try {
        const group = stinger.properties.get('track_matte_enabled');
        assert.equal(group.type, 1);
        assert.equal(group.value, false);
        assert.equal(typeof group.longDescription, 'string');
        assert.equal(cut.name, 'cut renamed');
      } finally {
        if (!session.isClosed) stinger.release();
      }
    }
    const fade = TransitionFactory.createPrivate('fade_transition', 'private facade fade');
    assert.equal(TransitionFactory.fromName(fade.name), null);
    fade.set(scene.source);
    assert.equal(fade.start(100, retained), true);
    const fadeDeadline = Date.now() + 5000;
    while (fade.getActiveSource().name !== retained.name) {
      assert.ok(Date.now() < fadeDeadline, 'Facade fade transition did not select its target');
      await delay(20);
    }
    fade.clear();
    fade.release();
    assert.throws(() => fade.name, { code: 'invalid_reference' });
    Global.setOutputSource(0, cut);
    assert.equal(Global.getOutputSource(0).id, 'cut_transition');
    cut.release();
    assert.equal(cutLookup.name, 'cut renamed');
    assert.equal(Global.getOutputSource(0).name, 'cut renamed');
    Global.setOutputSource(0, null);
    assert.equal(Global.getOutputSource(0), undefined);
    for (let attempt = 0; attempt < 20; attempt++) {
      const repeated = TransitionFactory.createPrivate('fade_transition', `transition lifecycle ${attempt}`);
      repeated.set(scene.source);
      assert.equal(repeated.start(100, retained), true);
      repeated.clear();
      assert.throws(() => repeated.getActiveSource(), { code: 'invalid_reference' });
      repeated.release();
      assert.throws(() => repeated.name, { code: 'invalid_reference' });
    }
    const removedTransition = TransitionFactory.createPrivate('cut_transition', 'remove wrapper');
    removedTransition.remove();
    assert.throws(() => removedTransition.name, { code: 'invalid_handle' });

    async function until(predicate, message) {
      const deadline = Date.now() + 5000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, message);
        await delay(20);
      }
    }
    for (const withAudio of [true, false]) {
      const variant = withAudio ? 'audio-video' : 'video-only';
      const mediaFile = path.join(directory, `playback-${variant}.mp4`);
      execFileSync(path.join(runtime, 'ffmpeg.exe'), [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=30',
        ...(withAudio ? ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'] : []),
        '-t', '2', '-c:v', 'mpeg4', ...(withAudio ? ['-c:a', 'aac'] : ['-an']), mediaFile,
      ], { timeout: 10000, windowsHide: true });
      const playback = InputFactory.create('ffmpeg_source', `media playback ${variant}`, {
        local_file: mediaFile, is_local_file: true, looping: true, restart_on_activate: false,
      });
      // ffmpeg_source only restarts a showing source, as it does in the product's active scene.
      Global.setOutputSource(0, playback);
      await until(() => playback.getDuration() > 0, `${variant}: duration not ready`);
      assert.equal(playback.getDuration(), 2000);
      playback.pause();
      await until(() => playback.getMediaState() === 4, `${variant}: did not pause`);
      playback.seek = 500;
      await until(() => Math.abs(playback.seek - 500) <= 100, `${variant}: did not seek`);
      await delay(100);
      const pausedTime = playback.seek;
      await delay(100);
      assert.equal(playback.seek, pausedTime);
      playback.play();
      await until(() => playback.getMediaState() === 1, `${variant}: did not play`);
      await until(() => playback.seek > pausedTime + 100, `${variant}: playback clock did not advance`);
      playback.stop();
      await until(() => playback.getMediaState() === 5, `${variant}: did not stop`);
      playback.restart();
      await until(() => playback.getMediaState() === 1, `${variant}: did not restart`);
      await until(() => playback.seek < pausedTime, `${variant}: restart did not rewind`);
      const restartedTime = playback.seek;
      await until(() => playback.seek > restartedTime + 100, `${variant}: restart clock did not advance`);
      Global.setOutputSource(0, null);
      playback.release();
      assert.throws(() => playback.seek, { code: 'invalid_handle' });
    }
    assert.equal(retained.getDuration(), 0);
    assert.equal(retained.getMediaState(), 0);
    retained.play();
    retained.pause();
    retained.stop();
    retained.restart();
    retained.seek = 500;
    assert.equal(retained.seek, 0);

    retained.release();
    assert.equal(item.source.name, 'shutdown');
    sibling.remove();
    item.remove();
    assert.throws(() => item.source, { code: 'invalid_handle' });
    assert.equal(InputFactory.fromName('shutdown'), null);
    scene.release();
    assert.equal(scenes().length, 0);
    assert.equal(SceneFactory.fromName('シーン 🎬'), null);
    const finalSource = InputFactory.create('color_source_v3', 'final-shutdown', {});
    host.IPC.disconnect();
    assert.throws(() => finalSource.settings, { code: 'session_closed' });
    host.IPC.disconnect();
    assert.throws(() => InputFactory.types(), { code: 'session_closed' });
    assert.equal(host.IPC.host('source-facade'), EIPCError.NORMAL_EXIT);
    assert.equal(host.facade.NodeObs.OBS_API_initAPI('ja-JP', directory, 'nair-bridge-test'), facade.EVideoCodes.Success);
    const restarted = host.facade.InputFactory.create('color_source_v3', 'fresh-owner', { width: 64 });
    assert.equal(restarted.width, 64);
    restarted.release();
    writeFileSync(path.join(directory, 'basic.ini'), '[Video]\nBaseCX=640\nBaseCY=360\nOutputCX=640\nOutputCY=360\nFPSType=1\nFPSInt=25\n[Audio]\nSampleRate=48000\nChannelSetup=Mono\nDisableAudioDucking=false\n');
    writeFileSync(path.join(directory, 'global.ini'), '[Audio]\nLowLatencyAudioBuffering=true\n');
    host.facade.NodeObs.OBS_service_resetVideoContext();
    host.facade.NodeObs.OBS_service_resetAudioContext();
    const importedContexts = activeSession.request('backend.contextInfo');
    assert.equal(importedContexts.video.baseWidth, 640);
    assert.equal(importedContexts.video.outputHeight, 360);
    assert.equal(importedContexts.video.fpsNum, 25);
    assert.deepEqual(importedContexts.audio, { samplesPerSec: 48000, speakers: 1 });
    writeFileSync(path.join(directory, 'basic.ini'), '[Video]\nBaseCX=1\nBaseCY=1\nOutputCX=1\nOutputCY=1\n');
    host.facade.NodeObs.OBS_service_resetVideoContext();
    const fallbackContexts = activeSession.request('backend.contextInfo');
    assert.ok(fallbackContexts.video.baseWidth >= 2);
    assert.equal(fallbackContexts.video.fpsNum, 30);
    const abandoned = host.facade.InputFactory.create('color_source_v3', 'abandoned-owner', { width: 32 });
    activeSession.close();
    assert.throws(() => abandoned.width, { code: 'session_closed' });
    assert.throws(() => host.IPC.connect('source-facade'), { code: 'connection_unavailable' });
    assert.equal(host.IPC.host('source-facade'), EIPCError.NORMAL_EXIT);
    assert.equal(host.facade.NodeObs.OBS_API_initAPI('ja-JP', directory, 'nair-bridge-test'), facade.EVideoCodes.Success);
    const recovered = host.facade.InputFactory.create('color_source_v3', 'recovered-owner', { width: 48 });
    assert.equal(recovered.width, 48);
    recovered.release();
    host.IPC.disconnect();
    const ownerFilename = path.join(sourceDirectory, 'runtime-owner.ts');
    const ownerModule = new Module(ownerFilename, module);
    ownerModule.filename = ownerFilename;
    ownerModule.paths = Module._nodeModulePaths(sourceDirectory);
    const ownerRequire = ownerModule.require.bind(ownerModule);
    ownerModule.require = specifier => specifier.startsWith('./')
      ? require(path.join(directory, `${specifier.slice(2)}.js`)) : ownerRequire(specifier);
    ownerModule._compile(ts.transpileModule(readFileSync(ownerFilename, 'utf8'), {
      fileName: ownerFilename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText, ownerFilename);
    const { createRuntimeOwner } = ownerModule.exports;
    const previousPath = process.env.PATH;
    process.env.PATH = previousPath.split(';').filter(entry => entry.toLowerCase() !== runtime.toLowerCase()).join(';');
    const parentPath = process.env.PATH;
    const runtimeOwner = createRuntimeOwner({
      addon: process.env.OBS_BRIDGE_ADDON,
      backend: process.env.OBS_BRIDGE_BACKEND,
      runtime,
    }, filename => require(filename), error => callbackErrors.push(error));
    try {
      assert.equal(runtimeOwner.IPC.host('validated-runtime'), EIPCError.NORMAL_EXIT);
      assert.equal(process.env.PATH, parentPath);
      const api = runtimeOwner.facade;
      assert.equal(api.NodeObs.OBS_API_initAPI('ja-JP', directory, 'nair-bridge-test'), api.EVideoCodes.Success);
      assert.equal(api.EDeinterlaceMode.Disable, 0);
      const created = api.createSources([{ type: 'color_source_v3', name: 'helper-source', settings: { width: 96, height: 48 } }]);
      assert.equal(created.length, 1);
      assert.deepEqual(api.getSourcesSize(['helper-source', 'absent']), [{
        name: 'helper-source', width: 96, height: 48, outputFlags: created[0].outputFlags,
      }]);
      const helperScene = api.SceneFactory.create('helper-scene');
      const helperInitial = { ...initial, name: 'helper-source' };
      if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream') {
        assert.throws(() => api.addItems(helperScene, [helperInitial]), { code: 'unsupported_feature' });
        helperInitial.streamVisible = true;
        helperInitial.recordingVisible = true;
      }
      const helperItems = api.addItems(helperScene, [helperInitial]);
      assert.equal(helperItems.length, 1);
      assert.equal(helperItems[0].source.name, 'helper-source');
      helperItems[0].remove();
      helperScene.release();
      created[0].release();
    } finally {
      runtimeOwner.IPC.disconnect();
      process.env.PATH = previousPath;
    }
    assert.deepEqual(callbackErrors, []);
  } finally {
    activeSession?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  }
});
