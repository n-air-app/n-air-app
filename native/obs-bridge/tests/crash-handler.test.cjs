'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const fixture = process.env.OBS_BRIDGE_CRASH_FIXTURE;
const root = process.env.OBS_BRIDGE_CRASH_TEST_ROOT;
assert.ok(fixture, 'Set OBS_BRIDGE_CRASH_FIXTURE');
assert.ok(root && path.isAbsolute(root), 'Set an absolute project build directory for crash tests');

const scenarios = [
  { name: 'seh', mode: 'seh', destination: 'directory', dump: true },
  { name: 'thread-seh', mode: 'thread-seh', destination: 'directory', dump: true },
  { name: 'libobs-fatal', mode: 'libobs-fatal', destination: 'directory', dump: true, code: 0xE04E4149 },
  { name: 'normal', mode: 'normal', destination: 'directory', normal: true },
  { name: 'unset', mode: 'seh', destination: 'unset' },
  { name: 'relative', mode: 'seh', destination: 'relative', diagnostic: /directory must be an absolute local drive path/ },
  { name: 'network', mode: 'seh', destination: 'network', diagnostic: /directory must be an absolute local drive path/ },
  { name: 'missing', mode: 'seh', destination: 'missing', diagnostic: /cannot access directory/ },
  { name: 'file', mode: 'seh', destination: 'file', diagnostic: /destination is not a directory/ },
  { name: 'write-failure', mode: 'removed-directory', destination: 'directory', diagnostic: /cannot create file/ },
];

function validateDump(filename, expectedCode) {
  const bytes = fs.readFileSync(filename);
  assert.ok(bytes.length >= 32, 'Minidump header exists');
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'MDMP');
  const streams = bytes.readUInt32LE(8);
  const directory = bytes.readUInt32LE(12);
  assert.ok(streams > 0 && directory + streams * 12 <= bytes.length);
  let foundException = false;
  for (let i = 0; i < streams; ++i) {
    const entry = directory + i * 12;
    const size = bytes.readUInt32LE(entry + 4);
    const rva = bytes.readUInt32LE(entry + 8);
    assert.ok(rva + size <= bytes.length, 'Stream is inside the dump');
    if (bytes.readUInt32LE(entry) === 6) {
      assert.ok(size >= 12);
      assert.equal(bytes.readUInt32LE(rva + 8), expectedCode, 'Exception context preserves the crash code');
      foundException = true;
    }
  }
  assert.ok(foundException, 'Exception stream is present');
}

for (const scenario of scenarios) {
  test(`local crash dump: ${scenario.name}`, () => {
    fs.mkdirSync(root, { recursive: true });
    const workspace = path.join(root, `crash-${scenario.name}-${randomUUID()}`);
    const directory = path.join(workspace, 'ローカルダンプ');
    fs.mkdirSync(workspace);
    let destination;
    if (scenario.destination === 'directory') {
      fs.mkdirSync(directory);
      destination = directory;
    } else if (scenario.destination === 'missing') {
      destination = directory;
    } else if (scenario.destination === 'relative') {
      fs.mkdirSync(directory);
      destination = path.relative(workspace, directory);
    } else if (scenario.destination === 'network') {
      destination = '\\\\server\\share\\crash-dumps';
    } else if (scenario.destination === 'file') {
      destination = path.join(workspace, 'not-a-directory');
      fs.writeFileSync(destination, 'unchanged');
    }
    const env = { ...process.env };
    delete env.NAIR_OBS_BRIDGE_CRASH_DIR;
    if (destination !== undefined) env.NAIR_OBS_BRIDGE_CRASH_DIR = destination;
    try {
      const result = spawnSync(fixture, [scenario.mode], {
        env, cwd: workspace, encoding: 'utf8', timeout: 15000, windowsHide: true,
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.notEqual(result.status, null);
      const code = scenario.normal ? 0 : (scenario.code ?? 0xC0000005);
      assert.equal(result.status >>> 0, code, 'Crash must not become a successful exit');
      if (scenario.diagnostic) assert.match(result.stderr, scenario.diagnostic);
      else assert.equal(result.stderr, scenario.mode === 'libobs-fatal' ?
        'OBS bridge crash dump: libobs fatal error (Windows error 574)\n' : '');
      const files = fs.readdirSync(workspace, { recursive: true }).filter(name => name.endsWith('.mdmp'));
      assert.equal(files.length, scenario.dump ? 1 : 0);
      if (scenario.dump) {
        assert.equal(path.dirname(path.join(workspace, files[0])), directory);
        validateDump(path.join(workspace, files[0]), code);
      }
      if (scenario.destination === 'file') assert.equal(fs.readFileSync(destination, 'utf8'), 'unchanged');
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
}
