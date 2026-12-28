'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('Display renders into a real Electron HWND and shuts down before OBS', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'obs-bridge-display-'));
  try {
    await fs.writeFile(path.join(directory, 'basic.ini'), '[Audio]\nDisableAudioDucking=false\n');
    const log = path.join(directory, 'result.json');
    const env = { ...process.env, OBS_BRIDGE_LOG: log, OBS_BRIDGE_CONFIG: directory };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.env.OBS_BRIDGE_ELECTRON, [
        path.join(__dirname, 'display-electron.cjs'), `--user-data-dir=${directory}`,
      ], { env, stdio: 'pipe' });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      const timer = setTimeout(() => { child.kill(); }, 40000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => { clearTimeout(timer); resolve({ code, output }); });
    });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(JSON.parse(await fs.readFile(log, 'utf8')), { passed: true });
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
