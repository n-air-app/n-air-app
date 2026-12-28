'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { Worker } = require('node:worker_threads');
const { spawnSync } = require('node:child_process');
const addon = require(process.env.OBS_BRIDGE_ADDON);
const backend = path.join(__dirname, 'backend.cjs');
const create = (mode = 'echo', callback = () => {}, args = []) =>
  addon.create(process.execPath, [backend, mode, ...args], callback);
const waitFor = async predicate => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Event was not delivered within one second');
};

test('synchronous roundtrip preserves Unicode, NUL, empty and large payloads', () => {
  const connection = create();
  try {
    for (const body of ['', '日本語🎥\0test', 'x'.repeat(4 * 1024 * 1024)]) {
      assert.equal(connection.request(body, 3000), body);
    }
    for (let i = 0; i < 100; i++) assert.equal(connection.request(String(i), 3000), String(i));
  } finally { connection.close(); }
});

test('opt-in stderr capture requires an absolute, new file and never overwrites one', () => {
  const previous = process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-bridge-stderr-'));
  const filename = path.join(directory, '診断.log');
  let connection;
  try {
    process.env.NAIR_OBS_BRIDGE_STDERR_PATH = 'relative.log';
    assert.throws(() => create(), /absolute drive path/);
    fs.writeFileSync(filename, 'preserved');
    process.env.NAIR_OBS_BRIDGE_STDERR_PATH = filename;
    assert.throws(() => create(), /Cannot open backend stderr/);
    assert.equal(fs.readFileSync(filename, 'utf8'), 'preserved');
    fs.unlinkSync(filename);
    connection = create();
    assert.equal(connection.request('ready', 3000), 'ready');
    assert.ok(fs.existsSync(filename));
  } finally {
    connection?.close();
    if (previous === undefined) delete process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
    else process.env.NAIR_OBS_BRIDGE_STDERR_PATH = previous;
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

test('connections have independent processes and lifetimes', () => {
  const first = create();
  const second = create();
  try {
    first.close();
    assert.throws(() => first.request('closed', 100));
    assert.equal(second.request('live', 3000), 'live');
  } finally { first.close(); second.close(); }
});

test('Windows argv quoting preserves spaces, quotes, backslashes and empty arguments', () => {
  const args = ['', 'a b', '日本語', 'a"b', 'C:\\with spaces\\', '\\\\"end\\'];
  const connection = create('args', () => {}, args);
  try { assert.deepEqual(JSON.parse(connection.request('', 3000)), args); } finally { connection.close(); }
});

test('events preserve order and callbacks can make synchronous requests', async () => {
  const events = [];
  let nested;
  const connection = create('events', body => {
    events.push(body);
    if (nested === undefined) nested = connection.request('nested', 3000);
  });
  try {
    assert.equal(connection.request('first', 3000), 'first');
    assert.deepEqual(events, []);
    await waitFor(() => events.length === 20);
    assert.deepEqual(events, [...Array.from({ length: 10 }, (_, i) => String(i)), ...Array.from({ length: 10 }, (_, i) => String(i))]);
    assert.equal(nested, 'nested');
  } finally { connection.close(); }
});

for (const [mode, reason] of [['wrong', 'reply_sequence'], ['silent', 'request_timeout']]) {
  test(`${mode} records a single safe diagnostic before terminating the backend`, () => {
    const result = spawnSync(process.execPath, ['-e', `
      const addon = require(${JSON.stringify(process.env.OBS_BRIDGE_ADDON)});
      const connection = addon.create(process.execPath, [${JSON.stringify(backend)}, ${JSON.stringify(mode)}], () => {});
      try { connection.request('private-request-marker', 1000); }
      catch {} finally { connection.close(); }
    `], { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0);
    assert.match(result.stderr, new RegExp(`Disconnect reason=${reason} io_error=\\d+ sequence=1 pid=\\d+`));
    assert.equal((result.stderr.match(/Disconnect reason=/g) || []).length, 1);
    assert.doesNotMatch(result.stderr, /private-request-marker/);
    assert.match(result.stderr, /exit_known=[01] exit_code=\d+/);
  });
}

for (const mode of ['die', 'silent', 'wrong', 'oversized', 'stall', 'overflow']) {
  test(`${mode} permanently closes connection and notifies disconnect once`, async () => {
    const events = [];
    const connection = create(mode, body => events.push(body));
    try {
      const start = performance.now();
      assert.throws(() => connection.request(mode === 'stall' ? 'x'.repeat(4 * 1024 * 1024) : 'test', 300));
      assert.ok(performance.now() - start < 3000, 'Deadline must also cover blocked writes');
      assert.throws(() => connection.request('retry', 100));
      await waitFor(() => events.includes(null));
      await delay(30);
      assert.equal(events.filter(body => body === null).length, 1);
    } finally { connection.close(); }
  });
}

test('meter snapshots coalesce without dropping ordered events or mixing sessions', async () => {
  const events = [];
  const connection = create('meter-snapshots', body => events.push(JSON.parse(body)));
  try {
    assert.equal(connection.request('ready', 3000), 'ready');
    await waitFor(() => events.length === 3);
    assert.deepEqual(events, [
      { version: 1, session: 'a', event: 'output', value: 'started' },
      { version: 1, session: 'b', event: 'volmeter', value: [1] },
      { version: 1, session: 'a', event: 'volmeter', value: [200] },
    ]);
  } finally { connection.close(); }
});

test('event queue overflow while idle disconnects without another request', async () => {
  const events = [];
  const connection = create('idle-overflow', body => events.push(body));
  try {
    assert.equal(connection.request('ready', 3000), 'ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    await waitFor(() => events.includes(null));
    await delay(30);
    assert.deepEqual(events, [null]);
    assert.throws(() => connection.request('retry', 100));
  } finally { connection.close(); }
});

test('explicit close suppresses queued events and is idempotent', async () => {
  const events = [];
  const connection = create('events', body => events.push(body));
  connection.request('first', 3000);
  connection.close();
  connection.close();
  await delay(50);
  assert.deepEqual(events, []);
});

test('closing inside an event callback safely suppresses the remaining batch', async () => {
  const events = [];
  const connection = create('events', body => {
    events.push(body);
    connection.close();
  });
  try {
    connection.request('first', 3000);
    await waitFor(() => events.length > 0);
    await delay(30);
    assert.deepEqual(events, ['0']);
    assert.throws(() => connection.request('closed', 100));
  } finally { connection.close(); }
});

test('invalid API inputs do not launch or corrupt a connection', () => {
  assert.throws(() => addon.create('', [], () => {}));
  assert.throws(() => addon.create('bad\0path', [], () => {}));
  assert.throws(() => addon.create(process.execPath, ['bad\0arg'], () => {}));
  assert.throws(() => addon.create(process.execPath, [1], () => {}));
  assert.throws(() => addon.create(process.execPath, {}, () => {}));
  assert.throws(() => addon.create(process.execPath, [], null));
  assert.throws(() => addon.create('C:\\nonexistent-obs-bridge.exe', [], () => {}));
  const connection = create();
  try {
    for (const deadline of [0, -1, 1.5, NaN, Infinity, 60001, '100']) {
      assert.throws(() => connection.request('test', deadline));
    }
    assert.throws(() => connection.request(null, 100));
    assert.throws(() => connection.request('x'.repeat(16 * 1024 * 1024 + 1), 100));
    assert.equal(connection.request('still live', 3000), 'still live');
  } finally { connection.close(); }
});

test('environment cleanup terminates a live backend without hanging worker shutdown', async () => {
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    const addon = require(${JSON.stringify(process.env.OBS_BRIDGE_ADDON)});
    global.connection = addon.create(${JSON.stringify(process.execPath)}, [${JSON.stringify(backend)}, 'echo'], () => {});
    parentPort.postMessage(global.connection.request('ready', 3000));
  `, { eval: true });
  try {
    assert.equal(await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    }), 'ready');
  } finally {
    await worker.terminate();
  }
});
