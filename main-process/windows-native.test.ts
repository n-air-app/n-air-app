import path from 'path';

const addonPath = path.resolve('windows-native-test.node');
const mockAddon = {
  startHook: jest.fn(), stopHook: jest.fn(), registerCallback: jest.fn(),
  unregisterCallback: jest.fn(), unregisterAllCallbacks: jest.fn(),
  getScreenPixel: jest.fn(), getCursorScreenPoint: jest.fn(),
  startColorPicker: jest.fn(), stopColorPicker: jest.fn(),
};
jest.mock('node-libuiohook', () => ({ legacy: true }));
jest.mock('electron', () => ({ webContents: { fromId: jest.fn() } }));
jest.mock(require('path').resolve('windows-native-test.node'), () => mockAddon, { virtual: true });
const originalPath = process.env.NAIR_WINDOWS_ADDON;

beforeEach(() => {
  jest.resetModules();
  delete process.env.NAIR_WINDOWS_ADDON;
});
afterAll(() => {
  if (originalPath === undefined) delete process.env.NAIR_WINDOWS_ADDON;
  else process.env.NAIR_WINDOWS_ADDON = originalPath;
});

test('uses the product dependency only without an explicit opt-in', () => {
  const wrapper = require('./windows-native');
  expect(wrapper.isEnabled()).toBe(false);
  expect(wrapper.getKeyHook()).toEqual({ legacy: true });
});

test.each(['', 'relative.node', path.resolve('wrong.dll')])('rejects invalid explicit paths: %s', value => {
  process.env.NAIR_WINDOWS_ADDON = value;
  const wrapper = require('./windows-native');
  expect(wrapper.isEnabled()).toBe(true);
  expect(() => wrapper.getKeyHook()).toThrow('absolute .node path');
});

test('loads and caches the main-owned addon', () => {
  process.env.NAIR_WINDOWS_ADDON = addonPath;
  const wrapper = require('./windows-native');
  expect(wrapper.getKeyHook()).toBe(mockAddon);
  expect(wrapper.getKeyHook()).toBe(mockAddon);
});

test('explicit load failures do not silently use the product dependency', () => {
  process.env.NAIR_WINDOWS_ADDON = path.resolve('nonexistent-windows-addon.node');
  expect(() => require('./windows-native').getKeyHook()).toThrow('Failed to load NAIR_WINDOWS_ADDON');
});

test('rejects addons with an incomplete API', () => {
  process.env.NAIR_WINDOWS_ADDON = addonPath;
  const stopHook = mockAddon.stopHook;
  delete (mockAddon as Partial<typeof mockAddon>).stopHook;
  try {
    expect(() => require('./windows-native').getKeyHook()).toThrow('Missing Windows addon API: stopHook');
  } finally {
    mockAddon.stopHook = stopHook;
  }
});

describe('screen color picker ownership', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NAIR_WINDOWS_ADDON = addonPath;
  });

  test('rejects parallel starts and ignores stale cancellation and callbacks', () => {
    const wrapper = require('./windows-native');
    const first = jest.fn();
    const second = jest.fn();
    const firstId = wrapper.startColorPicker(first);
    const firstCallback = mockAddon.startColorPicker.mock.calls[0][0];
    expect(() => wrapper.startColorPicker(second)).toThrow('already active');
    wrapper.stopColorPicker(firstId);
    expect(mockAddon.stopColorPicker).toHaveBeenCalledTimes(1);
    const secondId = wrapper.startColorPicker(second);
    wrapper.stopColorPicker(firstId);
    firstCallback({ event: 'mouseClick', hex: '#123456' });
    expect(first).not.toHaveBeenCalled();
    expect(mockAddon.stopColorPicker).toHaveBeenCalledTimes(1);
    mockAddon.startColorPicker.mock.calls[1][0]({ event: 'cancel' });
    expect(second).toHaveBeenCalledWith({ event: 'cancel' });
    wrapper.stopColorPicker(secondId);
    expect(mockAddon.stopColorPicker).toHaveBeenCalledTimes(1);
  });

  test.each(['destroyed', 'render-process-gone', 'did-start-navigation'])(
    'owner %s stops selection and detaches lifecycle listeners', event => {
      const owner = new (require('events').EventEmitter)();
      owner.isDestroyed = () => false;
      require('electron').webContents.fromId.mockReturnValue(owner);
      const wrapper = require('./windows-native');
      const callback = jest.fn();
      wrapper.startColorPicker(callback, 21);
      owner.emit(event);
      expect(mockAddon.stopColorPicker).toHaveBeenCalledTimes(1);
      expect(owner.eventNames()).toEqual([]);
      mockAddon.startColorPicker.mock.calls[0][0]({ event: 'cancel' });
      expect(callback).not.toHaveBeenCalled();
    },
  );

  test('normal completion detaches owner listeners', () => {
    const owner = new (require('events').EventEmitter)();
    owner.isDestroyed = () => false;
    require('electron').webContents.fromId.mockReturnValue(owner);
    require('./windows-native').startColorPicker(jest.fn(), 21);
    mockAddon.startColorPicker.mock.calls[0][0]({ event: 'cancel' });
    expect(owner.eventNames()).toEqual([]);
  });

  test('failed starts release ownership', () => {
    const wrapper = require('./windows-native');
    mockAddon.startColorPicker.mockImplementationOnce(() => { throw new Error('failed'); });
    expect(() => wrapper.startColorPicker(jest.fn())).toThrow('failed');
    expect(() => wrapper.startColorPicker(jest.fn())).not.toThrow();
  });

  test('does not use the legacy addon without opt-in', () => {
    delete process.env.NAIR_WINDOWS_ADDON;
    expect(() => require('./windows-native').startColorPicker(jest.fn())).toThrow('requires NAIR_WINDOWS_ADDON');
  });
});
