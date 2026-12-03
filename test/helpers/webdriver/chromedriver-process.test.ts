import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { ChromedriverProcess } from './chromedriver-process';

test('ChromeDriver instances own distinct ports and stop their complete process trees', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'nair-driver-test-'));
  const drivers = [0, 1].map(() => new ChromedriverProcess(process.execPath, [
    path.join(__dirname, 'chromedriver-fixture.js'),
  ]));
  try {
    // Allocate sequentially to avoid testing the OS port-allocation race.
    for (const [index, driver] of drivers.entries()) {
      await driver.start({ ...process.env, CHROMEDRIVER_TEST_PIDS: path.join(directory, `${index}.json`) });
    }
    assert.notEqual(drivers[0].port, drivers[1].port);
    for (const [index, driver] of drivers.entries()) {
      const pids: number[] = JSON.parse(readFileSync(path.join(directory, `${index}.json`), 'utf8'));
      await Promise.all([driver.stop(), driver.stop()]);
      await driver.stop();
      for (const pid of pids) {
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
    }
  } finally {
    await Promise.all(drivers.map(driver => driver.stop()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Missing ChromeDriver executable reports spawn failure instead of readiness timeout', async () => {
  const driver = new ChromedriverProcess(path.join(os.tmpdir(), 'nair-nonexistent-driver', 'chromedriver.exe'));
  try {
    await assert.rejects(driver.start(process.env), { code: 'ENOENT' });
  } finally {
    await driver.stop();
  }
});

test('ChromeDriver exiting before readiness fails without connecting to another driver', async () => {
  const driver = new ChromedriverProcess(process.execPath, ['-e', 'process.exit(7)', '--']);
  try {
    await assert.rejects(driver.start(process.env), /ChromeDriver exited before readiness \(code=7/);
  } finally {
    await driver.stop();
  }
});
