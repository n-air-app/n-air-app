const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
assert.ok(runtime, 'OBS_BRIDGE_RUNTIME is required');
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

test('official runtime loads Spout2 and creates an inactive input without a sender', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'nair-spout-'));
  writeFileSync(path.join(directory, 'basic.ini'), '[Video]\nBaseCX=320\nBaseCY=180\nOutputCX=320\nOutputCY=180\nFPSType=0\nFPSCommon=30\n');
  let connection;
  let sequence = 0;
  function request(operation, args = []) {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'spout-runtime-test', sequence: current, operation, args,
    }), 10000));
    assert.equal(reply.sequence, current);
    assert.equal(reply.session, 'spout-runtime-test');
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  }
  try {
    connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
    assert.equal(request('backend.init', ['ja-JP', directory, runtime]), 0);
    assert.ok(request('source.types').includes('spout_capture'), 'Spout2 must be loaded, not skipped');
    const source = request('source.create', ['spout_capture', 'Spout2 load check', {}]);
    assert.equal(source.kind, 'input');
    assert.equal(request('source.get', [source.id, 'showing']), false);
    request('source.release', [source.id]);
    request('backend.destroy');
  } finally {
    if (connection) connection.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
