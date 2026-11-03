const assert = require('node:assert/strict');
const { app } = require('electron');
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
app.whenReady().then(async () => {
  const product = require(process.env.NAIR_WINDOWS_ADDON);
  const fixture = require(process.env.NAIR_WINDOWS_TEST_ADDON);
  assert.equal(product.testStep, undefined);
  assert.equal(product.startHook(), true);
  assert.equal(product.stopHook(), true);
  let deliveries = 0;
  const binding = {
    key: 'KeyA', eventType: 'registerKeydown', modifiers: {}, callback: () => { ++deliveries; },
  };
  fixture.registerCallback(binding);
  fixture.startHook();
  fixture.testStep([]);
  fixture.testStep(['KeyA']);
  await tick();
  assert.equal(deliveries, 1, 'TSFN invokes callback on Electron main JavaScript thread');
  fixture.testStep([]);
  fixture.testStep(['KeyA']);
  fixture.stopHook();
  fixture.startHook();
  await tick();
  assert.equal(deliveries, 1, 'stop generation invalidates old callbacks');
  fixture.testStep([]);
  fixture.testStep(['KeyA']);
  fixture.unregisterCallback(binding);
  await tick();
  assert.equal(deliveries, 1, 'unregister invalidates old callbacks');
  fixture.stopHook();
  fixture.unregisterAllCallbacks();
  const { BrowserWindow } = require('electron');
  const path = require('node:path');
  const remoteMain = require(path.join(__dirname, '..', '..', '..', 'node_modules', '@electron', 'remote', 'main'));
  remoteMain.initialize();
  global.__nairWindowsFixture = fixture;
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
  });
  remoteMain.enable(window.webContents);
  try {
    await window.loadURL('data:text/html,<html><body>Windows synthetic callback test</body></html>');
    const result = await window.webContents.executeJavaScript(`(async () => {
      const path = require('node:path');
      const remote = require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'node_modules', '@electron', 'remote'))});
      const hook = remote.getGlobal('__nairWindowsFixture');
      const events = [];
      const modifiers = { alt: false, ctrl: false, shift: false, meta: false };
      const down = { key: 'F24', eventType: 'registerKeydown', modifiers, callback: () => events.push('down') };
      const up = { key: 'F24', eventType: 'registerKeyup', modifiers, callback: () => events.push('up') };
      hook.testStep([]);
      const registered = [hook.registerCallback(down), hook.registerCallback(up)];
      hook.startHook();
      hook.testStep(['F24']);
      await new Promise(resolve => setTimeout(resolve, 120));
      hook.testStep([]);
      await new Promise(resolve => setTimeout(resolve, 120));
      hook.stopHook();
      hook.unregisterAllCallbacks();
      return { registered, events };
    })()`);
    assert.deepEqual(result.registered, [true, true]);
    assert.deepEqual(result.events, ['down', 'up'], 'independent F24 TSFN callbacks cross main remote to renderer');
    // The native guard ends at main-thread callback invocation. @electron/remote
    // then posts a separate renderer IPC callback that native unregister cannot cancel.
    let forwarded = 0;
    global.__nairWindowsRemoteQueueProbe = {
      register(binding) {
        return fixture.registerCallback({ ...binding, callback: () => {
          ++forwarded;
          binding.callback();
        } });
      },
      count() { return forwarded; },
    };
    const queueResult = await window.webContents.executeJavaScript(`(async () => {
      const remote = require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'node_modules', '@electron', 'remote'))});
      const hook = remote.getGlobal('__nairWindowsFixture');
      const probe = remote.getGlobal('__nairWindowsRemoteQueueProbe');
      const events = [];
      const modifiers = { alt: false, ctrl: false, shift: false, meta: false };
      const down = { key: 'F24', eventType: 'registerKeydown', modifiers, callback: () => events.push('down') };
      const up = { key: 'F24', eventType: 'registerKeyup', modifiers, callback: () => events.push('up') };
      hook.testStep([]);
      if (!probe.register(down) || !probe.register(up)) throw new Error('Queue probe registration failed');
      hook.startHook();
      const waitForwarded = target => {
        const deadline = Date.now() + 3000;
        while (probe.count() < target) {
          if (Date.now() > deadline) throw new Error('Main TSFN forwarding timed out');
        }
      };
      hook.testStep(['F24']);
      waitForwarded(1);
      hook.testStep([]);
      waitForwarded(2);
      // Synchronous remote polling has allowed main delivery but never yielded
      // the renderer JS thread to execute its already-posted IPC callbacks.
      const beforeUnregister = events.slice();
      const removed = [hook.unregisterCallback(down), hook.unregisterCallback(up)];
      const immediatelyAfterUnregister = events.slice();
      await new Promise(resolve => setTimeout(resolve, 120));
      const drained = events.slice();
      hook.testStep(['F24']);
      hook.testStep([]);
      await new Promise(resolve => setTimeout(resolve, 120));
      const afterNewInput = events.slice();
      hook.stopHook();
      hook.unregisterAllCallbacks();
      return { beforeUnregister, immediatelyAfterUnregister, removed, drained, afterNewInput, forwarded: probe.count() };
    })()`);
    delete global.__nairWindowsRemoteQueueProbe;
    assert.deepEqual(queueResult.beforeUnregister, []);
    assert.deepEqual(queueResult.immediatelyAfterUnregister, []);
    assert.deepEqual(queueResult.removed, [true, true]);
    assert.deepEqual(queueResult.drained, ['down', 'up'], 'already-posted remote IPC callbacks may execute after native unregister');
    assert.deepEqual(queueResult.afterNewInput, ['down', 'up'], 'unregistered binding forwards no callbacks for new input');
    assert.equal(queueResult.forwarded, 2);
    const pickerResult = await window.webContents.executeJavaScript(`(async () => {
      const remote = require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'node_modules', '@electron', 'remote'))});
      const picker = remote.getGlobal('__nairWindowsFixture');
      const click = new Promise(resolve => picker.startColorPicker(resolve));
      picker.testColorPickerStep('down');
      await new Promise(resolve => setTimeout(resolve, 40));
      picker.testColorPickerStep('up');
      const selected = await click;
      const cancellation = new Promise(resolve => picker.startColorPicker(resolve));
      picker.stopColorPicker();
      const cancelled = await cancellation;
      const failed = new Promise(resolve => picker.startColorPicker(resolve));
      picker.testColorPickerStep('error');
      return { selected, cancelled, error: await failed };
    })()`);
    assert.deepEqual(pickerResult, {
      selected: { event: 'mouseClick', hex: '#123456' },
      cancelled: { event: 'cancel' },
      error: { event: 'error', error: 'Synthetic color picker failure' },
    }, 'picker terminal callbacks and retry cross Electron main remote to renderer');
    if (process.env.NAIR_WINDOWS_SENDINPUT_TEST) {
      const { spawn } = require('node:child_process');
      global.__nairWindowsProduct = product;
      await window.webContents.executeJavaScript(`(() => {
        const remote = require(${JSON.stringify(path.join(__dirname, '..', '..', '..', 'node_modules', '@electron', 'remote'))});
        const hook = remote.getGlobal('__nairWindowsProduct');
        globalThis.__f24Events = [];
        const modifiers = { alt: false, ctrl: false, shift: false, meta: false };
        globalThis.__f24Down = { key: 'F24', eventType: 'registerKeydown', modifiers, callback: () => globalThis.__f24Events.push('down') };
        globalThis.__f24Up = { key: 'F24', eventType: 'registerKeyup', modifiers, callback: () => globalThis.__f24Events.push('up') };
        if (!hook.registerCallback(globalThis.__f24Down) || !hook.registerCallback(globalThis.__f24Up)) throw new Error('F24 registration failed');
        hook.startHook();
      })()`);
      window.show();
      window.focus();
      await tick();
      const child = spawn(process.env.NAIR_WINDOWS_SENDINPUT_TEST, [], { windowsHide: true });
      const status = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(status, 0, 'F24 SendInput down/up succeeds');
      await new Promise(resolve => setTimeout(resolve, 300));
      const actual = await window.webContents.executeJavaScript('globalThis.__f24Events');
      product.stopHook();
      product.unregisterAllCallbacks();
      delete global.__nairWindowsProduct;
      assert.deepEqual(actual, ['down', 'up'], 'OS synthetic F24 down/up reaches main remote renderer callbacks');
    }
  } finally {
    window.destroy();
    delete global.__nairWindowsFixture;
  }
  // Leave an idle unref'ed hook for the environment cleanup path on application exit.
  fixture.registerCallback(binding);
  fixture.startHook();
  console.log('windows-electron contracts passed');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
