const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');

const runtime = process.env.OBS_BRIDGE_RUNTIME;
assert.ok(runtime, 'OBS_BRIDGE_RUNTIME is required');
process.env.PATH = `${runtime};${process.env.PATH}`;
const mode = process.env.OBS_PLUGIN_TEST;
assert.ok(['ndi', 'motion', 'missing'].includes(mode), 'valid OBS_PLUGIN_TEST is required');
const directory = fs.mkdtempSync(path.join(tmpdir(), 'nair-plugins-'));
const installed = process.env.NDI_RUNTIME_DIR_V5 ?? path.join(process.env.ProgramFiles || 'C:/Program Files', 'NDI', 'NDI 6 Runtime', 'v6');
// Explicit missing dependency must not accidentally discover an installed DLL.
process.env.NDI_RUNTIME_DIR_V5 = mode === 'missing' ? path.join(directory, 'absent-ndi') : installed;
const available = fs.existsSync(path.join(process.env.NDI_RUNTIME_DIR_V5, 'Processing.NDI.Lib.x64.dll'));
const addon = require(process.env.OBS_BRIDGE_ADDON);

test(`official plugins: ${mode}`, async () => {
  fs.writeFileSync(path.join(directory, 'basic.ini'), '[Video]\nBaseCX=320\nBaseCY=180\nOutputCX=320\nOutputCY=180\nFPSType=0\nFPSCommon=30\n');
  let connection;
  let sequence = 0;
  function request(operation, args = []) {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'plugins-runtime-test', sequence: current, operation, args,
    }), 10000));
    assert.equal(reply.session, 'plugins-runtime-test');
    assert.equal(reply.sequence, current);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return reply.value;
  }
  try {
    connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
    assert.equal(request('backend.init', ['ja-JP', directory, runtime]), 0);
    assert.ok(request('transition.types').includes('motion_transition'), 'motion must always register');
    if (mode === 'motion') {
      const transition = request('transition.create', ['motion_transition', 'motion load check', {}]);
      assert.equal(transition.kind, 'transition');
      const defaults = request('source.properties', [transition.id]);
      assert.equal(defaults.find(property => property.name === 'bezier_x').value, 0);
      assert.equal(defaults.find(property => property.name === 'bezier_y').value, 0);
      request('source.update', [transition.id, { bezier_x: 0.25, bezier_y: -0.25 }]);
      const updated = request('source.get', [transition.id, 'settings']);
      assert.equal(updated.bezier_x, 0.25);
      assert.equal(updated.bezier_y, -0.25);
      request('source.release', [transition.id]);
    } else {
      const registered = request('source.types').includes('ndi_source');
      assert.equal(registered, available, available ? 'installed NDI must load, never skip' : 'missing external NDI must not register');
      if (available) {
        const source = request('source.create', ['ndi_source', 'empty NDI load check', { ndi_source_name: '' }]);
        assert.equal(source.kind, 'input');
        assert.equal(request('source.get', [source.id, 'showing']), false);
        const defaults = request('source.properties', [source.id]);
        assert.equal(defaults.find(property => property.name === 'ndi_sync').value, 2);
        assert.equal(defaults.find(property => property.name === 'ndi_audio').value, true);
        request('source.update', [source.id, { ndi_source_name: '', ndi_sync: 0, ndi_audio: false }]);
        const deadline = Date.now() + 3000;
        let updated = request('source.get', [source.id, 'settings']);
        while (updated.ndi_sync !== 2 && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 10));
          updated = request('source.get', [source.id, 'settings']);
        }
        assert.equal(updated.ndi_sync, 2);
        assert.equal(updated.ndi_audio, false);
        assert.equal(updated.ndi_source_name, '');
        request('source.release', [source.id]);
      }
    }
    request('backend.destroy');
  } finally {
    if (connection) connection.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
