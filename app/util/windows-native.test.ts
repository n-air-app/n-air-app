import path from 'path';

jest.mock('@electron/remote', () => ({
  app: { getAppPath: () => 'C:\\N Air\\resources\\app.asar' },
  process: { env: {} },
  require: jest.fn(() => ({ getKeyHook: jest.fn(() => ({ native: true })) })),
}));

beforeEach(() => jest.resetModules());

test('detects explicit opt-in including an invalid empty path', () => {
  const remote = require('@electron/remote');
  const util = require('./windows-native');
  expect(util.isWindowsNativeEnabled()).toBe(false);
  remote.process.env.NAIR_WINDOWS_ADDON = '';
  expect(util.isWindowsNativeEnabled()).toBe(true);
});

test('gets the addon through the main-owned wrapper rather than loading .node in the renderer', () => {
  const remote = require('@electron/remote');
  const util = require('./windows-native');
  expect(util.getWindowsNative()).toEqual({ native: true });
  expect(remote.require).toHaveBeenCalledWith(path.join(
    'C:\\N Air\\resources\\app.asar', 'main-process', 'windows-native.js',
  ));
});

test('returns the Chromium constructor when supported', () => {
  const util = require('./windows-native');
  const constructor = jest.fn();
  Object.defineProperty(globalThis, 'EyeDropper', { configurable: true, value: constructor });
  expect(util.getEyeDropper()).toBe(constructor);
  Reflect.deleteProperty(globalThis, 'EyeDropper');
  expect(util.getEyeDropper()).toBeUndefined();
});
