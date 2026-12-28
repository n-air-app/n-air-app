import { BridgeRequest, BridgeSession } from './bridge-session';
import { CompatibilityHost, EIPCError } from './compatibility-host';

function setup() {
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true,
    value: message.operation === 'backend.init' ? 0 : null }));
  const close = jest.fn();
  let identity = 0;
  const create = jest.fn(() => new BridgeSession(`owner-${++identity}`, {
    request, close, subscribe: () => () => {},
  }, jest.fn()));
  return { host: new CompatibilityHost(create, 'C:\\runtime'), create, request, close };
}

test('creates a single backend lazily and exposes the OSN host result', () => {
  const { host, create, request } = setup();
  expect(create).not.toHaveBeenCalled();
  expect(() => host.facade).toThrow('Backend owner is not connected');
  expect(host.IPC.host('nair-test')).toBe(EIPCError.NORMAL_EXIT);
  expect(host.IPC.host('another')).toBe(EIPCError.STILL_RUNNING);
  expect(create).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(host.facade.NodeObs.OBS_API_initAPI('ja-JP', 'config', 'version')).toBe(0);
  expect(request.mock.calls[0][0].args).toEqual(['ja-JP', 'config', 'C:\\runtime']);
});

test('connecting requires the current owner and never spawns another backend', () => {
  const { host, create } = setup();
  expect(() => host.IPC.connect('nair-test')).toThrow('No backend owner');
  host.IPC.host('nair-test');
  const facade = host.facade;
  expect(host.IPC.connect('nair-test')).toBe(EIPCError.NORMAL_EXIT);
  expect(host.facade).toBe(facade);
  expect(() => host.IPC.connect('foreign')).toThrow('No backend owner');
  expect(create).toHaveBeenCalledTimes(1);
});

test('disconnect drains the backend before closing and permits a fresh owner', () => {
  const { host, request, close, create } = setup();
  host.IPC.host('nair-test');
  const previous = host.facade;
  host.IPC.disconnect();
  host.IPC.disconnect();
  expect(request.mock.calls.map(([message]) => message.operation)).toEqual(['backend.destroy']);
  expect(close).toHaveBeenCalledTimes(1);
  expect(request.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
  expect(() => previous.InputFactory.types()).toThrow('Backend session is closed');
  expect(() => host.facade).toThrow('Backend owner is not connected');
  host.IPC.host('nair-test');
  expect(host.facade).not.toBe(previous);
  expect(create).toHaveBeenCalledTimes(2);
});

test('failed shutdown still closes and detaches the owner', () => {
  const { host, request, close } = setup();
  host.IPC.host('nair-test');
  request.mockImplementationOnce(() => { throw new Error('drain failed'); });
  expect(() => host.IPC.disconnect()).toThrow('drain failed');
  expect(close).toHaveBeenCalledTimes(1);
  expect(() => host.facade).toThrow('Backend owner is not connected');
  expect(() => host.IPC.disconnect()).not.toThrow();
});

test('a direct facade destroy does not send shutdown twice on disconnect', () => {
  const { host, request, close } = setup();
  host.IPC.host('nair-test');
  host.facade.NodeObs.OBS_API_destroyOBS_API();
  host.IPC.disconnect();
  expect(request).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['', 'bad\0endpoint', null, 1])('invalid endpoint %p never starts a backend', uri => {
  const { host, create } = setup();
  expect(() => host.IPC.host(uri as string)).toThrow('IPC endpoint');
  expect(() => host.IPC.connect(uri as string)).toThrow('IPC endpoint');
  expect(create).not.toHaveBeenCalled();
});

test('backend request failure detaches the owner and allows a fresh backend', () => {
  const { host, request, create, close } = setup();
  host.IPC.host('nair-test');
  const previous = host.facade;
  request.mockImplementationOnce(() => { throw new Error('backend exited'); });
  expect(() => previous.InputFactory.types()).toThrow('backend exited');
  expect(close).toHaveBeenCalledTimes(1);
  expect(() => host.IPC.connect('nair-test')).toThrow('No backend owner');
  expect(() => host.facade).toThrow('Backend owner is not connected');
  expect(() => host.IPC.disconnect()).not.toThrow();
  expect(host.IPC.host('nair-test')).toBe(EIPCError.NORMAL_EXIT);
  expect(host.facade).not.toBe(previous);
  expect(create).toHaveBeenCalledTimes(2);
  expect(() => previous.InputFactory.types()).toThrow('Backend session is closed');
});

test('a backend already disconnected during spawn is not registered as an owner', () => {
  const { host, create } = setup();
  create.mockImplementationOnce(() => new BridgeSession('dead', {
    request: jest.fn(), close: jest.fn(),
    subscribe: (_event, disconnect) => { disconnect(); return () => {}; },
  }, jest.fn()));
  expect(() => host.IPC.host('nair-test')).toThrow('Backend exited during startup');
  expect(host.IPC.host('nair-test')).toBe(EIPCError.NORMAL_EXIT);
});

test('startup failure leaves the owner disconnected and is retryable', () => {
  const { host, create } = setup();
  create.mockImplementationOnce(() => { throw new Error('spawn failed'); });
  expect(() => host.IPC.host('nair-test')).toThrow('spawn failed');
  expect(() => host.facade).toThrow('Backend owner is not connected');
  expect(host.IPC.host('nair-test')).toBe(EIPCError.NORMAL_EXIT);
});
