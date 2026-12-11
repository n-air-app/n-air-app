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
  const directory = path.resolve(__dirname, '..', '..', '..', 'app', 'obs');
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const filename = path.join(directory, `${name}.ts`);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const loaded = new Module(filename, module);
    loaded.filename = filename;
    loaded.paths = Module._nodeModulePaths(directory);
    const originalRequire = loaded.require.bind(loaded);
    loaded.require = specifier => specifier.startsWith('./') ? load(specifier.slice(2)) : originalRequire(specifier);
    modules.set(name, loaded);
    loaded._compile(compiled.outputText, filename);
    return loaded.exports;
  }
  return { ...load('bridge-session'), ...load('native-transport'), ...load('source-facade') };
}

async function until(predicate, message = 'Source callback was not delivered') {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await delay(20);
  }
}

test('source callbacks preserve OSN batch shape, dimensions and cancellation over real libobs', async () => {
  const directory = path.join(__dirname, `.source-events-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const { BridgeSession, NativeBridgeTransport, createSourceFacade, SourceCallbacksFacade } = loadFacades();
  const errors = [];
  const session = new BridgeSession('source-events-integration',
    new NativeBridgeTransport(addon, process.env.OBS_BRIDGE_BACKEND, [], 10000), error => errors.push(error));
  try {
    assert.equal(session.request('backend.init', ['ja-JP', directory, runtime]), 0);
    // libobs applies video-source updates during video ticks, not in obs_source_update.
    assert.equal(session.request('backend.resetVideo', [{
      graphicsModule: 'libobs-d3d11', fpsNum: 30, fpsDen: 1,
      baseWidth: 320, baseHeight: 180, outputWidth: 320, outputHeight: 180,
    }]), 0);
    const { InputFactory } = createSourceFacade(session);
    const first = InputFactory.create('color_source_v3', 'first', { width: 320, height: 180 });
    const second = InputFactory.create('color_source_v3', 'second', { width: 320, height: 180 });
    const callbacks = new SourceCallbacksFacade(session);
    const batches = [];
    assert.equal(callbacks.RegisterSourceCallback(batch => {
      assert.ok(['first', 'renamed'].includes(first.name));
      assert.ok(first.width > 0);
      batches.push(batch);
    }), true);
    await until(() => batches.length > 0);
    assert.equal(batches[0].length, 2);
    for (const info of batches[0]) {
      assert.deepEqual(Object.keys(info).sort(), ['flags', 'height', 'name', 'width']);
      assert.equal(info.width, 320);
      assert.equal(info.height, 180);
      assert.ok(info.flags & 1);
    }
    await delay(150);
    const stable = batches.length;
    first.name = 'renamed';
    first.muted = true;
    await delay(150);
    assert.equal(batches.length, stable, 'Rename/mute alone are not OSN dimension events');
    first.update({ width: 640, height: 360 });
    first.save();
    await until(() => first.width === 640 && first.height === 360, 'Video tick did not apply source dimensions');
    await until(() => batches.some(batch => batch.some(info => info.name === 'renamed' && info.width === 640 && info.height === 360)));
    assert.equal(callbacks.RemoveSourceCallback(), undefined);
    const removed = batches.length;
    first.update({ width: 1280 });
    first.save();
    await until(() => first.width === 1280, 'Video tick did not apply unsubscribed source dimensions');
    await delay(150);
    assert.equal(batches.length, removed);
    const replacement = [];
    assert.equal(callbacks.RegisterSourceCallback(batch => replacement.push(batch)), true);
    await until(() => replacement.some(batch => batch.some(info => info.width === 1280)));
    assert.equal(batches.length, removed);
    assert.equal(callbacks.RemoveSourceCallback(), undefined);
    first.release();
    second.release();
    assert.throws(() => first.width, { code: 'invalid_handle' });
    await delay(150);
    assert.deepEqual(errors, []);
  } finally {
    session.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
