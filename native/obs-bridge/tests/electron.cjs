'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

async function check() {
  const addon = require(process.env.OBS_BRIDGE_ADDON);
  const backend = path.join(__dirname, 'backend.cjs');
  let nested;
  const events = [];
  const connection = addon.create(process.env.OBS_BRIDGE_NODE, [backend, 'events'], body => {
    events.push(body);
    if (nested === undefined) nested = connection.request('nested', 3000);
  });
  try {
    assert.equal(connection.request('日本語🎥\0test', 3000), '日本語🎥\0test');
    for (let i = 0; i < 100 && events.length < 20; i++) await delay(10);
    assert.equal(nested, 'nested');
    assert.deepEqual(events, [...Array.from({ length: 10 }, (_, i) => String(i)), ...Array.from({ length: 10 }, (_, i) => String(i))]);
    const body = 'x'.repeat(4 * 1024 * 1024);
    assert.equal(connection.request(body, 3000), body);
  } finally {
    connection.close();
  }
  let disconnected = 0;
  const silent = addon.create(process.env.OBS_BRIDGE_NODE, [backend, 'silent'], body => {
    if (body === null) disconnected++;
  });
  try {
    assert.throws(() => silent.request('timeout', 100));
    assert.throws(() => silent.request('retry', 100));
    for (let i = 0; i < 100 && !disconnected; i++) await delay(10);
    assert.equal(disconnected, 1);
  } finally {
    silent.close();
  }
  const idleEvents = [];
  const idle = addon.create(process.env.OBS_BRIDGE_NODE, [backend, 'idle-overflow'], body => idleEvents.push(body));
  try {
    assert.equal(idle.request('ready', 3000), 'ready');
    // Renderer threads cannot use Atomics.wait; block JS delivery while the native reader fills its queue.
    const blockedUntil = process.hrtime.bigint() + 500000000n;
    while (process.hrtime.bigint() < blockedUntil) { /* intentionally keep the JS event loop busy */ }
    for (let i = 0; i < 100 && !idleEvents.includes(null); i++) await delay(10);
    assert.deepEqual(idleEvents, [null]);
    assert.throws(() => idle.request('retry', 100));
  } finally {
    idle.close();
  }
  return { processType: process.type, electron: process.versions.electron, passed: true };
}
exports.check = check;

if (process.type === 'browser') {
  const { app, BrowserWindow } = require('electron');
  app.disableHardwareAcceleration();
  const log = value => {
    console.log(value);
    if (process.env.OBS_BRIDGE_LOG) require('node:fs').appendFileSync(process.env.OBS_BRIDGE_LOG, `${value}\n`);
  };
  log('loaded');
  const deadline = setTimeout(() => app.exit(1), 15000);
  app.whenReady().then(async () => {
    log('ready');
    log(JSON.stringify(await check()));
    const window = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
    });
    try {
      await window.loadURL('data:text/html,<html><body>transport test</body></html>');
      const result = await window.webContents.executeJavaScript(`require(${JSON.stringify(__filename)}).check()`);
      assert.equal(result.processType, 'renderer');
      assert.equal(result.passed, true);
      log(JSON.stringify(result));
    } finally {
      window.destroy();
    }
    clearTimeout(deadline);
    app.exit(0);
  }).catch(error => {
    console.error(error);
    clearTimeout(deadline);
    app.exit(1);
  });
}
