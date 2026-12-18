import { execFileSync } from 'node:child_process';

import type { IFontDescriptor } from './system-fonts';

jest.mock('node:child_process');
let mockExec = jest.mocked(execFileSync);
const descriptor: IFontDescriptor = {
  path: 'C:\\Users\\test\\AppData\\Local\\Microsoft\\Windows\\Fonts\\日本語.ttf',
  postscriptName: '', family: '日本語フォント', style: '標準', weight: 400, width: 5,
  italic: false, oblique: false, monospace: false,
};
const originalRoot = process.env.SystemRoot;
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

function payload(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function enumerate(): IFontDescriptor[] {
  return require('./system-fonts').getAvailableFontsSync();
}

beforeEach(() => {
  jest.resetModules();
  mockExec = jest.mocked(require('node:child_process').execFileSync);
  mockExec.mockReset();
  process.env.SystemRoot = 'C:\\Windows';
  Object.defineProperty(process, 'platform', { value: 'win32' });
  mockExec.mockReturnValue(payload([descriptor]));
});

afterAll(() => {
  if (originalRoot === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = originalRoot;
  Object.defineProperty(process, 'platform', originalPlatform);
});

test('preserves Unicode, includes user fonts, caches success without exposing mutable state', () => {
  const first = enumerate();
  expect(first).toEqual([descriptor]);
  first[0].family = 'modified';
  first.push(descriptor);
  expect(enumerate()).toEqual([descriptor]);
  expect(mockExec).toHaveBeenCalledTimes(1);
});

test('uses bounded noninteractive absolute PowerShell execution without a shell', () => {
  enumerate();
  const [executable, args, options] = mockExec.mock.calls[0];
  expect(executable).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  expect(args).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand']));
  expect(options).toMatchObject({ timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8', windowsHide: true, shell: false });
  const script = Buffer.from(args![args!.length - 1], 'base64').toString('utf16le');
  expect(script).toContain('SystemFontFamilies');
  expect(script).toContain('StyleSimulations]::None');
  expect(script).toContain('Win32FamilyNames');
  expect(script).toContain('Win32FaceNames');
  expect(script).not.toContain('$env:WINDIR');
  expect(script).not.toContain('modified');
});

test('accepts an optional output BOM and whitespace without corrupting Unicode', () => {
  mockExec.mockReturnValue('\uFEFF' + payload([descriptor]) + '\r\n');
  expect(enumerate()).toEqual([descriptor]);
});

test('deduplicates identical physical faces, preserving distinct styles', () => {
  mockExec.mockReturnValue(payload([descriptor, { ...descriptor, path: descriptor.path.toUpperCase() },
    { ...descriptor, style: 'Bold', weight: 700 }]));
  expect(enumerate()).toHaveLength(2);
});

test.each(['not base64', payload({}), payload([]), payload([{ ...descriptor, weight: '400' }]),
  payload([{ ...descriptor, italic: 0 }]), payload([{ ...descriptor, family: '' }]),
  payload([{ ...descriptor, path: 'relative.ttf' }]), payload([{ ...descriptor, width: 10 }]),
  Buffer.from('broken json').toString('base64')])('fails clearly on invalid output %s', output => {
  mockExec.mockReturnValue(output);
  expect(enumerate).toThrow('Failed to enumerate installed Windows fonts using WPF');
});

test('does not cache failures or silently fall back to a native module', () => {
  mockExec.mockImplementationOnce(() => { throw new Error('ETIMEDOUT'); });
  expect(enumerate).toThrow('Failed to enumerate installed Windows fonts using WPF');
  expect(enumerate()).toEqual([descriptor]);
  expect(mockExec).toHaveBeenCalledTimes(2);
});

test('rejects unsupported platforms and nonabsolute SystemRoot before launching', () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  expect(enumerate).toThrow('requires Windows');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  process.env.SystemRoot = 'Windows';
  expect(enumerate).toThrow('absolute Windows path');
  expect(mockExec).not.toHaveBeenCalled();
});
