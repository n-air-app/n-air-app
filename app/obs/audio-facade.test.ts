import { createAudioFacade, Fader, Volmeter } from './audio-facade';
import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import type { IFader, IVolmeter } from './compatibility-contract';
import { createSourceFacade } from './source-facade';

function setup() {
  let event = (_value: unknown) => {};
  let disconnect = () => {};
  const respond = jest.fn((_request: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const callbackError = jest.fn();
  const session = new BridgeSession('audio-session', {
    request, close,
    subscribe: (listener, disconnected) => {
      event = listener;
      disconnect = disconnected;
      return () => {};
    },
  }, callbackError);
  const facade = createAudioFacade(session);
  function fader(id = '9007199254740993') {
    respond.mockReturnValueOnce({ kind: 'fader', id });
    return facade.FaderFactory.create(1);
  }
  function meter(id = '9007199254740994') {
    respond.mockReturnValueOnce({ kind: 'volmeter', id });
    return facade.VolmeterFactory.create(1);
  }
  function source() {
    respond.mockReturnValueOnce({ kind: 'input', id: 'source-uid' });
    return createSourceFacade(session).InputFactory.fromName('source-name')!;
  }
  function emit(value: BridgeValue) {
    event({ version: 1, session: session.id, event: 'volmeter', value });
  }
  return { ...facade, fader, meter, source, session, respond, request, close, callbackError, emit, disconnect: () => disconnect() };
}

function calls(request: ReturnType<typeof setup>['request']) {
  return request.mock.calls.map(([message]) => [message.operation, message.args]);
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

function levels(id = '9007199254740994') {
  return { id, sourceName: 'microphone', magnitude: [-20, -21], peak: [-10, -11], inputPeak: [-5, -6] };
}

const flush = () => Promise.resolve();

test('OSN factory aliases and the public instance contracts are preserved', () => {
  const api = setup();
  expect(api.Fader).toBe(api.FaderFactory);
  expect(api.Volmeter).toBe(api.VolmeterFactory);
  const fader: IFader = api.fader();
  const meter: IVolmeter = api.meter();
  expect(fader).toBeInstanceOf(Fader);
  expect(meter).toBeInstanceOf(Volmeter);
  expect((fader as unknown as Record<string, unknown>).addCallback).toBeUndefined();
  expect((meter as unknown as Record<string, unknown>).addCallback).toBeUndefined();
  expect(calls(api.request)).toEqual([['fader.create', [1]], ['volmeter.create', [1]]]);
});

test.each(['FaderFactory', 'VolmeterFactory'] as const)('%s create coerces the fixed OSN int32 fader type', factory => {
  const api = setup();
  const kind = factory === 'FaderFactory' ? 'fader' : 'volmeter';
  api.respond.mockReturnValue({ kind, id: 'opaque' });
  api[factory].create(4294967297.9);
  expect(calls(api.request)).toEqual([[`${kind}.create`, [1]]]);
});

test('fader properties are uncached native reads, and setters serialize float32 values', () => {
  const { fader, respond, request } = setup();
  const instance = fader();
  respond.mockReturnValueOnce(-12).mockReturnValueOnce(-6).mockReturnValueOnce(0.5).mockReturnValueOnce(0.25);
  expect(instance.db).toBe(-12);
  expect(instance.db).toBe(-6);
  expect(instance.deflection).toBe(0.5);
  expect(instance.mul).toBe(0.25);
  instance.db = -12.345;
  instance.deflection = 2;
  instance.mul = -1;
  expect(calls(request).slice(1)).toEqual([
    ['fader.get', ['9007199254740993', 'db']], ['fader.get', ['9007199254740993', 'db']],
    ['fader.get', ['9007199254740993', 'deflection']], ['fader.get', ['9007199254740993', 'mul']],
    ['fader.set', ['9007199254740993', 'db', Math.fround(-12.345)]],
    ['fader.set', ['9007199254740993', 'deflection', 2]], ['fader.set', ['9007199254740993', 'mul', -1]],
  ]);
});

test.each([[-Infinity, '-Infinity'], [Infinity, '+Infinity'], [NaN, 'NaN']] as const)(
  'fader preserves nonfinite native floats (%s) without invalid JSON', (value, encoded) => {
    const { fader, respond, request } = setup();
    const instance = fader();
    instance.db = value;
    expect(calls(request)[1]).toEqual(['fader.set', ['9007199254740993', 'db', encoded]]);
    respond.mockReturnValueOnce(encoded);
    expect(instance.db).toBe(value);
  },
);

test('Volmeter updateInterval is initially absent and an ordinary JS assignment, not a libobs setting', () => {
  const { meter, request } = setup();
  const instance = meter();
  expect(instance.updateInterval).toBeUndefined();
  expect(Object.hasOwn(instance, 'updateInterval')).toBe(false);
  instance.updateInterval = 100;
  expect(instance.updateInterval).toBe(100);
  expect(request).toHaveBeenCalledTimes(1);
});

test.each(['fader', 'meter'] as const)('%s uses opaque input identity for attach, and retains its UID after destroy', kind => {
  const api = setup();
  const instance = api[kind]();
  const source = api.source();
  expect(instance.attach(source)).toBeUndefined();
  expect(instance.detach()).toBeUndefined();
  expect(instance.detach()).toBeUndefined();
  expect(instance.destroy()).toBeUndefined();
  expect(instance.destroy()).toBeUndefined();
  instance.attach(source);
  const operation = kind === 'fader' ? 'fader' : 'volmeter';
  const id = kind === 'fader' ? '9007199254740993' : '9007199254740994';
  expect(calls(api.request).slice(2)).toEqual([
    [`${operation}.attach`, [id, 'source-uid']], [`${operation}.detach`, [id]],
    [`${operation}.detach`, [id]], [`${operation}.destroy`, [id]],
    [`${operation}.destroy`, [id]], [`${operation}.attach`, [id, 'source-uid']],
  ]);
});

test.each(['fader', 'meter'] as const)('%s rejects foreign, forged and released input wrappers before transport', kind => {
  const api = setup();
  const instance = api[kind]();
  const foreign = setup().source();
  const local = api.source();
  expectCode(() => instance.attach(foreign), 'invalid_handle');
  expectCode(() => instance.attach({ ...local } as typeof local), 'invalid_handle');
  local.release();
  const count = api.request.mock.calls.length;
  expectCode(() => instance.attach(local), 'invalid_handle');
  expect(api.request).toHaveBeenCalledTimes(count);
  expect(api.close).not.toHaveBeenCalled();
});

test('global volmeter callback receives one mutable OSN batch, with internal IDs removed', async () => {
  const api = setup();
  api.meter();
  api.meter('other-meter');
  const callback = jest.fn();
  expect(api.NodeObs.RegisterVolmeterCallback(callback)).toBe(true);
  const first = levels();
  const second = { ...levels('other-meter'), sourceName: 'renamed', magnitude: [-65535], peak: [0], inputPeak: [-65535] };
  api.emit([first, second]);
  expect(callback).not.toHaveBeenCalled();
  await flush();
  expect(callback).toHaveBeenCalledWith([
    { sourceName: first.sourceName, magnitude: first.magnitude, peak: first.peak, inputPeak: first.inputPeak },
    { sourceName: second.sourceName, magnitude: second.magnitude, peak: second.peak, inputPeak: second.inputPeak },
  ]);
  const batch = callback.mock.calls[0][0];
  expect(batch[0]).not.toHaveProperty('id');
  batch[0].peak.fill(-65535);
  expect(first.peak).toEqual([-10, -11]);
  expect(calls(api.request).at(-1)).toEqual(['volmeter.subscribe', []]);
});

test('callback replacement and removal suppress already queued delivery and allow registration again', async () => {
  const api = setup();
  api.meter();
  const first = jest.fn();
  const second = jest.fn();
  api.NodeObs.RegisterVolmeterCallback(first);
  api.emit([levels()]);
  api.NodeObs.RegisterVolmeterCallback(second);
  await flush();
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  api.emit([levels()]);
  await flush();
  expect(second).toHaveBeenCalledTimes(1);
  api.emit([levels()]);
  expect(api.NodeObs.RemoveVolmeterCallback()).toBeUndefined();
  await flush();
  expect(second).toHaveBeenCalledTimes(1);
  api.NodeObs.RegisterVolmeterCallback(first);
  api.emit([]);
  await flush();
  expect(first).toHaveBeenCalledWith([]);
  expect(calls(api.request).filter(([operation]) => operation === 'volmeter.unsubscribe')).toEqual([['volmeter.unsubscribe', []]]);
});

test('detach keeps batch registration, while destroy filters queued and future meter entries', async () => {
  const api = setup();
  const meter = api.meter();
  const callback = jest.fn();
  api.NodeObs.RegisterVolmeterCallback(callback);
  meter.detach();
  api.emit([levels()]);
  await flush();
  expect(callback).toHaveBeenLastCalledWith([expect.objectContaining({ sourceName: 'microphone' })]);
  api.emit([levels(), levels('unknown')]);
  meter.destroy();
  await flush();
  expect(callback).toHaveBeenLastCalledWith([]);
  api.emit([levels()]);
  await flush();
  expect(callback).toHaveBeenLastCalledWith([]);
});

test('callback getters are safe after synchronous replies and exceptions reach the session reporter', async () => {
  const api = setup();
  api.meter();
  const fader = api.fader();
  const error = new Error('callback failed');
  const callback = jest.fn(() => {
    api.respond.mockReturnValueOnce(-6);
    expect(fader.db).toBe(-6);
    throw error;
  });
  api.NodeObs.RegisterVolmeterCallback(callback);
  api.request.mockImplementationOnce(message => {
    api.emit([levels()]);
    return { ...message, ok: true, value: null };
  });
  fader.mul = 0.5;
  await flush();
  expect(callback.mock.calls).toHaveLength(1);
  expect(api.callbackError).toHaveBeenCalledWith(error);
  expect(api.close).not.toHaveBeenCalled();
});

test('disconnect clears queued callbacks and prevents further audio requests', async () => {
  const api = setup();
  const instance = api.fader();
  api.meter();
  const callback = jest.fn();
  api.NodeObs.RegisterVolmeterCallback(callback);
  api.emit([levels()]);
  api.disconnect();
  await flush();
  expect(callback).not.toHaveBeenCalled();
  expectCode(() => instance.detach(), 'session_closed');
  expect(api.close).toHaveBeenCalledTimes(1);
});

test.each([null, {}, { kind: 'input', id: 'wrong' }, { kind: 'fader', id: '' }, { kind: 'fader', id: 1 }])(
  'malformed audio creation replies fail closed (%p)', value => {
    const api = setup();
    api.respond.mockReturnValueOnce(value as BridgeValue);
    expectCode(() => api.FaderFactory.create(1), 'invalid_reply');
    expect(api.close).toHaveBeenCalledTimes(1);
  },
);

test('backend errors preserve the session and callback registration rolls back on subscribe failure', async () => {
  const api = setup();
  api.meter();
  const old = jest.fn();
  const failed = jest.fn();
  api.NodeObs.RegisterVolmeterCallback(old);
  api.request.mockImplementationOnce(message => ({ ...message, ok: false,
    error: { code: 'not_ready', message: 'Audio unavailable' } } as unknown as ReturnType<typeof api.request>));
  expectCode(() => api.NodeObs.RegisterVolmeterCallback(failed), 'not_ready');
  api.emit([levels()]);
  await flush();
  expect(old).toHaveBeenCalledTimes(1);
  expect(failed).not.toHaveBeenCalled();
  expect(api.close).not.toHaveBeenCalled();
});

test.each([{}, [{ ...levels(), peak: 'bad' }], [{ ...levels(), magnitude: [1] }], [{ ...levels(), id: '' }],
  [{ ...levels(), magnitude: Array(9).fill(0), peak: Array(9).fill(0), inputPeak: Array(9).fill(0) }]])(
  'malformed volmeter events fail closed without invoking application callbacks (%p)', async value => {
    const api = setup();
    api.meter();
    const callback = jest.fn();
    api.NodeObs.RegisterVolmeterCallback(callback);
    api.emit(value as BridgeValue);
    await flush();
    expect(callback).not.toHaveBeenCalled();
    expect(api.close).toHaveBeenCalledTimes(1);
    expect(api.callbackError).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_reply' }));
  },
);

test('Volmeter creation validates its distinct handle kind and backend destroy errors retain its UID', async () => {
  const malformed = setup();
  malformed.respond.mockReturnValueOnce({ kind: 'fader', id: 'wrong-kind' });
  expectCode(() => malformed.VolmeterFactory.create(1), 'invalid_reply');
  expect(malformed.close).toHaveBeenCalledTimes(1);
  const api = setup();
  const meter = api.meter();
  const callback = jest.fn();
  api.NodeObs.RegisterVolmeterCallback(callback);
  api.emit([levels()]);
  api.request.mockImplementationOnce(message => ({ ...message, ok: false,
    error: { code: 'invalid_handle', message: 'Invalid meter' } } as unknown as ReturnType<typeof api.request>));
  expectCode(() => meter.destroy(), 'invalid_handle');
  await flush();
  expect(callback).toHaveBeenCalledWith([]);
  meter.detach();
  expect(calls(api.request).at(-1)).toEqual(['volmeter.detach', ['9007199254740994']]);
  expect(api.close).not.toHaveBeenCalled();
});

test('invalid fader getter values fail closed and invalid callback arguments never reach transport', () => {
  const api = setup();
  expect(() => api.NodeObs.RegisterVolmeterCallback(null as unknown as () => void)).toThrow(TypeError);
  expect(api.request).not.toHaveBeenCalled();
  const instance = api.fader();
  api.respond.mockReturnValueOnce('infinity');
  expectCode(() => instance.db, 'invalid_reply');
  expect(api.close).toHaveBeenCalledTimes(1);
});
