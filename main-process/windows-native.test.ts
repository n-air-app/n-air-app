import path from 'path';

const addonPath = path.resolve('nair_windows.node');
const mockAddon = {
  startHook: jest.fn(), stopHook: jest.fn(), registerCallback: jest.fn(),
  unregisterCallback: jest.fn(), unregisterAllCallbacks: jest.fn(),
  getScreenPixel: jest.fn(), getCursorScreenPoint: jest.fn(),
  startColorPicker: jest.fn(), stopColorPicker: jest.fn(),
};
jest.mock('electron', () => ({ webContents: { fromId: jest.fn() } }));
jest.mock(require('path').resolve('nair_windows.node'), () => mockAddon, { virtual: true });
const originalPath = process.env.NAIR_WINDOWS_ADDON;

beforeEach(() => {
  jest.resetModules();
  delete process.env.NAIR_WINDOWS_ADDON;
});
afterAll(() => {
  if (originalPath === undefined) delete process.env.NAIR_WINDOWS_ADDON;
  else process.env.NAIR_WINDOWS_ADDON = originalPath;
});

test.each([undefined, '', 'nair_windows.node', path.resolve('wrong.dll'), path.resolve('other.node')])(
  'rejects missing or invalid required paths: %s', value => {
    if (value !== undefined) process.env.NAIR_WINDOWS_ADDON = value;
    expect(() => require('./windows-native').getKeyHook()).toThrow('absolute path to nair_windows.node on Windows');
  },
);

test('rejects unsupported platforms', () => {
  process.env.NAIR_WINDOWS_ADDON = addonPath;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  try {
    expect(() => require('./windows-native').getKeyHook()).toThrow('on Windows');
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

test('loads and caches the main-owned addon', () => {
  process.env.NAIR_WINDOWS_ADDON = addonPath;
  const wrapper = require('./windows-native');
  expect(wrapper.getKeyHook()).toBe(mockAddon);
  expect(wrapper.getKeyHook()).toBe(mockAddon);
});

test('load failures do not silently use another dependency', () => {
  process.env.NAIR_WINDOWS_ADDON = path.resolve('missing-addon', 'nair_windows.node');
  expect(() => require('./windows-native').getKeyHook()).toThrow('Failed to load NAIR_WINDOWS_ADDON');
});

test.each(Object.keys(mockAddon))('rejects an incomplete API: %s', method => {
  process.env.NAIR_WINDOWS_ADDON = addonPath;
  const api = mockAddon as Record<string, jest.Mock>;
  const original = api[method];
  delete api[method];
  try {
    expect(() => require('./windows-native').getKeyHook()).toThrow(`Missing Windows addon API: ${method}`);
  } finally {
    api[method] = original;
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
    const callback = jest.fn();
    require('./windows-native').startColorPicker(callback, 21);
    mockAddon.startColorPicker.mock.calls[0][0]({ event: 'cancel' });
    mockAddon.startColorPicker.mock.calls[0][0]({ event: 'mouseClick', hex: '#123456' });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(owner.eventNames()).toEqual([]);
  });

  test('failed starts release ownership', () => {
    const owner = new (require('events').EventEmitter)();
    owner.isDestroyed = () => false;
    require('electron').webContents.fromId.mockReturnValue(owner);
    const wrapper = require('./windows-native');
    mockAddon.startColorPicker.mockImplementationOnce(() => { throw new Error('failed'); });
    expect(() => wrapper.startColorPicker(jest.fn(), 21)).toThrow('failed');
    expect(owner.eventNames()).toEqual([]);
    expect(() => wrapper.startColorPicker(jest.fn())).not.toThrow();
  });

  test.each([undefined, { isDestroyed: () => true }])('rejects an unavailable owner: %j', owner => {
    require('electron').webContents.fromId.mockReturnValue(owner);
    expect(() => require('./windows-native').startColorPicker(jest.fn(), 21)).toThrow('owner is unavailable');
    expect(mockAddon.startColorPicker).not.toHaveBeenCalled();
  });

  test('failed stops release ownership and ignore late callbacks', () => {
    const wrapper = require('./windows-native');
    const callback = jest.fn();
    const id = wrapper.startColorPicker(callback);
    const lateCallback = mockAddon.startColorPicker.mock.calls[0][0];
    mockAddon.stopColorPicker.mockImplementationOnce(() => { throw new Error('stop failed'); });
    expect(() => wrapper.stopColorPicker(id)).toThrow('stop failed');
    expect(() => wrapper.startColorPicker(jest.fn())).not.toThrow();
    lateCallback({ event: 'mouseClick', hex: '#123456' });
    expect(callback).not.toHaveBeenCalled();
  });

  test('requires the addon for color selection too', () => {
    delete process.env.NAIR_WINDOWS_ADDON;
    expect(() => require('./windows-native').startColorPicker(jest.fn())).toThrow('NAIR_WINDOWS_ADDON is required');
  });
});
