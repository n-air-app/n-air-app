import path from 'path';

jest.mock('@electron/remote', () => ({
  app: { getAppPath: () => 'C:\\N Air\\resources\\app.asar' },
  require: jest.fn(() => ({ getKeyHook: () => ({ registerCallback: jest.fn(() => true) }) })),
}));

beforeEach(() => jest.resetModules());

test('always gets the Windows addon through the main-owned wrapper', () => {
  const remote = require('@electron/remote');
  const { KeyListenerService } = require('./key-listener');
  const instance = KeyListenerService.instance();
  expect(remote.require).toHaveBeenCalledWith(path.join(
    'C:\\N Air\\resources\\app.asar', 'main-process', 'windows-native.js',
  ));
  expect(remote.require).toHaveBeenCalledTimes(1);
  expect(instance.register({ key: '65', eventType: 'registerKeydown', modifiers: {} })).toBe(true);
});

test('shares namespaces and unregisters only the final binding', () => {
  const remote = require('@electron/remote');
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

test('wrapper failure propagates without attempting another load', () => {
  const remote = require('@electron/remote');
  remote.require.mockImplementation(() => { throw new Error('explicit addon failure'); });
  const { KeyListenerService } = require('./key-listener');
  expect(() => KeyListenerService.instance()).toThrow('explicit addon failure');
  expect(remote.require).toHaveBeenCalledTimes(1);
});

test('unregisterAll removes only its namespace and ignores late events after the final removal', () => {
  const remote = require('@electron/remote');
  const hook = { registerCallback: jest.fn((_binding: any) => true), unregisterCallback: jest.fn() };
  remote.require.mockReturnValue({ getKeyHook: () => hook });
  const { KeyListenerService } = require('./key-listener');
  const instance = KeyListenerService.instance();
  const binding = { key: 'KeyA', eventType: 'registerKeydown', modifiers: {}, callback: jest.fn() };
  instance.register(binding);
  instance.register(binding, 'other');
  const callback = hook.registerCallback.mock.calls[0][0].callback;
  instance.unregisterAll();
  expect(hook.unregisterCallback).not.toHaveBeenCalled();
  callback();
  expect(binding.callback).toHaveBeenCalledTimes(1);
  instance.unregisterAll('other');
  expect(hook.unregisterCallback).toHaveBeenCalledTimes(1);
  expect(instance.bindings).toEqual({});
  callback();
  expect(binding.callback).toHaveBeenCalledTimes(1);
});

test('invalid and rejected bindings do not retain callbacks', () => {
  const remote = require('@electron/remote');
  const hook = { registerCallback: jest.fn(() => false), unregisterCallback: jest.fn() };
  remote.require.mockReturnValue({ getKeyHook: () => hook });
  const instance = require('./key-listener').KeyListenerService.instance();
  expect(instance.register({ key: '', eventType: 'registerKeydown', modifiers: {} })).toBeUndefined();
  expect(hook.registerCallback).not.toHaveBeenCalled();
  expect(instance.register({ key: 'KeyA', eventType: 'registerKeydown', modifiers: {} })).toBeUndefined();
  expect(instance.bindings).toEqual({});
});
