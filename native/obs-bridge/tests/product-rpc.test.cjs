'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { rm } = require('node:fs/promises');
const Module = require('node:module');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { runInNewContext } = require('node:vm');

const root = path.resolve(__dirname, '..', '..', '..');
const obsDirectory = path.join(root, 'app', 'obs');
const videoSettings = {
  fpsNum: 30, fpsDen: 1, baseWidth: 320, baseHeight: 180,
  outputWidth: 320, outputHeight: 180, outputFormat: 2,
  colorspace: 2, range: 1, scaleType: 2, fpsType: 2,
};

function loadProduct() {
  const ts = require('typescript');
  const previous = Module._extensions['.ts'];
  Module._extensions['.ts'] = (loaded, filename) => {
    assert.equal(path.dirname(filename), obsDirectory, 'Only bridge modules may use the temporary transpile hook');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    loaded._compile(compiled.outputText, filename);
  };
  try {
    return {
      ...require(path.join(obsDirectory, 'product-rpc.ts')),
      ...require(path.join(obsDirectory, 'reference-rpc.ts')),
    };
  } finally {
    if (previous) Module._extensions['.ts'] = previous;
    else delete Module._extensions['.ts'];
  }
}

function loadOwner() {
  const ts = require('typescript');
  const previous = Module._extensions['.ts'];
  Module._extensions['.ts'] = (loaded, filename) => {
    assert.equal(path.dirname(filename), obsDirectory);
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText, filename);
  };
  try { return require(path.join(obsDirectory, 'runtime-owner.ts')); } finally {
    if (previous) Module._extensions['.ts'] = previous;
    else delete Module._extensions['.ts'];
  }
}

async function until(predicate, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await delay(20);
  }
}

exports.startOwner = async function () {
  assert.equal(process.type, 'renderer');
  const { ipcRenderer } = require('electron');
  const product = loadProduct();
  const { createRuntimeOwner } = loadOwner();
  const paths = JSON.parse(process.env.OBS_BRIDGE_PRODUCT_PATHS);
  const callbackErrors = [];
  let addonLoads = 0;
  const owner = createRuntimeOwner(paths, filename => {
    addonLoads++;
    return require(filename);
  }, error => callbackErrors.push(String(error)));
  assert.equal(owner.IPC.host('product-rpc-acceptance'), 0);
  assert.equal(owner.IPC.connect('product-rpc-acceptance'), 0);
  const facade = owner.facade;
  facade.NodeObs.SetWorkingDirectory(paths.runtime);
  assert.equal(facade.NodeObs.OBS_API_initAPI('ja-JP', process.env.OBS_BRIDGE_PRODUCT_PROFILE,
    'product-rpc-acceptance'), 0);
  const scene = facade.SceneFactory.create('service-scene 🎬');
  const video = facade.VideoFactory.create();
  video.video = videoSettings;
  const batches = [];
  assert.equal(facade.NodeObs.RegisterSourceCallback(infos => {
    assert.equal(process.type, 'renderer');
    assert.equal(scene.name, 'service-scene 🎬');
    batches.push(infos);
  }), true);
  let stop = product.installMainBridgeRpc(() => owner.facade);
  let roundtrips = 0;
  const service = (_event, request) => {
    try {
      if (request.operation === 'get') {
        ipcRenderer.send('fixture-service-response', { transportId: request.transportId, reply: {
          ok: true, value: product.encodeBridgeReferences({ scene, video,
            state: { VideoService: { contexts: [video] }, ScenesService: { active: scene }, revision: 1 } }),
        } });
      } else {
        const value = product.decodeBridgeReferences(request.value);
        assert.equal(value.scene, scene);
        assert.equal(value.video, video);
        assert.equal(value.state.VideoService.contexts[0], video);
        assert.equal(value.state.ScenesService.active, scene);
        assert.equal(value.state.revision, 2);
        roundtrips++;
        ipcRenderer.send('fixture-service-response', { transportId: request.transportId,
          reply: { ok: true, value: product.encodeBridgeReferences(value) } });
      }
    } catch (error) {
      ipcRenderer.send('fixture-service-response', { transportId: request.transportId,
        reply: { ok: false, error: { message: error.stack } } });
    }
  };
  ipcRenderer.on('fixture-service-request', service);
  globalThis.__productRpcFixture = {
    pause: () => stop(),
    resume: () => { stop = product.installMainBridgeRpc(() => owner.facade); },
    waitCallbacks: async () => {
      await until(() => batches.some(batch => batch.some(info => info.name === 'child-source 日本語'
        && info.width === 320 && info.height === 180)), 'Main renderer did not receive real source callback');
    },
    finish: async () => {
      assert.equal(roundtrips, 1);
      assert.equal(addonLoads, 1);
      assert.deepEqual(callbackErrors, []);
      facade.NodeObs.RemoveSourceCallback();
      video.destroy();
      scene.release();
      facade.NodeObs.InitShutdownSequence();
      owner.IPC.disconnect();
      assert.throws(() => owner.facade, { code: 'session_closed' });
      stop();
      ipcRenderer.removeListener('fixture-service-request', service);
      const count = batches.length;
      await delay(150);
      assert.equal(batches.length, count, 'Callbacks continued after shutdown');
      return { callbackBatches: count, stateRoundtrips: roundtrips, addonLoads, shutdown: true };
    },
    cleanup: () => { stop(); owner.IPC.disconnect(); },
  };
  const denied = ipcRenderer.sendSync('obs-bridge-request', { operation: 'root' });
  assert.equal(denied.error.code, 'invalid_owner');
  return { pid: process.pid, initialized: true };
};

exports.runChild = function () {
  assert.equal(process.type, 'renderer');
  const { ipcRenderer } = require('electron');
  const product = loadProduct();
  const facade = product.createChildBridgeRpc();
  const exports = {};
  for (const name in facade) exports[name] = facade[name];
  assert.equal(exports.IPC.connect('product-rpc-acceptance'), 0);
  assert.throws(() => exports.IPC.host('forbidden'), { code: 'invalid_owner' });
  assert.throws(() => exports.NodeObs.OBS_API_destroyOBS_API(), { code: 'invalid_owner' });
  assert.ok(exports.InputFactory.types().includes('color_source_v3'));
  const source = exports.InputFactory.create('color_source_v3', 'child-source 日本語', { width: 320, height: 180 });
  assert.equal(source.name, 'child-source 日本語');
  source.volume = 0.375;
  assert.equal(source.volume, 0.375);
  assert.equal(source.width, 320);
  assert.throws(() => exports.NodeObs.RegisterSourceCallback(() => {}), { code: 'not_implemented' });
  const service = request => {
    const reply = ipcRenderer.sendSync('fixture-service-request', request);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return product.decodeBridgeReferences(reply.value);
  };
  const value = service({ operation: 'get' });
  assert.equal(value.scene.name, 'service-scene 🎬');
  assert.deepEqual(value.video.video, videoSettings);
  assert.equal(value.state.VideoService.contexts[0], value.video);
  assert.equal(value.state.ScenesService.active, value.scene);
  const { reactive } = require('vue');
  const state = reactive(value.state);
  state.revision = 2;
  const returned = service({ operation: 'roundtrip', value: product.encodeBridgeReferences({
    scene: value.scene, video: value.video, state,
  }) });
  assert.equal(returned.scene, value.scene);
  assert.equal(returned.video, value.video);
  assert.equal(returned.state.revision, 2);
  const item = value.scene.add(source, {
    scaleX: 1, scaleY: 1, visible: true, x: 0, y: 0, rotation: 0,
    crop: { left: 0, top: 0, right: 0, bottom: 0 },
    streamVisible: true, recordingVisible: true, scaleFilter: 0, blendingMode: 0,
  }, value.video);
  assert.equal(item.source.name, source.name);
  assert.deepEqual(item.video.video, videoSettings);
  globalThis.__productRpcChildCleanup = () => { item.remove(); source.release(); exports.IPC.disconnect(); };
  const invalid = ipcRenderer.sendSync('obs-bridge-request', { operation: 'not-an-operation' });
  assert.equal(invalid.error.code, 'invalid_request');
  assert.ok(!Object.keys(require.cache).some(filename => filename.endsWith('.node')
    || filename === path.join(obsDirectory, 'runtime-owner.ts')), 'Child loaded native module or runtime owner');
  return { pid: process.pid, syncFactory: true, sourceGetterSetter: true,
    serviceWrappers: true, vuexCodec: true, nativeOwner: false };
};

exports.ownerTimeout = function () {
  const start = Date.now();
  const reply = require('electron').ipcRenderer.sendSync('obs-bridge-request', { operation: 'root' });
  assert.equal(reply.error.code, 'owner_unavailable');
  assert.ok(Date.now() - start >= 9900);
  return { timeout: true };
};

function backends() {
  const text = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    "@(Get-CimInstance Win32_Process -Filter \"Name='obs_backend.exe'\" | Select-Object ProcessId,ParentProcessId) | ConvertTo-Json -Compress"],
  { encoding: 'utf8' }).trim();
  const value = text ? JSON.parse(text) : [];
  return Array.isArray(value) ? value : [value];
}

async function browserFixture() {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  app.setPath('userData', process.env.OBS_BRIDGE_PRODUCT_PROFILE);
  app.disableHardwareAcceleration();
  const deadline = setTimeout(() => { console.error('Fixture deadline exceeded'); app.exit(1); }, 90000);
  let mainWindow;
  let childWindow;
  try {
    await app.whenReady();
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith('file:') });
    });
    const windowOptions = { show: false, webPreferences: {
      nodeIntegration: true, contextIsolation: false, sandbox: false,
    } };
    mainWindow = new BrowserWindow(windowOptions);
    childWindow = new BrowserWindow(windowOptions);
    const indexUrl = pathToFileURL(path.join(process.env.OBS_BRIDGE_PRODUCT_PROFILE, 'fixture.html')).href;
    const safeSend = (window, channel, value) => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return false;
      try { window.webContents.send(channel, value); return true; } catch { return false; }
    };
    // Execute the product relay itself: its authorization, owner response check and real 10s timer are not mocked.
    const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
    const start = source.indexOf('    // Bridge reference RPC');
    const end = source.indexOf('    // simple messaging system', start);
    assert.ok(start >= 0 && end > start, 'Product main-process relay was not found');
    runInNewContext(source.slice(start, end), {
      process: { env: { NAIR_OBS_BACKEND: 'bridge' } }, URL, mainWindow,
      global: { indexUrl }, BrowserWindow, ipcMain, safeSend, setTimeout, clearTimeout,
    });
    let serviceId = 0;
    const pending = new Map();
    ipcMain.on('fixture-service-request', (event, request) => {
      const senderUrl = new URL(event.sender.getURL());
      const appUrl = new URL(indexUrl);
      if (event.sender !== childWindow.webContents || event.senderFrame !== event.sender.mainFrame
        || senderUrl.origin !== appUrl.origin || senderUrl.pathname !== appUrl.pathname) {
        event.returnValue = { ok: false, error: { code: 'invalid_owner' } };
        return;
      }
      const transportId = String(++serviceId);
      const timer = setTimeout(() => {
        pending.delete(transportId);
        event.returnValue = { ok: false, error: { code: 'owner_unavailable' } };
      }, 10000);
      pending.set(transportId, { event, timer });
      assert.ok(safeSend(mainWindow, 'fixture-service-request', { ...request, transportId }));
    });
    ipcMain.on('fixture-service-response', (event, response) => {
      if (event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) return;
      const request = pending.get(response.transportId);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(response.transportId);
      request.event.returnValue = response.reply;
    });
    await Promise.all([mainWindow.loadURL(`${indexUrl}?window=main`), childWindow.loadURL(`${indexUrl}?window=child`)]);
    const invoke = (window, expression) => window.webContents.executeJavaScript(
      `require(${JSON.stringify(__filename)}).${expression}`);
    const owner = await invoke(mainWindow, 'startOwner()');
    const spawned = backends().filter(process => process.ParentProcessId === owner.pid);
    assert.equal(spawned.length, 1, 'Main renderer must spawn exactly one native backend');
    const child = await invoke(childWindow, 'runChild()');
    assert.notEqual(owner.pid, child.pid, 'Windows must run in separate real renderer processes');
    assert.equal(backends().filter(process => process.ParentProcessId === child.pid).length, 0);
    assert.equal(backends().filter(process => process.ParentProcessId === owner.pid).length, 1);
    await mainWindow.webContents.executeJavaScript('globalThis.__productRpcFixture.waitCallbacks()');
    await childWindow.webContents.executeJavaScript('globalThis.__productRpcChildCleanup()');
    await mainWindow.webContents.executeJavaScript('globalThis.__productRpcFixture.pause()');
    const timeout = await invoke(childWindow, 'ownerTimeout()');
    await mainWindow.webContents.executeJavaScript('globalThis.__productRpcFixture.resume()');
    const finished = await mainWindow.webContents.executeJavaScript('globalThis.__productRpcFixture.finish()');
    await until(() => !backends().some(process => process.ProcessId === spawned[0].ProcessId),
      'Native backend survived normal lifecycle shutdown');
    assert.equal(pending.size, 0);
    console.log(`PRODUCT_RPC_RESULT ${JSON.stringify({ owner, child, ...timeout, ...finished, backendExited: true })}`);
    childWindow.destroy();
    mainWindow.destroy();
    clearTimeout(deadline);
    app.quit();
  } catch (error) {
    console.error(error.stack);
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.webContents.executeJavaScript('globalThis.__productRpcFixture?.cleanup()').catch(() => {});
    }
    childWindow?.destroy();
    mainWindow?.destroy();
    clearTimeout(deadline);
    app.exit(1);
  }
}

async function nodeFixture() {
  const nodeContract = require('../../../scripts/obs-bridge-setup-inputs.json').node;
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  const [minimumMajor, minimumMinor, minimumPatch] = nodeContract.minimumVersion.split('.').map(Number);
  assert.ok(nodeContract.supportedMajors.includes(major)
    && (major > minimumMajor || (major === minimumMajor
      && (minor > minimumMinor || (minor === minimumMinor && patch >= minimumPatch)))),
  `Run this standalone fixture with supported Node.js ${nodeContract.supportedMajors.join('/')} >= ${nodeContract.minimumVersion}`);
  assert.equal(process.platform, 'win32', 'The bridge fixture requires Windows');
  const paths = {
    addon: process.env.OBS_BRIDGE_ADDON || path.join(root, 'native', 'obs-bridge', 'build', 'obs_bridge.node'),
    backend: process.env.OBS_BRIDGE_BACKEND || path.join(root, 'native', 'obs-bridge', 'build', 'obs_backend.exe'),
    runtime: process.env.OBS_BRIDGE_RUNTIME || path.join(root, 'native', 'obs-bridge', 'build', 'mux-runtime'),
  };
  for (const filename of Object.values(paths)) assert.ok(fs.existsSync(filename), `Missing runtime: ${filename}`);
  const electron = process.env.OBS_BRIDGE_ELECTRON || require('electron');
  const directory = path.join(__dirname, `.product-rpc-${randomUUID()}`);
  const before = new Set(backends().map(process => process.ProcessId));
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  fs.writeFileSync(path.join(directory, 'fixture.html'), '<!doctype html><title>Product RPC acceptance</title>');
  try {
    const env = { ...process.env, OBS_BRIDGE_PRODUCT_PROFILE: directory,
      OBS_BRIDGE_PRODUCT_PATHS: JSON.stringify(paths) };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await new Promise((resolve, reject) => {
      const child = spawn(electron, [__filename, `--user-data-dir=${directory}`], { env, stdio: 'pipe' });
      let output = '';
      const timer = setTimeout(() => { child.kill(); }, 110000);
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, output }); });
    });
    process.stdout.write(result.output);
    assert.equal(result.code, 0, `Electron exited with ${result.code}/${result.signal}`);
    assert.equal(result.signal, null);
    assert.ok(result.output.includes('PRODUCT_RPC_RESULT '), 'Missing acceptance result');
    assert.deepEqual(backends().filter(process => !before.has(process.ProcessId)), [], 'Native backend leaked');
    assert.match(fs.readFileSync(path.join(directory, 'basic.ini'), 'utf8'), /DisableAudioDucking=false/);
    console.log('PASS: real Electron two-window product RPC; Electron exit=0; native backend exited');
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    assert.ok(!fs.existsSync(directory));
    console.log('CLEANUP: isolated test profile removed');
  }
}

if (process.type === 'browser') browserFixture();
else if (!process.type && require.main === module) nodeFixture().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
