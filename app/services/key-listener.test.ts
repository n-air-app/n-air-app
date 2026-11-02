import path from 'path';

jest.mock('@electron/remote', () => ({
  app: { getAppPath: () => 'C:\\N Air\\resources\\app.asar' },
  process: { env: {} },
  require: jest.fn(() => ({ registerCallback: jest.fn(() => true) })),
}));

beforeEach(() => jest.resetModules());

test('loads libuiohook from the application directory instead of the Electron entry module', () => {
  const remote = require('@electron/remote');
  const { KeyListenerService } = require('./key-listener');
  const instance = KeyListenerService.instance();
  expect(remote.require).toHaveBeenCalledWith(path.join(
    'C:\\N Air\\resources\\app.asar', 'node_modules', 'node-libuiohook',
  ));
  expect(instance.register({ key: '65', eventType: 'registerKeydown', modifiers: {} })).toBe(true);
});

test('opt-in shares namespaces and unregisters only the final binding', () => {
  const remote = require('@electron/remote');
  remote.process.env.NAIR_WINDOWS_ADDON = 'C:\\native\\nair_windows.node';
  const hook = { registerCallback: jest.fn((_binding: any) => true), unregisterCallback: jest.fn() };
  remote.require.mockReturnValue({ getKeyHook: () => hook });
  const { KeyListenerService } = require('./key-listener');
  const instance = KeyListenerService.instance();
  const first = { key: 'KeyA', eventType: 'registerKeydown', modifiers: {}, callback: jest.fn() };
  const second = { ...first, callback: jest.fn() };
  instance.register(first, 'first');
  instance.register(second, 'second');
  expect(hook.registerCallback).toHaveBeenCalledTimes(1);
  const callback = hook.registerCallback.mock.calls[0][0].callback;
  callback();
  expect(first.callback).toHaveBeenCalledTimes(1);
  expect(second.callback).toHaveBeenCalledTimes(1);
  instance.unregister(first, 'first');
  expect(hook.unregisterCallback).not.toHaveBeenCalled();
  instance.unregister(second, 'second');
  expect(hook.unregisterCallback).toHaveBeenCalledWith(second);
  expect(() => callback()).not.toThrow();
  instance.register(first, 'first');
  expect(hook.registerCallback).toHaveBeenCalledTimes(2);
  callback();
  expect(first.callback).toHaveBeenCalledTimes(1);
});

test('opt-in wrapper failure propagates without loading the legacy dependency', () => {
  const remote = require('@electron/remote');
  remote.process.env.NAIR_WINDOWS_ADDON = 'C:\\native\\missing.node';
  remote.require.mockImplementation(() => { throw new Error('explicit addon failure'); });
  const { KeyListenerService } = require('./key-listener');
  expect(() => KeyListenerService.instance()).toThrow('explicit addon failure');
  expect(remote.require).toHaveBeenCalledTimes(1);
});

test('legacy mode retains individual-unbinding workaround', () => {
  const remote = require('@electron/remote');
  const hook = { registerCallback: jest.fn(() => true), unregisterCallback: jest.fn() };
  remote.require.mockReturnValue(hook);
  const { KeyListenerService } = require('./key-listener');
  const instance = KeyListenerService.instance();
  const binding = { key: 'KeyA', eventType: 'registerKeydown', modifiers: {} };
  instance.register(binding);
  instance.unregister(binding);
  expect(hook.unregisterCallback).not.toHaveBeenCalled();
});
