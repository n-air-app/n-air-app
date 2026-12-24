import { ipcRenderer } from 'electron';

import { BridgeError } from './bridge-session';
import { compatibilityValues, EIPCError } from './compatibility-values';
import { ChildBridgeReferenceRpc, installBridgeReferenceCodec, MainBridgeReferenceRpc, ReferenceRequest } from './reference-rpc';

export function installMainBridgeRpc(getFacade: () => object): () => void {
  const registry = new MainBridgeReferenceRpc(getFacade);
  installBridgeReferenceCodec(registry);
  const listener = (_event: Electron.IpcRendererEvent, request: ReferenceRequest & { transportId: string }) => {
    ipcRenderer.send('obs-bridge-response', { transportId: request.transportId, reply: registry.execute(request) });
  };
  ipcRenderer.on('obs-bridge-request', listener);
  return () => {
    ipcRenderer.removeListener('obs-bridge-request', listener);
    installBridgeReferenceCodec();
  };
}

/** Child renderers never load native modules or host another backend. */
export function createChildBridgeRpc(): any {
  const client = new ChildBridgeReferenceRpc(request => ipcRenderer.sendSync('obs-bridge-request', request));
  installBridgeReferenceCodec(client);
  let root: any;
  const getRoot = () => root ??= client.root();
  const facade: any = { ...compatibilityValues, IPC: {
    host: () => { throw new BridgeError('invalid_owner', 'Only the main renderer may host the bridge'); },
    connect: () => { root = client.root(); return EIPCError.NORMAL_EXIT; },
    disconnect: () => { root = undefined; },
  } };
  // The API entry copies enumerable exports before IPC.connect; constructing them must never query the owner.
  for (const name of ['NodeObs', 'InputFactory', 'FilterFactory', 'SceneFactory', 'TransitionFactory',
    'VideoFactory', 'Global', 'FaderFactory', 'VolmeterFactory']) {
    facade[name] = new Proxy({}, {
      get: (_target, property) => {
        const target = getRoot()[name];
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (_target, property, value) => {
        getRoot()[name][property] = value;
        return true;
      },
    });
  }
  facade.Video = facade.VideoFactory;
  facade.Fader = facade.FaderFactory;
  facade.Volmeter = facade.VolmeterFactory;
  for (const name of ['addItems', 'createSources', 'getSourcesSize']) {
    facade[name] = (...args: unknown[]) => {
      return getRoot()[name](...args);
    };
  }
  return facade;
}
