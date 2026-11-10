const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { rm } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { execFileSync, spawn } = require('node:child_process');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

test('protocol input arrival has no fixed polling latency before OBS initialization', () => {
  const connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
  let sequence = 0;
  const request = (args = []) => {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'protocol-latency', sequence: current,
      operation: 'test.unknown', args,
    }), 10000));
    assert.equal(reply.sequence, current);
    assert.equal(reply.ok, false);
  };
  try {
    // Exclude process/DLL startup, exercise multiple bounded reader slots.
    request(['x'.repeat(256 * 1024)]);
    const samples = [];
    for (let i = 0; i < 100; i++) {
      const start = performance.now();
      request();
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(`protocol RTT: median=${samples[50].toFixed(2)}ms p95=${samples[95].toFixed(2)}ms`);
    // A regression gate for the old 10ms polling, not an OSN parity budget.
    assert.ok(samples[50] < 5, `Unexpected fixed receive latency: ${samples[50]}ms`);
  } finally { connection.close(); }
});

test('invalid JSON exits naturally with the pipe writer still open', { timeout: 10000 }, async () => {
  const child = spawn(process.env.OBS_BRIDGE_BACKEND, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdout.resume();
  let timer;
  try {
    const exited = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
      timer = setTimeout(() => reject(new Error('Input reader failed to terminate naturally')), 5000);
    });
    child.stdin.on('error', () => {}); // backend deliberately closes its input
    const frame = Buffer.alloc(9);
    frame.writeUInt32LE(1, 0);
    frame.writeUInt32LE(1, 4);
    frame[8] = 123; // '{', keep stdin open to exercise cancellation of ReadFile
    child.stdin.write(frame);
    const result = await exited;
    assert.equal(result.signal, null);
    assert.notEqual(result.code, 0);
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test('real libobs input lifecycle uses framed synchronous transport', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nair-libobs-'));
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n[Video]\nBaseCX=640\nBaseCY=360\nOutputCX=320\nOutputCY=180\nFPSType=2\nFPSNum=30000\nFPSDen=1001\n');
  const connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
  let sequence = 0;
  function request(operation, args = []) {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'real-libobs-test', sequence: current, operation, args,
    }), 10000));
    assert.equal(reply.version, 1);
    assert.equal(reply.session, 'real-libobs-test');
    assert.equal(reply.sequence, current);
    if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
    return reply.value;
  }
  try {
    assert.equal(request('backend.init', ['ja-JP', directory, runtime]), 0);
    const types = request('source.types');
    assert.ok(types.includes('color_source_v3'));
    const source = request('source.create', ['color_source_v3', '生成ソース 🎨', { width: 320, height: 180, color: 0xff112233 }]);
    assert.equal(source.kind, 'input');
    assert.deepEqual(request('source.fromName', ['生成ソース 🎨']), source);
    assert.equal(request('source.get', [source.id, 'name']), '生成ソース 🎨');
    assert.equal(request('source.get', [source.id, 'width']), 320);
    assert.equal(request('source.get', [source.id, 'height']), 180);
    request('source.update', [source.id, { width: 640, color: 0xff445566 }]);
    request('source.save', [source.id]);
    assert.equal(request('source.get', [source.id, 'settings']).width, 640);
    assert.equal(request('source.get', [source.id, 'settings']).height, 180);
    request('source.set', [source.id, 'name', '名前変更']);
    assert.equal(request('source.fromName', ['生成ソース 🎨']), null);
    assert.deepEqual(request('source.fromName', ['名前変更']), source);
    request('source.set', [source.id, 'muted', true]);
    assert.equal(request('source.get', [source.id, 'muted']), true);
    assert.throws(() => request('source.get', [source.id, 'unknown']), { code: 'unsupported_property' });
    assert.equal(request('source.get', [source.id, 'name']), '名前変更');
    const initializedAudioFilter = request('filter.create', ['gain_filter', '初期化済み音声', {}]);
    assert.equal(initializedAudioFilter.kind, 'filter');
    const gainProperties = request('source.properties', [initializedAudioFilter.id]);
    const gainDb = gainProperties.find(property => property.name === 'db');
    assert.equal(gainDb.type, 3);
    assert.equal(gainDb.value, 0);
    assert.equal(gainDb.details.step, 0.1);
    assert.equal(typeof request('source.propertyModified', [initializedAudioFilter.id, 'db', { db: 3 }]), 'boolean');
    assert.throws(() => request('source.propertyModified', [initializedAudioFilter.id, 'missing', {}]), { code: 'invalid_property' });
    assert.throws(() => request('source.propertyModified', [initializedAudioFilter.id, 'db', []]), { code: 'invalid_argument' });
    const colorProperties = request('source.properties', [source.id]);
    assert.equal(colorProperties.find(property => property.name === 'width').value, 640);
    assert.equal(colorProperties.find(property => property.name === 'height').value, 180);
    assert.equal(colorProperties.find(property => property.name === 'color').type, 7);
    assert.equal(typeof request('source.propertyModified', [source.id, 'width', null]), 'boolean');
    assert.throws(() => request('source.propertyClicked', [source.id, 'missing']), { code: 'invalid_property' });
    request('source.release', [initializedAudioFilter.id]);
    assert.throws(() => request('source.properties', [initializedAudioFilter.id]), { code: 'invalid_reference' });
    if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream') {
      const initial = request('backend.contextInfo').video;
      assert.equal(initial.baseWidth, 640);
      assert.equal(initial.baseHeight, 360);
      assert.equal(initial.outputWidth, 320);
      assert.equal(initial.outputHeight, 180);
      assert.equal(initial.fpsNum, 30000);
      assert.equal(initial.fpsDen, 1001);
      assert.equal(initial.fpsType, 2);
      const canvas = request('video.create');
      assert.deepEqual(request('video.get', [canvas.id, 'video']), initial);
      request('video.destroy', [canvas.id]);
      const videoFilter = request('filter.create', ['color_filter_v2', '初期化済み映像', {}]);
      request('source.release', [videoFilter.id]);
      const monitor = request('source.create', ['monitor_capture', '方式設定のみ', { monitor_id: 'DUMMY' }]);
      assert.equal(request('source.get', [monitor.id, 'showing']), false);
      const properties = request('source.properties', [monitor.id]);
      const method = properties.find(property => property.name === 'method');
      assert.ok(method, 'Modern DXGI/WGC implementation must be registered at startup');
      assert.equal(method.value, 0);
      assert.deepEqual(method.details.items.map(item => item.value), [0, 1, 2]);
      assert.ok(properties.some(property => property.name === 'monitor_id'));
      for (const value of [1, 2, 0]) {
        request('source.update', [monitor.id, { method: value }]);
        assert.equal(request('source.get', [monitor.id, 'settings']).method, value);
        assert.equal(request('source.get', [monitor.id, 'showing']), false);
      }
      request('source.update', [monitor.id, { monitor: 0, monitor_id: 'explicit-missing-id', method: 2 }]);
      assert.equal(request('source.get', [monitor.id, 'settings']).monitor_id, 'explicit-missing-id');
      request('source.update', [monitor.id, { monitor: -1 }]);
      assert.equal(request('source.get', [monitor.id, 'settings']).monitor_id, 'DUMMY');
      assert.equal(request('source.get', [monitor.id, 'settings']).method, 2);
      request('source.release', [monitor.id]);
      const legacy = request('source.createPrivate', ['monitor_capture', '無効な旧画面番号', { monitor: 2147483647 }]);
      assert.equal(request('source.get', [legacy.id, 'settings']).monitor_id, 'DUMMY');
      assert.equal(request('source.properties', [legacy.id]).find(property => property.name === 'method').value, 0);
      request('source.release', [legacy.id]);
    } else {
      assert.throws(() => request('filter.create', ['color_filter_v2', '映像未初期化', {}]), { code: 'not_initialized' });
    }
    assert.throws(() => request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 7 }]), { code: 'invalid_argument' });
    assert.equal(request('backend.resetAudio', [{ samplesPerSec: 48000, speakers: 2 }]), true);
    assert.equal(request('backend.resetVideo', [{
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    }]), 0);
    assert.ok(request('transition.types').includes('cut_transition'));
    assert.ok(request('transition.types').includes('fade_transition'));
    const transition = request('transition.create', ['cut_transition', '切替', {}]);
    assert.equal(transition.kind, 'transition');
    assert.deepEqual(request('transition.fromName', ['切替']), transition);
    assert.equal(request('transition.fromName', ['生成ソース 🎨']), null);
    assert.equal(request('transition.getActiveSource', [transition.id]), null);
    request('transition.set', [transition.id, source.id]);
    assert.deepEqual(request('transition.getActiveSource', [transition.id]), source);
    const target = request('source.create', ['color_source_v3', '切替先', { width: 320, height: 180 }]);
    assert.equal(request('transition.start', [transition.id, 300, target.id]), true);
    assert.deepEqual(request('transition.getActiveSource', [transition.id]), target);
    assert.throws(() => request('transition.start', [transition.id, -1, source.id]), { code: 'invalid_argument' });
    assert.throws(() => request('transition.set', [transition.id, transition.id]), { code: 'invalid_argument' });
    assert.throws(() => request('transition.clear', [source.id]), { code: 'invalid_argument' });
    request('transition.clear', [transition.id]);
    assert.equal(request('transition.getActiveSource', [transition.id]), null);
    const privateTransition = request('transition.createPrivate', ['fade_transition', 'private fade', {}]);
    assert.equal(privateTransition.kind, 'transition');
    assert.equal(request('transition.fromName', ['private fade']), null);
    request('transition.set', [privateTransition.id, source.id]);
    assert.equal(request('transition.start', [privateTransition.id, 100, target.id]), true);
    const transitionDeadline = Date.now() + 5000;
    while (request('transition.getActiveSource', [privateTransition.id])?.id !== target.id) {
      assert.ok(Date.now() < transitionDeadline, 'Fade transition did not complete');
      await delay(20);
    }
    request('source.release', [target.id]);
    assert.equal(request('source.get', [target.id, 'name']), '切替先');
    request('transition.clear', [privateTransition.id]);
    assert.throws(() => request('source.get', [target.id, 'name']), { code: 'invalid_reference' });
    request('source.release', [privateTransition.id]);
    const holder = request('transition.create', ['cut_transition', 'transition holder', {}]);
    request('transition.set', [holder.id, transition.id]);
    request('source.release', [transition.id]);
    assert.deepEqual(request('transition.fromName', ['切替']), transition);
    request('transition.set', [transition.id, source.id]);
    assert.deepEqual(request('transition.getActiveSource', [holder.id]), transition);
    request('transition.clear', [holder.id]);
    assert.equal(request('transition.getActiveSource', [holder.id]), null);
    const nestedClearDeadline = Date.now() + 5000;
    for (;;) {
      try {
        request('transition.getActiveSource', [transition.id]);
      } catch (error) {
        assert.equal(error.code, 'invalid_reference');
        break;
      }
      assert.ok(Date.now() < nestedClearDeadline, 'Cleared nested transition retained its source reference');
      await delay(20);
    }
    assert.equal(request('source.get', [source.id, 'name']), '名前変更');
    request('source.release', [holder.id]);
    const unheld = request('transition.createPrivate', ['cut_transition', 'unheld transition', {}]);
    request('source.release', [unheld.id]);
    assert.throws(() => request('transition.clear', [unheld.id]), { code: 'invalid_reference' });
    const pcm = Buffer.alloc(44 + 48000 * 2 * 4);
    pcm.write('RIFF');
    pcm.writeUInt32LE(pcm.length - 8, 4);
    pcm.write('WAVEfmt ', 8);
    pcm.writeUInt32LE(16, 16);
    pcm.writeUInt16LE(1, 20);
    pcm.writeUInt16LE(2, 22);
    pcm.writeUInt32LE(48000, 24);
    pcm.writeUInt32LE(192000, 28);
    pcm.writeUInt16LE(4, 32);
    pcm.writeUInt16LE(16, 34);
    pcm.write('data', 36);
    pcm.writeUInt32LE(pcm.length - 44, 40);
    const wavPath = path.join(directory, 'generated.wav');
    writeFileSync(wavPath, pcm);
    const mediaPath = path.join(directory, 'generated.mp4');
    execFileSync(path.join(runtime, 'ffmpeg.exe'), [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=30',
      '-i', wavPath, '-t', '2', '-c:v', 'mpeg4', '-c:a', 'aac', mediaPath,
    ], { timeout: 10000, windowsHide: true });
    const media = request('source.create', ['ffmpeg_source', '再生試験', {
      local_file: mediaPath, is_local_file: true, looping: true, restart_on_activate: false,
    }]);
    async function waitState(state) {
      const deadline = Date.now() + 5000;
      while (request('source.mediaGet', [media.id, 'state']) !== state) {
        assert.ok(Date.now() < deadline, `Media did not reach state ${state}`);
        await delay(20);
      }
    }
    await waitState(1);
    const openDeadline = Date.now() + 5000;
    while (request('source.mediaGet', [media.id, 'duration']) === 0) {
      assert.ok(Date.now() < openDeadline, 'Media duration was not loaded');
      await delay(20);
    }
    assert.equal(request('source.mediaGet', [media.id, 'duration']), 2000);
    assert.equal(request('source.mediaControl', [media.id, 'pause']), null);
    await waitState(4);
    assert.equal(typeof request('source.mediaSetTime', [media.id, 500]), 'number');
    const seekDeadline = Date.now() + 5000;
    while (Math.abs(request('source.mediaGet', [media.id, 'time']) - 500) > 100) {
      assert.ok(Date.now() < seekDeadline, 'Media seek did not settle');
      await delay(20);
    }
    await delay(100);
    const pausedTime = request('source.mediaGet', [media.id, 'time']);
    await delay(100);
    assert.equal(request('source.mediaGet', [media.id, 'time']), pausedTime);
    request('source.mediaControl', [media.id, 'play']);
    await waitState(1);
    request('source.mediaControl', [media.id, 'stop']);
    await waitState(5);
    request('source.mediaControl', [media.id, 'restart']);
    await waitState(1);
    assert.throws(() => request('source.mediaControl', [media.id, 'unknown']), { code: 'invalid_argument' });
    assert.throws(() => request('source.mediaSetTime', [media.id, 1.5]), { code: 'invalid_argument' });
    assert.throws(() => request('source.mediaSetTime', [media.id, Number.MAX_SAFE_INTEGER + 1]), { code: 'invalid_argument' });
    request('source.release', [media.id]);
    assert.throws(() => request('source.mediaGet', [media.id, 'time']), { code: 'invalid_reference' });
    const audioSource = request('source.create', ['wasapi_input_capture', '音声入力', { device_id: 'nair-test-no-device' }]);
    const fader = request('fader.create', [0]);
    assert.equal(fader.kind, 'fader');
    request('fader.set', [fader.id, 'mul', 0]);
    assert.equal(request('fader.get', [fader.id, 'db']), '-Infinity');
    request('fader.set', [fader.id, 'db', '-Infinity']);
    assert.equal(request('fader.get', [fader.id, 'mul']), 0);
    request('fader.attach', [fader.id, audioSource.id]);
    request('fader.set', [fader.id, 'mul', 0.5]);
    assert.ok(Math.abs(request('source.get', [audioSource.id, 'volume']) - 0.5) < 1e-6);
    request('source.set', [audioSource.id, 'volume', 0.25]);
    assert.ok(Math.abs(request('fader.get', [fader.id, 'mul']) - 0.25) < 1e-6);
    request('fader.detach', [fader.id]);
    request('fader.set', [fader.id, 'mul', 0.75]);
    assert.equal(request('source.get', [audioSource.id, 'volume']), 0.25);
    request('fader.destroy', [fader.id]);
    assert.throws(() => request('fader.get', [fader.id, 'mul']), { code: 'invalid_reference' });
    const filter = request('filter.create', ['gain_filter', '音量補正', { db: 2 }]);
    const secondFilter = request('filter.create', ['gain_filter', '音量補正2', {}]);
    assert.equal(filter.kind, 'filter');
    assert.deepEqual(request('source.filters', [audioSource.id]), []);
    assert.equal(request('source.findFilter', [audioSource.id, 'missing']), null);
    request('source.addFilter', [audioSource.id, filter.id]);
    request('source.addFilter', [audioSource.id, secondFilter.id]);
    assert.deepEqual(request('source.findFilter', [audioSource.id, '音量補正']), filter);
    assert.deepEqual(request('source.filters', [audioSource.id]), [filter, secondFilter]);
    request('source.setFilterOrder', [audioSource.id, secondFilter.id, 0]);
    assert.deepEqual(request('source.filters', [audioSource.id]), [secondFilter, filter]);
    request('source.update', [filter.id, { db: 5 }]);
    assert.equal(request('source.get', [filter.id, 'settings']).db, 5);
    request('source.removeFilter', [audioSource.id, secondFilter.id]);
    assert.deepEqual(request('source.filters', [audioSource.id]), [filter]);
    assert.equal(request('source.get', [secondFilter.id, 'name']), '音量補正2');
    request('source.release', [secondFilter.id]);
    request('source.release', [audioSource.id]);
    const videoSettings = {
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    };
    assert.equal(request('backend.resetVideo', [videoSettings]), 0);
    assert.throws(() => request('backend.resetVideo', [{ ...videoSettings, fpsDen: 0 }]), { code: 'invalid_argument' });
    assert.equal(request('backend.resetVideo', [{ ...videoSettings, baseWidth: 640, outputWidth: 640 }]), 0);
    assert.equal(request('backend.resetVideo', [videoSettings]), 0);
    const videoFilter = request('filter.create', ['color_filter_v2', '色補正', { brightness: 0.2 }]);
    request('source.addFilter', [source.id, videoFilter.id]);
    assert.deepEqual(request('source.filters', [source.id]), [videoFilter]);
    assert.equal(request('source.get', [videoFilter.id, 'settings']).brightness, 0.2);
    request('source.release', [videoFilter.id]);
    assert.deepEqual(request('source.filters', [source.id]), [videoFilter]);
    request('source.removeFilter', [source.id, videoFilter.id]);
    assert.throws(() => request('source.get', [videoFilter.id, 'name']), { code: 'invalid_reference' });
    request('source.remove', [source.id]);
    assert.equal(request('source.fromName', ['名前変更']), null);
    assert.throws(() => request('source.get', [source.id, 'name']), { code: 'invalid_reference' });
    const second = request('source.create', ['color_source_v3', 'release-test', {}]);
    assert.notEqual(second.id, source.id);
    request('source.release', [second.id]);
    assert.equal(request('source.fromName', ['release-test']), null);
    const scene = request('scene.create', ['scene']);
    assert.equal(scene.kind, 'scene');
    assert.deepEqual(request('scene.fromName', ['scene']), scene);
    assert.deepEqual(request('scene.list'), [scene]);
    const child = request('source.create', ['color_source_v3', 'scene-child', { width: 100 }]);
    const item = request('scene.add', [scene.id, child.id]);
    assert.deepEqual(request('scene.items', [scene.id]), [item]);
    request('item.set', [item.id, 'position', { x: 10, y: 20 }]);
    assert.deepEqual(request('item.get', [item.id, 'position']), { x: 10, y: 20 });
    const properties = {
      scale: { x: 1.5, y: 2 }, rotation: 45, alignment: 5,
      bounds: { x: 200, y: 100 }, boundsType: 2, boundsAlignment: 10,
      crop: { left: 1, top: 2, right: 3, bottom: 4 }, scaleFilter: 1,
      selected: true, locked: true, visible: false, blendingMethod: 1, blendingMode: 2,
      transformInfo: {
        pos: { x: 30, y: 40 }, rot: 90, scale: { x: 2, y: 3 }, alignment: 5,
        boundsType: 2, boundsAlignment: 10, bounds: { x: 300, y: 200 },
      },
    };
    for (const [property, value] of Object.entries(properties)) {
      request('item.set', [item.id, property, value]);
      assert.deepEqual(request('item.get', [item.id, property]), value);
    }
    const sibling = request('scene.add', [scene.id, child.id]);
    const order = () => request('scene.items', [scene.id]).map(value => value.id);
    assert.deepEqual(order(), [item.id, sibling.id]);
    request('item.move', [item.id, 'top']);
    assert.deepEqual(order(), [sibling.id, item.id]);
    request('item.move', [item.id, 'bottom']);
    assert.deepEqual(order(), [item.id, sibling.id]);
    request('scene.moveItem', [scene.id, 0, 1]);
    assert.deepEqual(order(), [sibling.id, item.id]);
    request('scene.orderItems', [scene.id, [
      request('item.get', [item.id, 'id']), request('item.get', [sibling.id, 'id']),
    ]]);
    assert.deepEqual(order(), [sibling.id, item.id]);
    assert.throws(() => request('scene.orderItems', [scene.id, [999]]), { code: 'invalid_argument' });
    assert.deepEqual(order(), [sibling.id, item.id]);
    request('item.remove', [sibling.id]);
    request('source.release', [child.id]);
    assert.equal(request('source.get', [child.id, 'name']), 'scene-child');
    assert.deepEqual(request('item.get', [item.id, 'source']), child);
    request('item.remove', [item.id]);
    assert.throws(() => request('source.get', [child.id, 'name']), { code: 'invalid_reference' });
    assert.throws(() => request('item.get', [item.id, 'source']), { code: 'invalid_reference' });
    const finalChild = request('source.create', ['color_source_v3', 'scene-release-child', {}]);
    const finalItem = request('scene.add', [scene.id, finalChild.id]);
    request('scene.release', [scene.id]);
    assert.equal(request('scene.fromName', ['scene']), null);
    assert.throws(() => request('item.get', [finalItem.id, 'source']), { code: 'invalid_reference' });
    assert.equal(request('source.get', [finalChild.id, 'name']), 'scene-release-child');
    const sourceScene = request('scene.create', ['source-release-scene']);
    const sourceSceneItem = request('scene.add', [sourceScene.id, finalChild.id]);
    request('source.release', [sourceScene.id]);
    assert.throws(() => request('item.get', [sourceSceneItem.id, 'source']), { code: 'invalid_reference' });
    assert.deepEqual(request('scene.list'), []);
    if (process.env.OBS_BRIDGE_SUPPLIER === 'upstream') {
      const fontFile = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'arial.ttf');
      const fontCopy = path.join(directory, '日本語フォント.ttf');
      require('node:fs').copyFileSync(fontFile, fontCopy);
      const text = request('source.create', ['text_gdiplus', 'custom-font-update', {
        text: 'Private font compatibility', custom_font: 'pending-library-font.ttf',
        font: { face: 'Arial', size: 36, flags: 0 },
      }]);
      assert.equal(request('source.get', [text.id, 'settings']).custom_font, 'pending-library-font.ttf');
      request('source.update', [text.id, { custom_font: fontCopy }]);
      let settings = request('source.get', [text.id, 'settings']);
      assert.equal(settings.custom_font, fontCopy);
      assert.equal(settings.font.size, 36);
      request('source.properties', [text.id]);
      assert.equal(request('source.get', [text.id, 'settings']).font.size, 36);
      const badFile = path.join(directory, 'invalid.ttf');
      writeFileSync(badFile, 'not a font');
      for (const custom_font of [badFile, path.join(directory, 'missing.ttf')]) {
        assert.throws(() => request('source.update', [text.id, { custom_font }]), { code: 'font_load_failed' });
        assert.equal(request('source.get', [text.id, 'settings']).custom_font, fontCopy);
      }
      assert.throws(() => request('source.update', [text.id, { custom_font: true }]), { code: 'invalid_argument' });
      const duplicate = request('source.createPrivate', ['text_gdiplus_v3', 'custom-font-shared', {
        text: 'Shared registration', custom_font: fontCopy, font: { face: 'Arial', size: 36, flags: 0 },
      }]);
      request('source.release', [duplicate.id]);
      request('source.update', [text.id, { custom_font: null }]);
      settings = request('source.get', [text.id, 'settings']);
      assert.equal(settings.font.size, 36);
      request('source.release', [text.id]);
    }
    const shutdownScene = request('scene.create', ['shutdown-scene']);
    const shutdownText = request('source.create', ['text_gdiplus', 'shutdown-text', {
      text: '終了時のテキスト参照', font: { face: 'Arial', size: 36, flags: 0 },
    }]);
    request('scene.add', [shutdownScene.id, shutdownText.id]);
    request('global.setOutputSource', [0, shutdownScene.id]);
    request('global.setOutputSource', [63, shutdownText.id]);
    const textDeadline = Date.now() + 5000;
    while (request('source.get', [shutdownText.id, 'width']) === 0) {
      assert.ok(Date.now() < textDeadline, 'Text source did not render before shutdown');
      await delay(20);
    }
    request('source.properties', [shutdownText.id]);
    request('backend.destroy');
    assert.throws(() => request('source.get', [source.id, 'name']), { code: 'not_initialized' });
    assert.throws(() => request('backend.init', ['ja-JP', directory, runtime]), { code: 'restart_required' });
    assert.throws(() => request('scene.create', ['restarted']), { code: 'not_initialized' });
    request('backend.destroy');
  } finally {
    connection.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  }
});
