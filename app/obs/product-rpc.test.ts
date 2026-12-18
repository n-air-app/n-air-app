import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';

import { ipcRenderer } from 'electron';

import { createChildBridgeRpc, installMainBridgeRpc } from './product-rpc';
import { installBridgeReferenceCodec, MainBridgeReferenceRpc } from './reference-rpc';

const on = ipcRenderer.on as jest.Mock;
const send = ipcRenderer.send as jest.Mock;
const sync = ipcRenderer.sendSync as jest.Mock;

afterEach(() => { installBridgeReferenceCodec(); jest.clearAllMocks(); });

test('main installation is lazy and uses the current owner on every request', () => {
  let value = 1;
  let facade = { NodeObs: { read: () => value } };
  const getter = jest.fn(() => facade);
  const stop = installMainBridgeRpc(getter);
  expect(getter).not.toHaveBeenCalled();
  const listener = on.mock.calls.find(([channel]) => channel === 'obs-bridge-request')![1];
  listener({}, { operation: 'root', transportId: '1' });
  const first = send.mock.calls.at(-1)[1].reply.value;
  facade = { NodeObs: { read: () => ++value } };
  listener({}, { operation: 'root', transportId: '2' });
  expect(send.mock.calls.at(-1)[1].reply.value.epoch).not.toBe(first.epoch);
  stop();
  expect(ipcRenderer.removeListener).toHaveBeenCalledWith('obs-bridge-request', listener);
});

test('child constants are local, host is forbidden, connect uses RPC, disconnect never destroys the owner', () => {
  const facade = createChildBridgeRpc();
  expect(facade.EIPCError.NORMAL_EXIT).toBe(0);
  expect(sync).not.toHaveBeenCalled();
  expect(() => facade.IPC.host('endpoint')).toThrow('Only the main renderer');
  sync.mockReturnValue({ ok: true, value: {} });
  expect(facade.IPC.connect('endpoint')).toBe(0);
  expect(sync).toHaveBeenCalledWith('obs-bridge-request', { operation: 'root' });
  facade.IPC.disconnect();
  expect(sync).toHaveBeenCalledTimes(1);
});

test('for-in module import exports lazy factories, helpers and aliases without querying before connect', () => {
  const input = { fromName: jest.fn(() => 'input') };
  const facade = { InputFactory: input, VideoFactory: { create: () => 'video' },
    FaderFactory: {}, VolmeterFactory: {}, NodeObs: {}, Global: {}, FilterFactory: {}, SceneFactory: {},
    TransitionFactory: {}, getSourcesSize: (names: string[]) => names };
  const owner = new MainBridgeReferenceRpc(() => facade);
  sync.mockImplementation((_channel, request) => structuredClone(owner.execute(structuredClone(request))));
  const obs = createChildBridgeRpc();
  const exports: any = {};
  for (const name in obs) exports[name] = obs[name];
  expect(sync.mock.calls.length).toBe(0);
  for (const name of ['NodeObs', 'InputFactory', 'FilterFactory', 'SceneFactory', 'TransitionFactory',
    'VideoFactory', 'Global', 'FaderFactory', 'VolmeterFactory', 'addItems', 'createSources', 'getSourcesSize']) {
    expect(Object.hasOwn(exports, name)).toBe(true);
  }
  expect(exports.Video).toBe(exports.VideoFactory);
  expect(exports.Fader).toBe(exports.FaderFactory);
  expect(exports.Volmeter).toBe(exports.VolmeterFactory);
  exports.IPC.connect('endpoint');
  expect(exports.InputFactory.fromName('name')).toBe('input');
  expect(input.fromName.mock.calls[0]).toEqual(['name']);
  expect(exports.Video.create()).toBe('video');
  expect(exports.getSourcesSize(['name'])).toEqual(['name']);
});

test('child substream calls reach the owner through the existing NodeObs reference RPC', () => {
  const call = jest.fn(() => ({ status: 'stopped', active: false }));
  const facade = { NodeObs: { OBS_substream_call: call } };
  const owner = new MainBridgeReferenceRpc(() => facade);
  sync.mockImplementation((_channel, request) => structuredClone(owner.execute(structuredClone(request))));
  const child = createChildBridgeRpc();
  expect(child.NodeObs.OBS_substream_call('status', {})).toEqual({ status: 'stopped', active: false });
  expect(call).toHaveBeenCalledWith('status', {});
});

function relay(backend = 'bridge') {
  const listeners: Record<string, Function> = {};
  const ownerEvents: Record<string, Function> = {};
  const owner = { mainFrame: {} };
  const mainWindow = { webContents: { ...owner, once: (event: string, fn: Function) => { ownerEvents[event] = fn; } }, isDestroyed: () => false };
  const child: any = { mainFrame: {}, getURL: () => 'file:///C:/app/index.html?windowId=child' };
  const sendOwner: jest.Mock = jest.fn(() => true);
  const source = readFileSync(path.join(__dirname, '..', '..', 'main.js'), 'utf8');
  const start = source.indexOf('    // Bridge reference RPC');
  const end = source.indexOf('    // simple messaging system', start);
  runInNewContext(source.slice(start, end), {
    process: { env: { NAIR_OBS_BACKEND: backend } }, URL, mainWindow,
    global: { indexUrl: 'file:///C:/app/index.html' },
    BrowserWindow: { fromWebContents: (sender: any) => sender === child ? { isDestroyed: () => false } : null },
    ipcMain: { on: (name: string, fn: Function) => { listeners[name] = fn; } },
    safeSend: sendOwner, setTimeout: (fn: Function) => { ownerEvents.timeout = fn; return 1; }, clearTimeout: jest.fn(),
  });
  return { listeners, ownerEvents, mainWindow, child, sendOwner };
}

test('relay fails pending requests when the owner times out, disappears, or cannot receive', () => {
  for (const failure of ['timeout', 'destroyed', 'send'] as const) {
    const { listeners, ownerEvents, child, sendOwner } = relay();
    const event: any = { sender: child, senderFrame: child.mainFrame };
    if (failure === 'send') sendOwner.mockReturnValue(false);
    listeners['obs-bridge-request'](event, { operation: 'root' });
    if (failure !== 'send') ownerEvents[failure]();
    expect(event.returnValue.error.code).toBe('owner_unavailable');
  }
});

test('relay is opt-in, authorizes app main frames, and accepts only owner responses', () => {
  expect(Object.keys(relay('osn').listeners)).toHaveLength(0);
  const { listeners, mainWindow, child, sendOwner } = relay();
  const event: any = { sender: child, senderFrame: child.mainFrame };
  listeners['obs-bridge-request'](event, { operation: 'root' });
  expect(sendOwner).toHaveBeenCalledTimes(1);
  const request = sendOwner.mock.calls[0][2];
  listeners['obs-bridge-response'](event, { transportId: request.transportId, reply: { ok: true, value: 'spoof' } });
  expect(event.returnValue).toBeUndefined();
  listeners['obs-bridge-response']({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
    { transportId: request.transportId, reply: { ok: true, value: 'owner' } });
  expect(event.returnValue).toEqual({ ok: true, value: 'owner' });
  const iframe: any = { sender: child, senderFrame: {} };
  listeners['obs-bridge-request'](iframe, { operation: 'root' });
  expect(iframe.returnValue.error.code).toBe('invalid_owner');
  child.getURL = () => 'https://untrusted.example/index.html';
  const foreign: any = { sender: child, senderFrame: child.mainFrame };
  listeners['obs-bridge-request'](foreign, { operation: 'root' });
  expect(foreign.returnValue.error.code).toBe('invalid_owner');
});
