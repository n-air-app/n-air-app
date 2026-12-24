'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const addon = require(process.env.OBS_BRIDGE_ADDON);
const fixture = process.env.OBS_BRIDGE_EVENT_QUEUE_FIXTURE;
assert.ok(fixture, 'Set OBS_BRIDGE_EVENT_QUEUE_FIXTURE to the rebuilt event_queue_test.exe');

const waitFor = async predicate => {
  for (let i = 0; i < 200; ++i) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Backend queue failure did not disconnect the idle connection');
};

for (const [mode, exitCode] of [
  ['idle-overflow', 70],
  ['idle-publisher-false', 71],
  ['idle-publisher-throw', 71],
]) {
  test(`${mode} hard-exits only the backend child without another request`, { timeout: 5000 }, async () => {
    const child = spawn(fixture, [mode], { stdio: ['pipe', 'pipe', 'pipe'] });
    const deadline = setTimeout(() => child.kill(), 3000);
    try {
      const exited = once(child, 'exit');
      const header = Buffer.alloc(8);
      header.writeUInt32LE(1, 0);
      header.writeUInt32LE(5, 4);
      child.stdin.write(Buffer.concat([header, Buffer.from('ready')]));
      assert.deepEqual(await exited, [exitCode, null]);
    } finally {
      clearTimeout(deadline);
      if (child.exitCode === null) child.kill();
    }
  });

  test(`${mode} reaches addon null once while idle; operation errors keep the session live`, { timeout: 5000 }, async () => {
    const events = [];
    const connection = addon.create(fixture, [mode], body => events.push(body));
    try {
      assert.equal(connection.request('operation-error', 3000), 'operation_error');
      assert.equal(connection.request('operation-error', 3000), 'operation_error');
      assert.deepEqual(events, []);
      assert.equal(connection.request('ready', 3000), 'ready');
      // Wait only for asynchronous transport EOF; no request triggers failure detection.
      await waitFor(() => events.includes(null));
      await delay(30);
      assert.deepEqual(events, [null]);
      assert.throws(() => connection.request('stale-handle', 100));
    } finally { connection.close(); }
  });
}
