import { loadProductObs, ProductBridgeOptions } from './product-loader';
import { createRuntimeOwner } from './runtime-owner';

jest.mock('./runtime-owner', () => ({ createRuntimeOwner: jest.fn() }));

const createOwner = createRuntimeOwner as jest.MockedFunction<typeof createRuntimeOwner>;
let options: ProductBridgeOptions;
let legacy: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  options = {
    environment: {}, mainWindow: true, loadAddon: jest.fn(), callbackError: jest.fn(),
    installOwnerRpc: jest.fn(), createChildRpc: jest.fn(() => ({ child: true })),
  };
  legacy = jest.fn(() => ({ legacy: true }));
});

test.each([undefined, 'osn'])('preserves the default OSN selection: %s', selection => {
  options.environment.NAIR_OBS_BACKEND = selection;
  const mainWindow = jest.fn(() => { throw new Error('Legacy loading must not inspect window.location'); });
  Object.defineProperty(options, 'mainWindow', { get: mainWindow });
  expect(loadProductObs(options, legacy)).toEqual({ legacy: true });
  expect(mainWindow.mock.calls.length).toBe(0);
  expect(createOwner).not.toHaveBeenCalled();
  expect(options.installOwnerRpc).not.toHaveBeenCalled();
});

test('unknown selection fails without legacy fallback', () => {
  options.environment.NAIR_OBS_BACKEND = 'unknown';
  expect(() => loadProductObs(options, legacy)).toThrow('Unknown OBS backend');
  expect(legacy).not.toHaveBeenCalled();
});

test('children use RPC without loading an addon or creating an owner', () => {
  options.environment.NAIR_OBS_BACKEND = 'bridge';
  options.mainWindow = false;
  expect(loadProductObs(options, legacy)).toEqual({ child: true });
  expect(createOwner).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
});

test('bridge selection requires all explicit paths and never falls back', () => {
  options.environment.NAIR_OBS_BACKEND = 'bridge';
  expect(() => loadProductObs(options, legacy)).toThrow('explicit');
  expect(legacy).not.toHaveBeenCalled();
});

test('exports remain lazy until host and preserve methods and property writes', () => {
  options.environment = { NAIR_OBS_BACKEND: 'bridge', NAIR_OBS_BRIDGE_ADDON: 'addon',
    NAIR_OBS_BRIDGE_BACKEND: 'backend', NAIR_OBS_BRIDGE_RUNTIME: 'runtime' };
  const target = { value: 42, get() { return this.value; } };
  const facade = { NodeObs: target, createSources: jest.fn(() => ['source']) };
  let hosted = false;
  const owner = { IPC: { host: () => { hosted = true; } }, get facade() {
    if (!hosted) throw new Error('not hosted');
    return facade;
  } };
  createOwner.mockReturnValue(owner as unknown as ReturnType<typeof createRuntimeOwner>);
  const api = loadProductObs(options, legacy) as any;
  expect(api.EVideoCodes.Success).toBe(0);
  expect(api.Video).toBe(api.VideoFactory);
  expect(api.Fader).toBe(api.FaderFactory);
  expect(api.Volmeter).toBe(api.VolmeterFactory);
  expect(() => api.NodeObs.get()).toThrow('not hosted');
  api.IPC.host();
  expect(api.NodeObs.get()).toBe(42);
  api.NodeObs.value = 12;
  expect(target.value).toBe(12);
  expect(api.createSources([])).toEqual(['source']);
  const resolve = (options.installOwnerRpc as jest.Mock).mock.calls[0][0];
  expect(resolve()).toBe(facade);
  expect(legacy).not.toHaveBeenCalled();
});
