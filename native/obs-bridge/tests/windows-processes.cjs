'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Test-only OS observation: no production/debug RPC, shell or interpolated WMI query.
// capture-hardware.test.cjs separately retains its consent-gated PowerShell/WPF
// pattern window and WAV player; those fixtures are not process observation.
function windowsProcesses() {
  assert.equal(process.platform, 'win32', 'Process observation requires Windows');
  assert.ok(process.env.SystemRoot && path.isAbsolute(process.env.SystemRoot), 'Missing absolute SystemRoot');
  const executable = path.join(process.env.SystemRoot, 'System32', 'cscript.exe');
  const output = execFileSync(executable, [
    '//Nologo', '//B', '//E:JScript', path.join(__dirname, 'windows-processes-wmi.js'),
  ], { encoding: 'utf8', timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  const processes = JSON.parse(output);
  assert.ok(Array.isArray(processes), 'WMI must return a process array');
  for (const entry of processes) {
    assert.ok(Number.isSafeInteger(entry.ProcessId) && entry.ProcessId >= 0, 'Invalid process PID');
    assert.ok(Number.isSafeInteger(entry.ParentProcessId) && entry.ParentProcessId >= 0, 'Invalid parent PID');
    assert.equal(typeof entry.Name, 'string', 'Invalid process name');
  }
  return processes;
}

module.exports = { windowsProcesses };
