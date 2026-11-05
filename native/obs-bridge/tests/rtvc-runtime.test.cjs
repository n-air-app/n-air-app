const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const inputs = require('../patches/rtvc-inputs.json');
const runtime = process.env.OBS_BRIDGE_RUNTIME;
const official = process.env.OBS_BRIDGE_SUPPLIER === 'official';
const upstream = process.env.OBS_BRIDGE_SUPPLIER === 'upstream';
const runtimeRoot = (upstream || official) && runtime ? path.resolve(runtime, '..', '..') : runtime;
const installed = file => path.join(file.startsWith('obs-plugins\\') ? runtimeRoot : runtime, file);
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

// Read the PE tables without depending on an installed Visual Studio/LLVM toolchain.
function pe(file) {
  const bytes = readFileSync(file);
  const header = bytes.readUInt32LE(0x3c);
  assert.equal(bytes.toString('ascii', header, header + 4), 'PE\0\0');
  assert.equal(bytes.readUInt16LE(header + 4), 0x8664);
  const optional = header + 24;
  assert.equal(bytes.readUInt16LE(optional), 0x20b);
  const sections = optional + bytes.readUInt16LE(header + 20);
  function offset(rva) {
    for (let i = 0; i < bytes.readUInt16LE(header + 6); i++) {
      const section = sections + i * 40;
      const start = bytes.readUInt32LE(section + 12);
      const size = Math.max(bytes.readUInt32LE(section + 8), bytes.readUInt32LE(section + 16));
      if (rva >= start && rva < start + size) return bytes.readUInt32LE(section + 20) + rva - start;
    }
    throw new Error(`Unmapped PE RVA ${rva}`);
  }
  const string = position => bytes.toString('ascii', position, bytes.indexOf(0, position));
  const imports = new Map();
  const importsRva = bytes.readUInt32LE(optional + 120);
  if (importsRva) {
    for (let entry = offset(importsRva); bytes.readUInt32LE(entry + 12); entry += 20) {
      const name = string(offset(bytes.readUInt32LE(entry + 12)));
      const symbols = [];
      for (let thunk = offset(bytes.readUInt32LE(entry) || bytes.readUInt32LE(entry + 16)); bytes.readBigUInt64LE(thunk); thunk += 8) {
        const value = bytes.readBigUInt64LE(thunk);
        if (!(value & (1n << 63n))) symbols.push(string(offset(Number(value)) + 2));
      }
      imports.set(name.toLowerCase(), symbols);
    }
  }
  const delayImports = new Set();
  const delayRva = bytes.readUInt32LE(optional + 112 + 13 * 8);
  if (delayRva) {
    for (let entry = offset(delayRva); bytes.readUInt32LE(entry + 4); entry += 32) {
      assert.equal(bytes.readUInt32LE(entry) & 1, 1);
      delayImports.add(string(offset(bytes.readUInt32LE(entry + 4))).toLowerCase());
    }
  }
  const exports = new Set();
  const exportsRva = bytes.readUInt32LE(optional + 112);
  if (exportsRva) {
    const table = offset(exportsRva);
    const names = offset(bytes.readUInt32LE(table + 32));
    for (let i = 0; i < bytes.readUInt32LE(table + 24); i++) exports.add(string(offset(bytes.readUInt32LE(names + i * 4))));
  }
  return { imports, delayImports, exports };
}

test('deployed RTVC assets match fixed provenance and libobs imports', { skip: !runtime }, () => {
  const provenance = JSON.parse(readFileSync(path.join(runtime, 'rtvc-provenance.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(provenance.inputsSha256, digest(path.join(__dirname, '../patches/rtvc-inputs.json')));
  assert.equal(provenance.deployScriptSha256, digest(path.join(__dirname,
    official ? '../official/deploy-official-rtvc.ps1' : '../patches/deploy-mux-rtvc.ps1')));
  assert.equal(provenance.builtObsSha256, digest(path.join(runtime, 'obs.dll')));
  assert.deepEqual(provenance.files, inputs.files);
  for (const file of inputs.files) {
    const bytes = readFileSync(installed(file.destination));
    assert.equal(bytes.length, file.size, file.destination);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, file.destination);
  }
  const plugin = pe(installed('obs-plugins\\64bit\\nair-rtvc-source.dll'));
  const libobs = pe(path.join(runtime, 'obs.dll'));
  assert.equal(plugin.imports.get('obs.dll').length, 16);
  for (const name of plugin.imports.get('obs.dll')) assert.ok(libobs.exports.has(name), `Missing libobs ABI symbol: ${name}`);
  for (const name of ['obs_module_load', 'obs_module_ver', 'obs_module_set_pointer']) assert.ok(plugin.exports.has(name));
  const vvfx = pe(installed('obs-plugins\\64bit\\VVFX\\rtvc.vvfx'));
  assert.ok(vvfx.imports.has('mkl_sequential.2.dll'));
  assert.ok(pe(path.join(runtime, 'mkl_sequential.2.dll')).delayImports.has('mkl_core.2.dll'));
});

test('RTVC deploy rejects overlapping paths and changed inputs before copying', {
  skip: process.platform !== 'win32',
}, () => {
  const directory = path.join(__dirname, `.rtvc-deploy-${randomUUID()}`);
  const baseline = path.join(directory, 'baseline');
  const output = path.join(directory, 'runtime');
  const script = path.join(__dirname, '../patches/deploy-mux-rtvc.ps1');
  const muxInputs = require('../patches/mux-sdk-inputs.json');
  mkdirSync(path.join(baseline, 'obs-plugins', '64bit'), { recursive: true });
  mkdirSync(output);
  const separator = inputs.baselinePackage.lastIndexOf('@');
  writeFileSync(path.join(baseline, 'package.json'), JSON.stringify({
    name: inputs.baselinePackage.slice(0, separator), version: inputs.baselinePackage.slice(separator + 1),
  }));
  writeFileSync(path.join(baseline, inputs.files[0].source), 'changed input');
  writeFileSync(path.join(output, 'obs.dll'), 'test libobs');
  writeFileSync(path.join(output, 'obs-ffmpeg-mux.exe'), 'test mux');
  const provenance = {
    tag: muxInputs.tag, commit: muxInputs.commit, baselineObsSha256: muxInputs.baselineObsSha256,
    builtObsSha256: digest(path.join(output, 'obs.dll')),
    muxHelperSha256: digest(path.join(output, 'obs-ffmpeg-mux.exe')),
  };
  writeFileSync(path.join(output, 'mux-sdk-provenance.json'), JSON.stringify(provenance));
  function deploy(destination) {
    return spawnSync(process.env.RTVC_POWERSHELL || 'pwsh.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-BaselinePackage', baseline, '-OutputDir', destination], { encoding: 'utf8' });
  }
  try {
    const overlap = deploy(baseline);
    assert.notEqual(overlap.status, 0);
    assert.match(overlap.stderr, /output must be separate/);
    const changed = deploy(output);
    assert.notEqual(changed.status, 0);
    assert.match(changed.stderr, /Pinned RTVC input mismatch/);
    assert.equal(existsSync(path.join(output, inputs.files[0].destination)), false);
    assert.equal(existsSync(path.join(output, 'rtvc-provenance.json')), false);
    assert.equal(digest(path.join(output, 'obs.dll')), provenance.builtObsSha256);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('upstream RTVC deployment rejects a changed core before writing assets', {
  skip: !runtime || !upstream || process.platform !== 'win32',
}, () => {
  const directory = path.join(__dirname, `.rtvc-upstream-${randomUUID()}`);
  const output = path.join(directory, 'bin', '64bit');
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'obs.dll'), 'changed core');
  writeFileSync(path.join(output, 'obs-ffmpeg-mux.exe'), 'test mux');
  const pins = require('../../../scripts/obs-upstream-inputs.json');
  writeFileSync(path.join(output, 'upstream-runtime-provenance.json'), JSON.stringify({
    version: pins.source.tag, commit: pins.source.commit, obsSha256: 'changed',
    muxHelperSha256: digest(path.join(output, 'obs-ffmpeg-mux.exe')),
  }));
  try {
    const result = spawnSync(process.env.RTVC_POWERSHELL || 'pwsh.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(__dirname, '../patches/deploy-mux-rtvc.ps1'),
      '-BaselinePackage', path.resolve(__dirname, '../../../node_modules/obs-studio-node'),
      '-OutputDir', output, '-Upstream'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /verified upstream runtime/);
    assert.deepEqual(readdirSync(output).sort(), ['obs-ffmpeg-mux.exe', 'obs.dll', 'upstream-runtime-provenance.json']);
    assert.equal(existsSync(path.join(directory, 'obs-plugins')), false);
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('real RTVC VVFX capture properties edit restore and microphone meter', {
  skip: !runtime || process.env.RTVC_MICROPHONE_TEST !== '1', timeout: 90000,
}, async () => {
  const common = process.env.CommonProgramFiles || 'C:\\Program Files\\Common Files';
  assert.equal(existsSync(path.join(common, 'VVFX', 'rtvc.vvfx')), false,
    'This pinned-runtime test refuses a system VVFX override');
  const previousPath = process.env.PATH;
  const addon = require(process.env.OBS_BRIDGE_ADDON);
  const directory = path.join(__dirname, `.rtvc-${randomUUID()}`);
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
  const previousLog = process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
  let saved;
  try {
    for (let run = 0; run < 2; run++) {
      const log = path.join(directory, `backend-${run}.log`);
      process.env.NAIR_OBS_BRIDGE_STDERR_PATH = log;
      const events = [];
      let connection;
      process.env.PATH = `${runtime};${previousPath ?? ''}`;
      try {
        connection = addon.create(process.env.OBS_BRIDGE_BACKEND, [], body => {
          if (body === null) return;
          const event = JSON.parse(body);
          if (event.event === 'volmeter') events.push(...event.value);
        });
      } finally {
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
      }
      let sequence = 0;
      function request(operation, args = []) {
        const reply = JSON.parse(connection.request(JSON.stringify({
          version: 1, session: `rtvc-${run}`, sequence: ++sequence, operation, args,
        }), 30000));
        if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
        return reply.value;
      }
      try {
        assert.equal(request('backend.init', ['ja-JP', directory, runtime]), 0);
        assert.ok(request('source.types').includes('nair-rtvc-source'));
        const source = request('source.create', ['nair-rtvc-source', 'RTVC native acceptance', saved || { device: 0, primary_voice: 100 }]);
        const properties = request('source.properties', [source.id]);
        for (const name of ['device', 'latency', 'input_gain', 'output_gain', 'pitch_shift', 'pitch_shift_mode', 'pitch_snap', 'primary_voice', 'secondary_voice', 'amount']) {
          assert.ok(properties.some(property => property.name === name), `Missing property ${name}`);
        }
        assert.ok(properties.find(property => property.name === 'device').details.items.length > 0);
        assert.equal(properties.find(property => property.name === 'primary_voice').details.items.length, 110);
        if (!run) {
          request('source.update', [source.id, { primary_voice: 101, input_gain: 3, output_gain: -3, pitch_shift: 100 }]);
          request('source.save', [source.id]);
          saved = request('source.get', [source.id, 'settings']);
        }
        const updated = request('source.properties', [source.id]);
        for (const [name, value] of Object.entries({ primary_voice: 101, input_gain: 3, output_gain: -3, pitch_shift: 100 })) {
          assert.equal(updated.find(property => property.name === name).value, value);
        }
        assert.equal(request('source.get', [source.id, 'monitoringType']), 0);
        const meter = request('volmeter.create', [1]);
        request('volmeter.attach', [meter.id, source.id]);
        request('volmeter.subscribe');
        const deadline = Date.now() + 10000;
        while (!events.some(info => info.sourceName === 'RTVC native acceptance' && info.peak.some(level => Number.isFinite(level) && level > -65535))) {
          assert.ok(Date.now() < deadline, 'RTVC initialized but produced no non-stale microphone audio meter');
          await delay(50);
        }
        request('volmeter.unsubscribe');
        request('volmeter.destroy', [meter.id]);
        request('source.release', [source.id]);
        assert.equal(request('backend.destroy'), null);
        const text = readFileSync(log, 'utf8');
        for (const message of ['plugin loaded successfully (version 1.0.5)', 'protocol version: 1.0.1', 'version: 2.0.1', 'sample rate: 24000', 'rtvc start', 'rtvc stop', 'rtvc destroy']) assert.ok(text.includes(message), message);
        assert.doesNotMatch(text, /\[nair-rtvc-source\].*(?:failed|unable|Unable|could not|Could not)/);
      } finally {
        connection.close();
      }
    }
  } finally {
    if (previousLog === undefined) delete process.env.NAIR_OBS_BRIDGE_STDERR_PATH;
    else process.env.NAIR_OBS_BRIDGE_STDERR_PATH = previousLog;
    await delay(100);
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
