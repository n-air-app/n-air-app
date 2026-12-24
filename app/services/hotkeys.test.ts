import type { IKeyBinding } from 'services/key-listener';
import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/core/service-helper', () => ({ ServiceHelper: () => (target: unknown) => target }));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/scenes', () => ({}));
jest.mock('services/sources', () => ({}));
jest.mock('services/streaming', () => ({}));
jest.mock('services/transitions', () => ({}));
jest.mock('services/customization', () => ({}));
jest.mock('services/nicolive-program/nicolive-program', () => ({}));
jest.mock('util/windows-native', () => ({ getWindowsNative: jest.fn() }));

const setup = createSetupFunction();

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

test.each([
  { meta: false, shift: true, ctrl: true, alt: false },
  { shift: true, ctrl: true },
])('equivalent modifiers %j dispatch every action on both down and up', (modifiers) => {
  const hook = {
    registerCallback: jest.fn((_binding: IKeyBinding) => true),
    unregisterCallback: jest.fn(),
  };
  require('util/windows-native').getWindowsNative.mockReturnValue(hook);
  const listener = require('./key-listener').KeyListenerService.instance();
  const subscribe = jest.fn();
  setup({
    injectee: {
      ScenesService: {
        sceneAdded: { subscribe },
        sceneRemoved: { subscribe },
        itemAdded: { subscribe },
        itemRemoved: { subscribe },
      },
      SourcesService: { sourceAdded: { subscribe }, sourceRemoved: { subscribe } },
      KeyListenerService: {
        register: jest.fn((binding: IKeyBinding) => listener.register(binding)),
        unregisterAll: jest.fn(() => listener.unregisterAll()),
      },
    },
  });
  const instance = require('./hotkeys').HotkeysService.instance();
  const firstBinding = {
    key: 'KeyA', modifiers: { alt: false, ctrl: true, shift: true, meta: false },
  };
  const secondBinding = { modifiers, key: 'KeyA' };
  const actions = [
    { downHandler: jest.fn(), upHandler: jest.fn() },
    { downHandler: jest.fn(), upHandler: jest.fn() },
  ];
  jest.spyOn(instance, 'getHotkeys').mockReturnValue([
    { bindings: [firstBinding], action: actions[0] },
    { bindings: [secondBinding], action: actions[1] },
  ]);

  instance.bindHotkeys();

  expect(hook.registerCallback).toHaveBeenCalledTimes(2);
  const down = hook.registerCallback.mock.calls.find(([binding]) => binding.eventType === 'registerKeydown')![0];
  const up = hook.registerCallback.mock.calls.find(([binding]) => binding.eventType === 'registerKeyup')![0];
  expect(down.modifiers).toBe(firstBinding.modifiers);
  expect(up.modifiers).toBe(firstBinding.modifiers);
  down.callback!();
  actions.forEach((action) => {
    expect(action.downHandler).toHaveBeenCalledTimes(1);
    expect(action.upHandler).not.toHaveBeenCalled();
  });
  up.callback!();
  actions.forEach((action) => {
    expect(action.downHandler).toHaveBeenCalledTimes(1);
    expect(action.upHandler).toHaveBeenCalledTimes(1);
  });
  expect(secondBinding.modifiers).toBe(modifiers);

  instance.bindHotkeys();
  expect(hook.unregisterCallback).toHaveBeenCalledTimes(2);
  expect(hook.registerCallback).toHaveBeenCalledTimes(4);
  down.callback!();
  up.callback!();
  actions.forEach((action) => {
    expect(action.downHandler).toHaveBeenCalledTimes(1);
    expect(action.upHandler).toHaveBeenCalledTimes(1);
  });
  hook.registerCallback.mock.calls.slice(2).forEach(([binding]) => binding.callback!());
  actions.forEach((action) => {
    expect(action.downHandler).toHaveBeenCalledTimes(2);
    expect(action.upHandler).toHaveBeenCalledTimes(2);
  });
});
