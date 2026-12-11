import path from 'path';

jest.mock('@electron/remote', () => ({
  app: { getAppPath: () => 'C:\\N Air\\resources\\app.asar' },
  getCurrentWebContents: () => ({ id: 21 }),
  require: jest.fn(() => ({ getKeyHook: jest.fn(() => ({ native: true })) })),
}));

beforeEach(() => jest.resetModules());

test('gets the addon through the main-owned wrapper rather than loading .node in the renderer', () => {
  const remote = require('@electron/remote');
  const util = require('./windows-native');
  expect(util.getWindowsNative()).toEqual({ native: true });
  expect(remote.require).toHaveBeenCalledWith(path.join(
    'C:\\N Air\\resources\\app.asar', 'main-process', 'windows-native.js',
  ));
  expect(remote.require).toHaveBeenCalledTimes(1);
});

describe('pickScreenColor', () => {
  let picker: { startColorPicker: jest.Mock; stopColorPicker: jest.Mock };
  let callback: (result: any) => void;

  beforeEach(() => {
    picker = {
      startColorPicker: jest.fn((cb: typeof callback) => { callback = cb; return 7; }),
      stopColorPicker: jest.fn(),
    };
    require('@electron/remote').require.mockReturnValue(picker);
  });

  test('accepts a native screen color', async () => {
    const pending = require('./windows-native').pickScreenColor(new AbortController().signal);
    expect(picker.startColorPicker).toHaveBeenCalledWith(expect.any(Function), 21);
    callback({ event: 'mouseClick', hex: '#123456' });
    await expect(pending).resolves.toBe('#123456');
  });

  test.each([{ event: 'cancel' }, { event: 'error', error: 'capture failed' }, { event: 'mouseClick', hex: 'invalid' }])(
    'rejects cancelled, failed and invalid results: %j', async result => {
      const pending = require('./windows-native').pickScreenColor(new AbortController().signal);
      callback(result);
      await expect(pending).rejects.toMatchObject({ name: result.event === 'cancel' ? 'AbortError' : 'Error' });
    },
  );

  test('abort stops only its session and ignores late results', async () => {
    const controller = new AbortController();
    const pending = require('./windows-native').pickScreenColor(controller.signal);
    controller.abort();
    callback({ event: 'mouseClick', hex: '#123456' });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(picker.stopColorPicker).toHaveBeenCalledWith(7);
  });

  test('already aborted requests do not start a session', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(require('./windows-native').pickScreenColor(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(picker.startColorPicker).not.toHaveBeenCalled();
  });

  test('completed sessions remove their abort listener', async () => {
    const controller = new AbortController();
    const pending = require('./windows-native').pickScreenColor(controller.signal);
    callback({ event: 'mouseClick', hex: '#123456' });
    callback({ event: 'error', error: 'late failure' });
    await pending;
    controller.abort();
    expect(picker.stopColorPicker).not.toHaveBeenCalled();
  });

  test('abort during synchronous start stops the session once its ID is available', async () => {
    const controller = new AbortController();
    picker.startColorPicker.mockImplementation(() => {
      controller.abort();
      return 7;
    });
    await expect(require('./windows-native').pickScreenColor(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(picker.stopColorPicker).toHaveBeenCalledTimes(1);
    expect(picker.stopColorPicker).toHaveBeenCalledWith(7);
  });

  test('main wrapper load failures reject without starting another picker', async () => {
    const remote = require('@electron/remote');
    remote.require.mockImplementationOnce(() => { throw new Error('addon unavailable'); });
    await expect(require('./windows-native').pickScreenColor(new AbortController().signal)).rejects.toThrow('addon unavailable');
    expect(remote.require).toHaveBeenCalledTimes(1);
    expect(picker.startColorPicker).not.toHaveBeenCalled();
  });

  test('stop failures reject rather than leave a pending promise', async () => {
    picker.stopColorPicker.mockImplementation(() => { throw new Error('stop failed'); });
    const controller = new AbortController();
    const pending = require('./windows-native').pickScreenColor(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('stop failed');
  });

  test('synchronous start failures reject and remove their abort listener', async () => {
    picker.startColorPicker.mockImplementation(() => { throw new Error('already active'); });
    const controller = new AbortController();
    await expect(require('./windows-native').pickScreenColor(controller.signal)).rejects.toThrow('already active');
    controller.abort();
    expect(picker.stopColorPicker).not.toHaveBeenCalled();
  });
});
