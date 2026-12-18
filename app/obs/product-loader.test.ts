import { loadProductObs, ProductBridgeOptions } from './product-loader';
import { createRuntimeOwner } from './runtime-owner';

jest.mock('./runtime-owner', () => ({ createRuntimeOwner: jest.fn() }));

const createOwner = createRuntimeOwner as jest.MockedFunction<typeof createRuntimeOwner>;
let options: ProductBridgeOptions;

beforeEach(() => {
  jest.clearAllMocks();
  options = {
    environment: {}, mainWindow: true, getStartupBridge: jest.fn(() => null),
    loadAddon: jest.fn(), callbackError: jest.fn(),
    installOwnerRpc: jest.fn(), createChildRpc: jest.fn(() => ({ child: true })),
  };
});

test.each(['osn', 'unknown'])('rejects removed backend selection: %s', selection => {
  options.environment.NAIR_OBS_BACKEND = selection;
  expect(() => loadProductObs(options)).toThrow('Unknown OBS backend');
  expect(createOwner).not.toHaveBeenCalled();
  expect(options.installOwnerRpc).not.toHaveBeenCalled();
});

test('environment paths alone do not authorize native loading', () => {
  options.environment = { NAIR_OBS_BRIDGE_ADDON: 'addon', NAIR_OBS_BRIDGE_BACKEND: 'backend',
    NAIR_OBS_BRIDGE_RUNTIME: 'runtime', NAIR_OBS_BRIDGE_PACKAGE_SHA256: 'a'.repeat(64) };
  expect(() => loadProductObs(options)).toThrow('validation by main');
  expect(createOwner).not.toHaveBeenCalled();
});

test('children use RPC without loading an addon or creating an owner', () => {
  options.environment.NAIR_OBS_BACKEND = 'bridge';
  options.mainWindow = false;
  expect(loadProductObs(options)).toEqual({ child: true });
  expect(options.getStartupBridge).not.toHaveBeenCalled();
  expect(createOwner).not.toHaveBeenCalled();
});

test('fails without loading an addon when main rejects startup verification', () => {
  options.getStartupBridge = () => ({ error: 'Asset hash mismatch' });
  expect(() => loadProductObs(options)).toThrow('Asset hash mismatch');
  expect(createOwner).not.toHaveBeenCalled();
});

test('exports remain lazy until host and preserve methods and property writes', () => {
  const startup = { addon: 'addon', backend: 'backend', runtime: 'runtime', manifestSha256: 'a'.repeat(64) };
  options.environment = { NAIR_OBS_BACKEND: 'bridge', NAIR_OBS_BRIDGE_ADDON: 'unverified-addon' };
  options.getStartupBridge = () => startup;
  const target = { value: 42, get() { return this.value; } };
  const facade = { NodeObs: target, createSources: jest.fn(() => ['source']) };
  let hosted = false;
  const owner = { IPC: { host: () => { hosted = true; } }, get facade() {
    if (!hosted) throw new Error('not hosted');
    return facade;
  } };
  createOwner.mockReturnValue(owner as unknown as ReturnType<typeof createRuntimeOwner>);
  const api = loadProductObs(options) as any;
  expect(createOwner).toHaveBeenCalledWith(startup, options.loadAddon, options.callbackError, options.environment, startup);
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
});
