import { BridgeRequest, BridgeSession } from './bridge-session';
import { createLifecycleFacade } from './lifecycle-facade';
import { NativeBridgeTransport, NativeConnection, NativeTransportAddon } from './native-transport';

function setup() {
  let emit: (body: string | null) => void = () => {};
  const connection: NativeConnection = {
    request: jest.fn((body: string) => {
      const request: BridgeRequest = JSON.parse(body);
      return JSON.stringify({ ...request, ok: true, value: 42 });
    }),
    close: jest.fn(),
  };
  const addon: NativeTransportAddon = {
    create: jest.fn((_executable, _args, callback) => {
      emit = callback;
      return connection;
    }),
  };
  const transport = new NativeBridgeTransport(addon, 'backend.exe', ['日本語', 'with spaces'], 100);
  const session = new BridgeSession('session-1', transport, jest.fn());
  return { addon, connection, session, transport, emit: (body: string | null) => emit(body) };
}

test('adapter preserves synchronous replies and passes argv and deadline separately', () => {
  const { addon, connection, session } = setup();
  expect(session.request('get', [false])).toBe(42);
  expect(addon.create).toHaveBeenCalledWith('backend.exe', ['日本語', 'with spaces'], expect.any(Function));
  expect(connection.request).toHaveBeenCalledWith(JSON.stringify({
    version: 1, session: 'session-1', sequence: 1, operation: 'get', args: [false],
  }), 100);
});

test('orderly shutdown allows the bounded SDK mux drain before closing transport', () => {
  const { connection, session } = setup();
  session.request('backend.destroy');
  expect(connection.request).toHaveBeenLastCalledWith(expect.any(String), 60000);
  session.request('get');
  expect(connection.request).toHaveBeenLastCalledWith(expect.any(String), 100);
});

test.each(['substream.start', 'substream.stop'])('%s allows bounded output drain without extending status polls', operation => {
  const { connection, session } = setup();
  session.request(operation);
  expect(connection.request).toHaveBeenLastCalledWith(expect.any(String), 60000);
  session.request('substream.status');
  expect(connection.request).toHaveBeenLastCalledWith(expect.any(String), 100);
});

test('events reach the session and can request from the callback', async () => {
  const { session, emit } = setup();
  const listener = jest.fn(() => session.request('get'));
  session.subscribe('signal', listener);
  emit(JSON.stringify({ version: 1, session: session.id, event: 'signal', value: 'changed' }));
  expect(listener).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(listener).toHaveReturnedWith(42);
});

test.each([null, '{invalid JSON'])('death or invalid event closes and invalidates session: %s', async body => {
  const { session, connection, emit } = setup();
  const listener = jest.fn();
  session.subscribe('signal', listener);
  emit(JSON.stringify({ version: 1, session: session.id, event: 'signal', value: 1 }));
  emit(body);
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  expect(() => session.request('get')).toThrow('Backend session is closed');
  expect(connection.close).toHaveBeenCalledTimes(1);
});

test('invalid reply JSON closes the connection and does not retry', () => {
  const { session, connection } = setup();
  (connection.request as jest.Mock).mockReturnValue('not JSON');
  expect(() => session.request('get')).toThrow('Backend reply is not valid JSON');
  expect(() => session.request('get')).toThrow('Backend session is closed');
  expect(connection.request).toHaveBeenCalledTimes(1);
  expect(connection.close).toHaveBeenCalledTimes(1);
});

test('native timeout terminates the connection once', () => {
  const { session, connection } = setup();
  const error = new Error('deadline');
  (connection.request as jest.Mock).mockImplementation(() => { throw error; });
  expect(() => session.request('get')).toThrow(error);
  session.close();
  expect(connection.close).toHaveBeenCalledTimes(1);
});

test('shutdown timeout closes the owner, invalidates handles and suppresses queued events without retry', async () => {
  const { session, connection, emit } = setup();
  const { NodeObs } = createLifecycleFacade(session, 'verified-runtime');
  const handle = session.createHandle('input', 'source-1');
  const callback = jest.fn();
  session.subscribe('signal', callback);
  emit(JSON.stringify({ version: 1, session: session.id, event: 'signal', value: 1 }));
  const error = new Error('backend shutdown deadline exceeded');
  (connection.request as jest.Mock).mockImplementation(() => { throw error; });
  expect(() => NodeObs.OBS_API_destroyOBS_API()).toThrow(error);
  NodeObs.OBS_API_destroyOBS_API();
  await Promise.resolve();
  expect(connection.request).toHaveBeenCalledTimes(1);
  expect(connection.request).toHaveBeenCalledWith(expect.any(String), 60000);
  expect(connection.close).toHaveBeenCalledTimes(1);
  expect(session.hasHandle(handle)).toBe(false);
  expect(() => session.resolveHandle(handle, 'input')).toThrow('Backend session is closed');
  expect(() => session.request('get')).toThrow('Backend session is closed');
  expect(callback).not.toHaveBeenCalled();
});

test('cannot create another backend by subscribing twice', () => {
  const { transport, addon } = setup();
  expect(() => transport.subscribe(jest.fn(), jest.fn())).toThrow('Transport cannot be subscribed twice');
  expect(addon.create).toHaveBeenCalledTimes(1);
});

test('callback from a closed connection is discarded', async () => {
  const { session, emit, connection } = setup();
  const listener = jest.fn();
  session.subscribe('signal', listener);
  session.close();
  emit(JSON.stringify({ version: 1, session: session.id, event: 'signal', value: 1 }));
  emit(null);
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  expect(connection.close).toHaveBeenCalledTimes(1);
});

test('disconnect during addon creation closes returned connection and session', () => {
  const connection = { request: jest.fn(), close: jest.fn() };
  const addon: NativeTransportAddon = {
    create: (_exe, _args, event) => {
      event(null);
      return connection;
    },
  };
  const transport = new NativeBridgeTransport(addon, 'backend.exe', []);
  const session = new BridgeSession('session-1', transport, jest.fn());
  expect(() => session.request('get')).toThrow('Backend session is closed');
  expect(connection.close).toHaveBeenCalledTimes(1);
});

test('spawn failure is propagated and leaves transport unusable', () => {
  const error = new Error('spawn failed');
  const addon: NativeTransportAddon = { create: () => { throw error; } };
  const transport = new NativeBridgeTransport(addon, 'missing.exe', []);
  expect(() => new BridgeSession('session-1', transport, jest.fn())).toThrow(error);
  expect(() => transport.subscribe(jest.fn(), jest.fn())).toThrow('Transport cannot be subscribed twice');
});

test.each(['', 'backend\0.exe'])('invalid executable %j is rejected', executable => {
  expect(() => new NativeBridgeTransport({ create: jest.fn() }, executable, [])).toThrow('Executable and a deadline');
});

test('NUL in a process argument is rejected', () => {
  expect(() => new NativeBridgeTransport({ create: jest.fn() }, 'backend.exe', ['a\0b'])).toThrow('Executable and a deadline');
});

test.each([0, -1, 1.5, 60001, NaN, Infinity])('invalid deadline %s is rejected before spawn', deadline => {
  const addon = { create: jest.fn() };
  expect(() => new NativeBridgeTransport(addon, 'backend.exe', [], deadline)).toThrow('Executable and a deadline');
  expect(addon.create).not.toHaveBeenCalled();
});
