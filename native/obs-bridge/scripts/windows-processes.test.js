'use strict';

jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));
const { execFileSync } = require('node:child_process');
const { windowsProcesses } = require('../tests/windows-processes.cjs');

test('Windows process observation does not suppress WScript JSON output with batch mode', () => {
  const entries = [{ ProcessId: 123, ParentProcessId: 45, Name: 'synthetic-backend.exe' }];
  execFileSync.mockReturnValue(JSON.stringify(entries));
  expect(windowsProcesses()).toEqual(entries);
  expect(execFileSync).toHaveBeenCalledWith(
    expect.stringMatching(/cscript\.exe$/),
    ['//Nologo', '//E:JScript', expect.stringMatching(/windows-processes-wmi\.js$/)],
    expect.objectContaining({ windowsHide: true, timeout: 15000 }),
  );
});
