'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('Electron main and renderer load the addon, reenter callbacks and disconnect', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'obs-bridge-electron-'));
  try {
    const log = path.join(directory, 'result.log');
    const env = { ...process.env, OBS_BRIDGE_LOG: log };
    delete env.ELECTRON_RUN_AS_NODE;
    const exit = await new Promise((resolve, reject) => {
      const child = spawn(process.env.OBS_BRIDGE_ELECTRON, [
        path.join(__dirname, 'electron.cjs'), `--user-data-dir=${directory}`,
      ], { env, stdio: 'pipe' });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      const timer = setTimeout(() => { child.kill(); }, 25000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => { clearTimeout(timer); resolve({ code, output }); });
    });
    assert.equal(exit.code, 0, exit.output);
    const results = (await fs.readFile(log, 'utf8')).split('\n')
      .filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    assert.deepEqual(results.map(result => result.processType), ['browser', 'renderer']);
    assert.ok(results.every(result => result.passed));
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
