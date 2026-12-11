const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const addon = require(process.env.NAIR_WINDOWS_ADDON);
const fixture = require(process.env.NAIR_WINDOWS_TEST_ADDON);
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const binding = (callback, eventType = 'registerKeydown', key = 'KeyA') => ({
  key, eventType, modifiers: { ctrl: true, alt: false, shift: false, meta: false }, callback,
});

test('Windows production API lifecycle and validation', () => {
  for (const name of ['startHook', 'stopHook', 'registerCallback', 'unregisterCallback',
    'unregisterAllCallbacks', 'getScreenPixel', 'getCursorScreenPoint',
    'startColorPicker', 'stopColorPicker']) {
    assert.equal(typeof addon[name], 'function', name);
  }
  assert.equal(addon.testStep, undefined, 'synthetic input is not a product API');
  assert.equal(addon.stopHook(), false);
  assert.equal(addon.startHook(), true);
  assert.equal(addon.startHook(), false);
  assert.equal(addon.registerCallback(binding(() => {})), true);
  assert.equal(addon.registerCallback(binding(() => {})), false);
  assert.equal(addon.registerCallback(binding(() => {}, 'registerKeyup')), true);
  assert.equal(addon.unregisterCallback(binding(undefined)), true);
  assert.equal(addon.unregisterCallback(binding(undefined)), false);
  addon.unregisterAllCallbacks();
  assert.equal(addon.stopHook(), true);
  assert.equal(addon.stopHook(), false);
  assert.equal(addon.startHook(), true);
  assert.equal(addon.stopHook(), true);
  for (const value of [undefined, null, 1, {}, binding(() => {}, 'bad'),
    binding(() => {}, 'registerKeydown', 'unknown'), binding(undefined),
    { ...binding(() => {}), modifiers: { ctrl: 'yes' } }]) {
    assert.throws(() => addon.registerCallback(value));
  }
  assert.throws(() => addon.unregisterCallback({}));
  for (const value of [NaN, Infinity, 0.5, '0', 2147483648, -2147483649]) {
    assert.throws(() => addon.getScreenPixel(value, 0), /int32/);
  }
  assert.throws(() => addon.getScreenPixel(), /Missing/);
  assert.throws(() => addon.getScreenPixel(-2147483648, -2147483648), /unavailable/,
    'negative int32 coordinates must reach GetPixel rather than unsigned validation');
  const point = addon.getCursorScreenPoint();
  assert.equal(Number.isInteger(point.x), true);
  assert.equal(Number.isInteger(point.y), true);
});

test('Synthetic TSFN delivery, queued guards and restart', async () => {
  const events = [];
  fixture.testStep([]);
  fixture.registerCallback(binding(() => events.push('down')));
  fixture.registerCallback(binding(() => events.push('up'), 'registerKeyup'));
  fixture.startHook();
  fixture.testStep([]);
  fixture.testStep(['ControlRight', 'KeyA']);
  fixture.testStep(['ControlRight', 'KeyA']);
  await tick();
  assert.deepEqual(events, ['down']);
  fixture.testStep(['ControlRight', 'ShiftLeft', 'KeyA']);
  await tick();
  assert.deepEqual(events, ['down']);
  fixture.testStep(['ShiftLeft', 'KeyA']);
  await tick();
  assert.deepEqual(events, ['down', 'up']);
  fixture.testStep([]);
  fixture.testStep(['ControlLeft', 'KeyA']);
  fixture.stopHook();
  fixture.startHook();
  await tick();
  assert.deepEqual(events, ['down', 'up'], 'old generation queued callback is ignored');
  fixture.testStep([]);
  fixture.testStep(['ControlLeft', 'KeyA']);
  fixture.unregisterCallback(binding(undefined));
  await tick();
  assert.deepEqual(events, ['down', 'up'], 'unregistered queued callback is ignored');
  fixture.testStep([]);
  fixture.unregisterAllCallbacks();
  await tick();
  assert.deepEqual(events, ['down', 'up'], 'clear also invalidates queued keyup');
  fixture.registerCallback(binding(() => events.push('new')));
  fixture.testStep([]);
  fixture.testStep(['ControlLeft', 'KeyA']);
  await tick();
  assert.deepEqual(events, ['down', 'up', 'new']);
  fixture.stopHook();
  fixture.unregisterAllCallbacks();
});

test('F24 independent down/up callbacks with all modifiers false', async () => {
  const events = [];
  const modifiers = { alt: false, ctrl: false, shift: false, meta: false };
  const down = { key: 'F24', eventType: 'registerKeydown', modifiers, callback: () => events.push('down') };
  const up = { key: 'F24', eventType: 'registerKeyup', modifiers, callback: () => events.push('up') };
  fixture.stopHook();
  fixture.unregisterAllCallbacks();
  fixture.testStep([]);
  assert.equal(fixture.registerCallback(down), true);
  assert.equal(fixture.registerCallback(up), true);
  fixture.startHook();
  // No intervening idle poll: registration/start establish the baseline synchronously.
  fixture.testStep(['F24']);
  await tick();
  fixture.testStep([]);
  await tick();
  assert.deepEqual(events, ['down', 'up']);
  // Registering an up edge while the hook is already running must not miss
  // an immediate press before the next scheduled poll.
  fixture.unregisterAllCallbacks();
  assert.equal(fixture.registerCallback(down), true);
  assert.equal(fixture.registerCallback(up), true);
  fixture.testStep(['F24']);
  await tick();
  fixture.testStep([]);
  await tick();
  assert.deepEqual(events, ['down', 'up', 'down', 'up']);
  fixture.stopHook();
  fixture.unregisterAllCallbacks();
});

test('Idle running hook does not prevent Node environment cleanup', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const addon = require(process.env.NAIR_WINDOWS_TEST_ADDON);
    addon.registerCallback({ key: 'KeyA', eventType: 'registerKeydown', modifiers: {}, callback() {} });
    addon.startHook();
  `], { env: process.env, timeout: 5000, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('Worker environment termination joins the polling thread', async () => {
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const addon = require(process.env.NAIR_WINDOWS_TEST_ADDON);
    addon.registerCallback({ key: 'KeyB', eventType: 'registerKeydown', modifiers: {}, callback() {} });
    addon.startHook();
    addon.testStep([]);
    addon.testStep(['KeyB']);
    parentPort.postMessage('ready');
    setInterval(() => {}, 1000);
  `, { eval: true });
  await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  assert.equal(await worker.terminate(), 1);
});

test('Color picker validates without installing desktop hooks', () => {
  assert.equal(addon.testColorPickerStep, undefined);
  assert.equal(addon.stopColorPicker(), false);
  for (const value of [undefined, null, {}, 1, 'callback']) {
    assert.throws(() => addon.startColorPicker(value), /callback/);
  }
});

test('Synthetic picker terminal events, duplicate start and immediate callback retry', async () => {
  const events = [];
  let resolveFirst;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  assert.equal(fixture.startColorPicker(event => {
    events.push(event);
    // The old native worker, preview and hooks must already be gone here.
    assert.equal(fixture.startColorPicker(next => events.push(next)), true);
    fixture.stopColorPicker();
    resolveFirst();
  }), true);
  assert.throws(() => fixture.startColorPicker(() => {}), /already active/);
  fixture.testColorPickerStep('down');
  await tick();
  assert.deepEqual(events, [], 'down alone is suppressed but does not complete before up');
  fixture.testColorPickerStep('up');
  await first;
  await tick();
  assert.deepEqual(events, [{ event: 'mouseClick', hex: '#123456' }, { event: 'cancel' }]);
  assert.equal(fixture.stopColorPicker(), false);
  const error = new Promise(resolve => fixture.startColorPicker(resolve));
  fixture.testColorPickerStep('error');
  assert.deepEqual(await error, { event: 'error', error: 'Synthetic color picker failure' });
  const escape = new Promise(resolve => fixture.startColorPicker(resolve));
  fixture.testColorPickerStep('escapeDown');
  await tick();
  fixture.testColorPickerStep('escapeUp');
  assert.deepEqual(await escape, { event: 'cancel' });
});

test('Initiating held click is ignored and stop cancels queued results', async () => {
  const events = [];
  fixture.startColorPicker(event => events.push(event), true);
  fixture.testColorPickerStep('up');
  await tick();
  assert.deepEqual(events, []);
  fixture.testColorPickerStep('down');
  await tick();
  fixture.testColorPickerStep('up');
  await tick();
  assert.deepEqual(events, [{ event: 'mouseClick', hex: '#123456' }]);
  fixture.startColorPicker(event => events.push(event));
  fixture.testColorPickerStep('down');
  await tick();
  fixture.testColorPickerStep('up');
  assert.equal(fixture.stopColorPicker(), true);
  assert.equal(fixture.stopColorPicker(), false);
  await tick();
  assert.deepEqual(events.at(-1), { event: 'cancel' });
});

test('Stopped picker immediate retry invalidates old queued cancellation', async () => {
  const events = [];
  for (let i = 0; i < 20; ++i) {
    fixture.startColorPicker(event => events.push(event));
    fixture.stopColorPicker();
  }
  const final = new Promise(resolve => fixture.startColorPicker(resolve));
  fixture.stopColorPicker();
  assert.deepEqual(await final, { event: 'cancel' });
  await tick();
  assert.deepEqual(events, [], 'replaced session callbacks must not touch a newer session');
});

test('Picker environment teardown joins worker and frees queued terminal data', async () => {
  for (const queued of [false, true]) {
    const result = spawnSync(process.execPath, ['-e', `
      const addon = require(process.env.NAIR_WINDOWS_TEST_ADDON);
      addon.startColorPicker(() => {});
      ${queued ? 'addon.stopColorPicker();' : ''}
    `], { env: process.env, timeout: 5000, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const addon = require(process.env.NAIR_WINDOWS_TEST_ADDON);
    addon.startColorPicker(() => {});
    parentPort.postMessage('ready');
    setInterval(() => {}, 1000);
  `, { eval: true });
  await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  assert.equal(await worker.terminate(), 1);
});
