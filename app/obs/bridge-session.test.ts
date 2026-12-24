import { BridgeError, BridgeRequest, BridgeSession, BridgeTransport } from './bridge-session';

function setup(id = 'backend-1') {
  let receive: (event: unknown) => void = () => {};
  let disconnected: () => void = () => {};
  const unsubscribe = jest.fn();
  const callbackError = jest.fn();
  const request = jest.fn((message: BridgeRequest): unknown => ({
    version: 1, session: message.session, sequence: message.sequence, ok: true, value: null,
  }));
  const transport: BridgeTransport = {
    request,
    subscribe: (listener, onDisconnect) => {
      receive = listener;
      disconnected = onDisconnect;
      return unsubscribe;
    },
    close: jest.fn(),
  };
  const session = new BridgeSession(id, transport, callbackError);
  return {
    session, transport, request, unsubscribe, callbackError,
    emit: (value: unknown) => receive(value),
    disconnect: () => disconnected(),
    event: (value: unknown = 42) => receive({ version: 1, session: id, event: 'signal', value }),
  };
}

function expectCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error('Expected BridgeError');
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
  }
}

test.each([null, false, 0, 'value', [1, 'two'], { width: 1920 }])('preserves synchronous value %j', value => {
  const { session, request } = setup();
  request.mockImplementation(message => ({ ...message, ok: true, value }));
  expect(session.request('get', [1])).toEqual(value);
  expect(request).toHaveBeenCalledWith({
    version: 1, session: 'backend-1', sequence: 1, operation: 'get', args: [1],
  });
  session.request('get');
  expect(request.mock.calls[1][0].sequence).toBe(2);
});

test('backend operation errors do not terminate a healthy session', () => {
  const { session, request, transport } = setup();
  request.mockReturnValueOnce({
    version: 1, session: session.id, sequence: 1, ok: false,
    error: { code: 'source_not_found', message: 'Missing source' },
  });
  expectCode(() => session.request('get'), 'source_not_found');
  expect(session.request('next')).toBeNull();
  expect(transport.close).not.toHaveBeenCalled();
});

test.each(['event_queue_overflow', 'event_delivery_failed'])('event delivery fault %s invalidates the session', async code => {
  const { session, request, transport, unsubscribe, event } = setup();
  const callback = jest.fn();
  session.subscribe('signal', callback);
  const handle = session.createHandle('input', '1');
  event();
  request.mockReturnValueOnce({
    version: 1, session: session.id, sequence: 1, ok: false,
    error: { code, message: 'Fresh backend required' },
  });
  expectCode(() => session.request('get'), code);
  expectCode(() => session.request('next'), 'session_closed');
  expectCode(() => session.resolveHandle(handle, 'input'), 'session_closed');
  await Promise.resolve();
  expect(callback).not.toHaveBeenCalled();
  session.close();
  expect(transport.close).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});

test.each([
  null, {}, Promise.resolve(null),
  { version: 2, session: 'backend-1', sequence: 1, ok: true, value: null },
  { version: 1, session: 'old-backend', sequence: 1, ok: true, value: null },
  { version: 1, session: 'backend-1', sequence: 2, ok: true, value: null },
  { version: 1, session: 'backend-1', sequence: 1, ok: true, value: undefined },
  { version: 1, session: 'backend-1', sequence: 1, ok: true, value: NaN },
  { version: 1, session: 'backend-1', sequence: 1, ok: true, value: new Date() },
  { version: 1, session: 'backend-1', sequence: 1, ok: true, value: new Array(1) },
  { version: 1, session: 'backend-1', sequence: 1, ok: false, error: {} },
])('invalid reply closes the session: %j', reply => {
  const { session, request, transport, unsubscribe } = setup();
  request.mockReturnValue(reply);
  expectCode(() => session.request('get'), 'invalid_reply');
  expectCode(() => session.request('get'), 'session_closed');
  session.close();
  expect(transport.close).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});

test('timeout or transport failure invalidates the session without retry', () => {
  const { session, request, transport } = setup();
  const error = new BridgeError('timeout', 'Request deadline exceeded');
  request.mockImplementation(() => { throw error; });
  expect(() => session.request('save')).toThrow(error);
  expectCode(() => session.request('save'), 'session_closed');
  expect(request).toHaveBeenCalledTimes(1);
  expect(transport.close).toHaveBeenCalledTimes(1);
});

test('backend death during a request cannot return a successful result', () => {
  const { session, request, disconnect } = setup();
  request.mockImplementation(message => {
    disconnect();
    return { ...message, ok: true, value: true };
  });
  expectCode(() => session.request('start'), 'session_closed');
});

test('invalid request arguments do not reach the transport', () => {
  const { session, request } = setup();
  expectCode(() => session.request(''), 'invalid_request');
  expectCode(() => session.request('set', [Infinity]), 'invalid_request');
  const cyclic: Record<string, any> = {};
  cyclic.self = cyclic;
  expectCode(() => session.request('set', [cyclic]), 'invalid_request');
  expect(request).not.toHaveBeenCalled();
});

test('handles reject incorrect kinds, forgery, release and other sessions', () => {
  const { session } = setup();
  const other = setup('backend-2').session;
  const handle = session.createHandle('source', '1');
  expect(Object.isFrozen(handle)).toBe(true);
  expect(session.resolveHandle(handle, 'source')).toBe('1');
  expectCode(() => session.resolveHandle(handle, 'scene'), 'invalid_handle');
  expectCode(() => session.resolveHandle({ ...handle }, 'source'), 'invalid_handle');
  expectCode(() => other.resolveHandle(handle, 'source'), 'invalid_handle');
  session.releaseHandle(handle);
  expectCode(() => session.resolveHandle(handle, 'source'), 'invalid_handle');
  const live = session.createHandle('source', '2');
  session.close();
  expectCode(() => session.resolveHandle(live, 'source'), 'session_closed');
});

test('callback emitted during a request runs after reply and can request synchronously', async () => {
  const { session, request, event } = setup();
  const calls: string[] = [];
  session.subscribe('signal', value => {
    calls.push(`callback:${value}`);
    expect(session.request('getter')).toBeNull();
  });
  request.mockImplementationOnce(message => {
    calls.push('request');
    event();
    return { ...message, ok: true, value: 'reply' };
  });
  expect(session.request('start')).toBe('reply');
  calls.push('reply');
  expect(calls).toEqual(['request', 'reply']);
  await Promise.resolve();
  expect(calls).toEqual(['request', 'reply', 'callback:42']);
  expect(request.mock.calls[1][0].operation).toBe('getter');
});

test('synchronous transport reentry is rejected', () => {
  const { session, request } = setup();
  request.mockImplementation(message => {
    expectCode(() => session.request('nested'), 'reentrant_request');
    return { ...message, ok: true, value: null };
  });
  session.request('outer');
  expect(request).toHaveBeenCalledTimes(1);
});

test('foreign events are ignored; malformed events from this session terminate it', async () => {
  const { session, emit } = setup();
  const listener = jest.fn();
  session.subscribe('signal', listener);
  emit({ version: 1, session: 'old-backend', event: 'signal', value: 1 });
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  expect(session.request('get')).toBeNull();
  emit({ version: 1, session: session.id, event: 'signal', value: undefined });
  expectCode(() => session.request('get'), 'session_closed');
});

test.each(['unsubscribe', 'disconnect'] as const)('queued callbacks are blocked after %s', async action => {
  const { session, event, disconnect } = setup();
  const listener = jest.fn();
  const unsubscribe = session.subscribe('signal', listener);
  event();
  if (action === 'unsubscribe') unsubscribe();
  else disconnect();
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
});

test('stopping callbacks cancels queued and future events while retaining requests', async () => {
  const { session, event } = setup();
  const listener = jest.fn();
  session.subscribe('signal', listener);
  event();
  session.stopCallbacks();
  session.stopCallbacks();
  event();
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  expectCode(() => session.subscribe('signal', listener), 'callbacks_stopped');
  expect(() => session.request('get')).not.toThrow();
});

test('callback exceptions are reported without preventing other callbacks', async () => {
  const { session, event, callbackError } = setup();
  const error = new Error('Consumer failure');
  session.subscribe('signal', () => { throw error; });
  const listener = jest.fn();
  session.subscribe('signal', listener);
  event();
  await Promise.resolve();
  expect(callbackError).toHaveBeenCalledWith(error);
  expect(listener).toHaveBeenCalledWith(42);
});

test('re-subscribing cannot revive an event queued for a removed subscription', async () => {
  const { session, event } = setup();
  const listener = jest.fn();
  const remove = session.subscribe('signal', listener);
  event();
  remove();
  session.subscribe('signal', listener);
  remove();
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  event();
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
});

test('error reporter failure does not stop event delivery', async () => {
  const { session, event, callbackError } = setup();
  callbackError.mockImplementation(() => { throw new Error('Reporter failure'); });
  session.subscribe('signal', () => { throw new Error('Callback failure'); });
  const listener = jest.fn();
  session.subscribe('signal', listener);
  event();
  await Promise.resolve();
  expect(listener).toHaveBeenCalledWith(42);
});

test('disconnect during subscription releases the subscription and closes once', () => {
  const unsubscribe = jest.fn();
  const transport: BridgeTransport = {
    request: jest.fn(),
    subscribe: (_listener, disconnect) => {
      disconnect();
      return unsubscribe;
    },
    close: jest.fn(),
  };
  const session = new BridgeSession('backend-1', transport, jest.fn());
  expectCode(() => session.request('get'), 'session_closed');
  session.close();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(transport.close).toHaveBeenCalledTimes(1);
});
