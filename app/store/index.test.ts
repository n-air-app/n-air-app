jest.mock('@electron/remote', () => ({ BrowserWindow: { fromId: jest.fn() } }));
jest.mock('electron', () => ({
  ipcRenderer: { on: jest.fn(), send: jest.fn() },
}));
jest.mock('obs/reference-rpc', () => ({
  encodeBridgeReferences: jest.fn(value => ({ encoded: value })),
  decodeBridgeReferences: jest.fn(value => ({ decoded: value })),
}));
jest.mock('services/utils', () => ({ __esModule: true, default: { isMainWindow: () => true } }));
jest.mock('services/api/internal-api', () => ({
  InternalApiService: { instance: () => ({ handleMutation: jest.fn() }) },
}));
jest.mock('../services-manager', () => ({
  ServicesManager: { instance: () => ({ getStatefulServicesAndMutators: () => ({}) }) },
}));
jest.mock('../services/core/stateful-service', () => ({
  deepToRaw: jest.fn(value => value), getModule: jest.fn(),
  StatefulService: { setupVuexStore: jest.fn() },
}));
jest.mock('vuex', () => ({ createStore: jest.fn(options => {
  const store = { state: { scene: 'state' }, subscribe: jest.fn(), commit: jest.fn() };
  options.plugins.forEach((plugin: Function) => plugin(store));
  return store;
}) }));

import * as remote from '@electron/remote';
import electron from 'electron';
import { decodeBridgeReferences, encodeBridgeReferences } from 'obs/reference-rpc';

import { deepToRaw } from '../services/core/stateful-service';

import { createStore } from './index';

test('Vuex IPC encodes references before raw conversion and decodes before commits', async () => {
  const store = await createStore();
  const listeners = Object.fromEntries((electron.ipcRenderer.on as jest.Mock).mock.calls);
  const mutation = { type: 'Scene/update', payload: { output: 'video' } };
  const subscribe = (store.subscribe as jest.Mock).mock.calls[0][0];
  subscribe(mutation);
  expect(encodeBridgeReferences).toHaveBeenCalledWith(mutation);
  expect(electron.ipcRenderer.send).toHaveBeenCalledWith('vuex-mutation', { encoded: mutation });

  const send = jest.fn();
  (remote.BrowserWindow.fromId as jest.Mock).mockReturnValue({
    isDestroyed: () => false, webContents: { send },
  });
  listeners['vuex-sendState']({}, 2);
  expect(deepToRaw).toHaveBeenCalledWith({ encoded: store.state });
  expect(send).toHaveBeenCalledWith('vuex-loadState', { encoded: store.state });

  const wireState = { scene: 'wire-state' };
  listeners['vuex-loadState']({}, wireState);
  expect(decodeBridgeReferences).toHaveBeenCalledWith(wireState);
  expect(store.commit).toHaveBeenCalledWith('BULK_LOAD_STATE', {
    state: { decoded: wireState }, __vuexSyncIgnore: true,
  });
});
