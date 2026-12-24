import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { getBackendLogForReport, configureBackendLog, configureBackendCrashDirectory, watchRenderer } = require('./bridge-crash');

function setup(response = 1) {
  const window = { webContents: new EventEmitter() };
  const app = { relaunch: jest.fn(), exit: jest.fn() };
  const dialog = { showMessageBox: jest.fn().mockResolvedValue({ response }) };
  const report = jest.fn();
  let closing = false;
  const onGone = watchRenderer(window, { app, dialog, report, isClosing: () => closing });
  return { window, app, dialog, report, onGone, close: () => { closing = true; } };
}

test('each startup gets a unique local-only path for native CREATE_NEW, ignoring overrides', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-backend-log-'));
  try {
    const env = { NAIR_OBS_BRIDGE_STDERR_PATH: 'inherited' };
    const first = configureBackendLog(directory, env);
    fs.writeFileSync(first, 'private log', { flag: 'wx' });
    const second = configureBackendLog(directory, env);
    expect(second).not.toBe(first);
    expect(path.dirname(second)).toBe(path.join(directory, 'Logs', 'obs-backend'));
    expect(fs.existsSync(second)).toBe(false);
    expect(fs.readFileSync(first, 'utf8')).toBe('private log');
    expect(env.NAIR_OBS_BRIDGE_STDERR_PATH).toBe(second);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('dump directory is inside the isolated userData and overrides inherited paths', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-crash-'));
  try {
    const env = { NAIR_OBS_BRIDGE_CRASH_DIR: 'untrusted' };
    configureBackendCrashDirectory(directory, env);
    expect(env.NAIR_OBS_BRIDGE_CRASH_DIR).toBe(path.join(directory, 'CrashDumps', 'obs-backend'));
    expect(fs.statSync(env.NAIR_OBS_BRIDGE_CRASH_DIR).isDirectory()).toBe(true);
    expect(fs.readdirSync(env.NAIR_OBS_BRIDGE_CRASH_DIR)).toEqual([]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('OBS log report returns only plugin load results, never other backend log lines', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-backend-log-'));
  try {
    const failed = "LoadLibrary failed for 'C:/obs-plugins/64bit/nair-rtvc-source.dll': A dynamic link library (DLL) initialization routine failed.";
    const vvfx = '[nair-rtvc-source] failed to load rtvc.vvfx';
    const file = path.join(directory, 'backend.log');
    fs.writeFileSync(file, [
      'Loading up D3D11 on adapter',
      `${failed}\r`,
      ' (1114)',
      vvfx,
      "[rtmp stream: 'x'] Connecting to RTMP URL rtmp://example/secret-key",
      "settings: LoadLibrary failed for 'secret-key'",
    ].join('\n'));
    expect(getBackendLogForReport({ NAIR_OBS_BRIDGE_STDERR_PATH: file }).data).toBe(`${failed}\n${vvfx}`);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('OBS log report is an empty string when the backend log is not available', () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(getBackendLogForReport({}).data).toBe('');
    expect(getBackendLogForReport({ NAIR_OBS_BRIDGE_STDERR_PATH: 'C:\\missing\\backend.log' }).data).toBe('');
  } finally { log.mockRestore(); }
});

test('stderr directory failure fails closed and clears inherited destination', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-backend-log-'));
  try {
    const file = path.join(directory, 'file');
    fs.writeFileSync(file, '');
    const env: Record<string, string> = { NAIR_OBS_BRIDGE_STDERR_PATH: 'inherited' };
    expect(() => configureBackendLog(file, env)).toThrow();
    expect(env.NAIR_OBS_BRIDGE_STDERR_PATH).toBeUndefined();
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('directory failure disables dump capture rather than using an inherited path', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-crash-'));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const file = path.join(directory, 'file');
    fs.writeFileSync(file, '');
    const env: Record<string, string> = { NAIR_OBS_BRIDGE_CRASH_DIR: 'untrusted' };
    configureBackendCrashDirectory(file, env);
    expect(env.NAIR_OBS_BRIDGE_CRASH_DIR).toBeUndefined();
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('renderer failure reports and offers restart only once', async () => {
  const { onGone, app, dialog, report } = setup(0);
  const details = { reason: 'crashed', exitCode: -1 };
  await Promise.all([onGone(null, details), onGone(null, details)]);
  expect(report).toHaveBeenCalledWith(details);
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  expect(app.relaunch).toHaveBeenCalledTimes(1);
  expect(app.exit).toHaveBeenCalledWith(1);
});

test('main and child failures share a single restart prompt', async () => {
  const { app, dialog, report } = setup();
  const state = { handling: false };
  const options = { app, dialog, report, state, isClosing: () => false };
  const main = watchRenderer({ webContents: new EventEmitter() }, options);
  const child = watchRenderer({ webContents: new EventEmitter() }, options);
  await Promise.all([main(null, { reason: 'crashed' }), child(null, { reason: 'crashed' })]);
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  expect(app.exit).toHaveBeenCalledTimes(1);
});

test('exit choice does not relaunch', async () => {
  const { onGone, app } = setup();
  await onGone(null, { reason: 'oom', exitCode: 1 });
  expect(app.relaunch).not.toHaveBeenCalled();
  expect(app.exit).toHaveBeenCalledWith(1);
});

test('clean exits and expected shutdown do not show a dialog', async () => {
  const { onGone, close, app, dialog } = setup();
  await onGone(null, { reason: 'clean-exit', exitCode: 0 });
  close();
  await onGone(null, { reason: 'killed', exitCode: 1 });
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  expect(app.exit).not.toHaveBeenCalled();
});

test('failed reporting or dialog still exits', async () => {
  const { onGone, app, dialog, report } = setup();
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  report.mockImplementation(() => { throw new Error('report failed'); });
  dialog.showMessageBox.mockRejectedValue(new Error('dialog failed'));
  try {
    await onGone(null, { reason: 'crashed', exitCode: 1 });
    expect(app.exit).toHaveBeenCalledWith(1);
  } finally {
    log.mockRestore();
  }
});
