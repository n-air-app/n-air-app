const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');

test('official VST registers as audio filter, preserves legacy settings and drains release', () => {
  const runtime = process.env.OBS_BRIDGE_RUNTIME;
  assert.ok(runtime);
  process.env.PATH = `${runtime};${process.env.PATH}`;
  const addon = require(process.env.OBS_BRIDGE_ADDON);
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'nair-vst-'));
  let connection;
  let sequence = 0;
  const request = (operation, args = [], ok = true) => {
    const current = ++sequence;
    const reply = JSON.parse(connection.request(JSON.stringify({
      version: 1, session: 'vst-runtime', sequence: current, operation, args,
    }), 10000));
    assert.equal(reply.sequence, current);
    assert.equal(reply.session, 'vst-runtime');
    assert.equal(reply.ok, ok, JSON.stringify(reply.error));
    return ok ? reply.value : reply.error;
  };
  try {
    fs.writeFileSync(path.join(directory, 'basic.ini'),
      '[Video]\nBaseCX=320\nBaseCY=180\nOutputCX=320\nOutputCY=180\nFPSType=0\nFPSCommon=30\n');
    connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], () => {});
    assert.equal(request('backend.init', ['en-US', directory, runtime]), 0);
    assert.ok(request('filter.types').includes('vst_filter'));
    assert.ok(!request('source.types').includes('vst_filter'));
    const legacy = { plugin_path: '', chunk_data_v3: 'preserve-not-a-stock-chunk',
      chunk_hash_v3: 'legacy-hash', open_when_active_vst_settings: true };
    const filter = request('filter.create', ['vst_filter', 'empty owned VST', legacy]);
    assert.equal(filter.kind, 'filter');
    const properties = request('source.properties', [filter.id]);
    assert.ok(properties.some(property => property.name === 'plugin_path'));
    for (const name of ['open_vst_settings', 'close_vst_settings', 'open_when_active_vst_settings']) {
      const property = properties.find(entry => entry.name === name);
      assert.ok(property, name);
      if (name === 'open_when_active_vst_settings') {
        assert.equal(property.visible, true, name);
        assert.equal(property.enabled, true, name);
      }
    }
    request('source.propertyClicked', [filter.id, 'open_vst_settings']);
    request('source.update', [filter.id, { open_when_active_vst_settings: true }]);
    const settings = request('source.get', [filter.id, 'settings']);
    assert.equal(settings.open_when_active_vst_settings, true);
    assert.equal(settings.chunk_data_v3, legacy.chunk_data_v3);
    assert.equal(settings.chunk_hash_v3, legacy.chunk_hash_v3);
    request('source.update', [filter.id, { open_when_active_vst_settings: false }]);
    // Load only the DLL built from the owned fixture. Never an installed plugin.
    assert.ok(path.isAbsolute(process.env.OBS_VST_FIXTURE));
    request('source.update', [filter.id, { plugin_path: process.env.OBS_VST_FIXTURE }]);
    request('source.save', [filter.id]);
    assert.equal(request('source.get', [filter.id, 'settings']).chunk_data_v3, legacy.chunk_data_v3);
    request('source.update', [filter.id, { plugin_path: '' }]);
    request('source.release', [filter.id]);
    // Leave a loaded effect alive until backend.destroy to exercise queue/Qt order.
    request('filter.create', ['vst_filter', 'shutdown owned VST', { plugin_path: process.env.OBS_VST_FIXTURE }]);
    request('backend.destroy');
  } finally {
    if (connection) connection.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
