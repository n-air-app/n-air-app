import path from 'path';

const addonPath = path.resolve('windows-native-test.node');
const mockAddon = {
  startHook: jest.fn(), stopHook: jest.fn(), registerCallback: jest.fn(),
  unregisterCallback: jest.fn(), unregisterAllCallbacks: jest.fn(),
  getScreenPixel: jest.fn(), getCursorScreenPoint: jest.fn(),
};
jest.mock('node-libuiohook', () => ({ legacy: true }));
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
