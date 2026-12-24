const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
assert.ok(runtime, 'OBS_BRIDGE_RUNTIME is required');
process.env.PATH = `${runtime};${process.env.PATH}`;
const addon = require(process.env.OBS_BRIDGE_ADDON);

test('official Spout runtime binds current Node deployment/build recipes without rewriting', {
  skip: process.env.OBS_PLUGIN_DEVELOPMENT === '1' ? 'development runtime has no strict provenance receipt' : false,
}, () => {
  const marker = path.join(runtime, 'spout-provenance.json');
  const before = readFileSync(marker);
  const receipt = JSON.parse(before.toString('utf8').replace(/^\uFEFF/, ''));
  const { recipe, digest } = require('../scripts/obs-bridge-setup-common.cjs');
  const { verifyOfficialSpout } = require('../official/obs-bridge-official');
  verifyOfficialSpout(path.resolve(runtime, '../..'), digest(path.join(runtime, 'obs.dll')));
  assert.equal(receipt.generation, 'node-v1');
  assert.deepEqual(receipt.generatorRecipe, recipe('spout'));
  assert.equal(receipt.compiled.origin.generation, 'node-v1');
  assert.deepEqual(receipt.compiled.origin.generatorRecipe, recipe('setup'));
  assert.equal(receipt.compiled.origin.verifierSha256, digest(path.join(__dirname, '../official/obs-bridge-official.js')));
  assert.deepEqual(readFileSync(marker), before);
});

test('official runtime repeats Spout2 lifecycle and active ticks without a sender', async () => {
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
    // Never select the first available desktop sender. Exercise only a unique,
    // nonexistent sender, including video ticks and graphics-thread destruction.
    const absentSender = `nair-absent-${randomUUID()}`;
    for (let iteration = 0; iteration < 25; iteration++) {
      const name = `Spout2 lifecycle ${iteration}`;
      const source = request('source.create', ['spout_capture', name, { spoutsenders: absentSender }]);
      assert.equal(source.kind, 'input');
      assert.equal(request('source.get', [source.id, 'showing']), false);
      const compositemode = iteration % 4 + 1;
      request('source.update', [source.id, { spoutsenders: absentSender, tickspeedlimit: 0, compositemode }]);
      assert.equal(request('source.get', [source.id, 'settings']).compositemode, compositemode);
      request('global.setOutputSource', [0, source.id]);
      try {
        await delay(100);
        assert.equal(request('source.get', [source.id, 'showing']), true);
        assert.equal(request('source.get', [source.id, 'width']), 0);
        assert.equal(request('source.get', [source.id, 'height']), 0);
      } finally {
        request('global.setOutputSource', [0, null]);
        request('source.release', [source.id]);
      }
      assert.equal(request('source.fromName', [name]), null);
      assert.throws(() => request('source.get', [source.id, 'name']), /invalid_reference/);
    }
    request('backend.destroy');
  } finally {
    if (connection) connection.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
