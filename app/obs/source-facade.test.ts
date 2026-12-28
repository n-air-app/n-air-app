import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { ChildBridgeReferenceRpc, MainBridgeReferenceRpc } from './reference-rpc';
import { createSourceFacade, InputSource, resolveInputSource } from './source-facade';

function setup() {
  let disconnected = () => {};
  let receive = (_event: unknown) => {};
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('source-session', {
    request,
    subscribe: (_listener, onDisconnect) => {
      receive = _listener;
      disconnected = onDisconnect;
      return () => {};
    },
    close,
  }, jest.fn());
  const { InputFactory } = createSourceFacade(session);
  function create() {
    respond.mockReturnValueOnce({ id: '9007199254740993', kind: 'input' });
    return InputFactory.create('test_input', 'Original')!;
  }
  return { session, InputFactory, respond, request, close, create, disconnect: () => disconnected(),
    emit: (value: BridgeValue) => receive({ version: 1, session: session.id, event: 'source', value }) };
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

test('input interactions preserve native integer conversions and synchronous completion', () => {
  const { create, request } = setup();
  const source = create();
  const mouse = { modifiers: -1, x: -2.9, y: 4294967297 };
  source.load();
  source.sendMouseMove(mouse, false);
  source.sendMouseClick(mouse, 1, true, 2.9);
  source.sendMouseWheel(mouse, -3.9, 4.9);
  source.sendFocus(true);
  source.sendKeyClick({ modifiers: -1, text: 'あ', nativeModifiers: 0, nativeScancode: 30, nativeVkey: 65 }, true);
  expect(request.mock.calls.slice(1).map(([message]) => message.args)).toEqual([
    ['9007199254740993', 'load'],
    ['9007199254740993', 'mouseMove', { modifiers: 4294967295, x: -2, y: 1 }, false],
    ['9007199254740993', 'mouseClick', { modifiers: 4294967295, x: -2, y: 1 }, 1, true, 2],
    ['9007199254740993', 'mouseWheel', { modifiers: 4294967295, x: -2, y: 1 }, -3, 4],
    ['9007199254740993', 'focus', true],
    ['9007199254740993', 'keyClick', { modifiers: 4294967295, text: 'あ', nativeModifiers: 0, nativeScancode: 30, nativeVkey: 65 }, true],
  ]);
  expect(request.mock.calls.slice(1).every(([message]) => message.operation === 'source.interact')).toBe(true);
});

test('input interaction rejects malformed acknowledgements and closed sessions', () => {
  const { create, respond, close, request } = setup();
  const source = create();
  respond.mockReturnValueOnce(false);
  expectCode(() => source.sendFocus(true), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
  expectCode(() => source.load(), 'session_closed');
  expect(request).toHaveBeenCalledTimes(2);
});

test('factory operations preserve synchronous results, settings and opaque UID strings', () => {
  const { InputFactory, respond, request } = setup();
  respond.mockReturnValueOnce(['test_input', 'other_input']);
  expect(InputFactory.types()).toEqual(['test_input', 'other_input']);
  respond.mockReturnValueOnce({ id: '9007199254740993', kind: 'input' });
  const source = InputFactory.create('test_input', 'Original', { nested: { value: true } })!;
  expect(source).toBeInstanceOf(InputSource);
  respond.mockReturnValueOnce('test_input');
  expect(source.id).toBe('test_input');
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['source.types', []],
    ['source.create', ['test_input', 'Original', { nested: { value: true } }]],
    ['source.get', ['9007199254740993', 'id']],
  ]);
});

test.each(['input', 'scene', 'transition', 'filter'])('fromName preserves OSN generic source lookup for %s', kind => {
  const { InputFactory, respond, session } = setup();
  respond.mockReturnValueOnce({ id: '42', kind });
  const source = InputFactory.fromName('Named source')!;
  expect(source).toBeInstanceOf(InputSource);
  respond.mockReturnValueOnce('Named source');
  expect(source.name).toBe('Named source');
  expect(session.isClosed).toBe(false);
});

test('input UID resolution validates wrapper identity, session and lifetime without backend requests', () => {
  const { create, session, request } = setup();
  const source = create();
  expect(resolveInputSource(session, source)).toBe('9007199254740993');
  expect(request).toHaveBeenCalledTimes(1);
  expectCode(() => resolveInputSource(setup().session, source), 'invalid_handle');
  expectCode(() => resolveInputSource(session, { ...source } as InputSource), 'invalid_handle');
  expectCode(() => resolveInputSource(session, Object.create(InputSource.prototype)), 'invalid_handle');
  source.release();
  expectCode(() => resolveInputSource(session, source), 'invalid_handle');
  const live = create();
  session.close();
  expectCode(() => resolveInputSource(session, live), 'session_closed');
});

test('private sources and creation hotkeys retain their distinct native contracts', () => {
  const { InputFactory, respond, request } = setup();
  respond.mockReturnValueOnce({ id: 'private-id', kind: 'input' });
  expect(InputFactory.createPrivate('type', 'private', { width: 2 })).toBeInstanceOf(InputSource);
  InputFactory.create('type', 'public', {}, { mute: [] });
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['source.createPrivate', ['type', 'private', { width: 2 }]],
    ['source.create', ['type', 'public', {}, { mute: [] }]],
  ]);
});

test('default settings and missing sources use the documented protocol', () => {
  const { InputFactory, request } = setup();
  expect(InputFactory.create('missing', 'Absent')).toBeNull();
  expect(InputFactory.fromName('Absent')).toBeNull();
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['source.create', ['missing', 'Absent', {}]],
    ['source.fromName', ['Absent']],
  ]);
});

const getters = [
  ['id', 'test_input'], ['name', 'Updated'], ['type', 0], ['status', 0], ['outputFlags', 3],
  ['configurable', true], ['active', true], ['showing', false], ['width', 1920], ['height', 1080],
  ['flags', 7], ['muted', false], ['enabled', true], ['volume', 0.5], ['audioMixers', 63],
  ['monitoringType', 2], ['deinterlaceFieldOrder', 1], ['deinterlaceMode', 4],
  ['syncOffset', { sec: -1, nsec: -2 }], ['settings', { nested: { enabled: true } }],
  ['slowUncachedSettings', { file: 'updated' }],
] as const;

test.each(getters)('getter %s always reads the backend', (property, value) => {
  const { create, respond, request } = setup();
  const source = create();
  respond.mockReturnValue(value as BridgeValue);
  expect(source[property]).toEqual(value);
  expect(source[property]).toEqual(value);
  expect(request.mock.calls.slice(1).map(([message]) => [message.operation, message.args])).toEqual([
    ['source.get', ['9007199254740993', property]], ['source.get', ['9007199254740993', property]],
  ]);
});

test.each(['input', 'filter'])('%s settings reads isolate nested transport snapshots without caching', kind => {
  const { session, respond, request } = setup();
  const factories = createSourceFacade(session);
  respond.mockReturnValueOnce({ kind, id: 'same-uid' });
  const source = kind === 'input' ? factories.InputFactory.create('test', 'name')!
    : factories.FilterFactory.create('test', 'name')!;
  const wire = { nested: { items: [{ value: 'original' }] } };
  respond.mockReturnValue(wire);
  const first = source.settings;
  (first.nested as typeof wire.nested).items[0].value = 'caller mutation';
  expect(wire.nested.items[0].value).toBe('original');
  wire.nested.items[0].value = 'native mutation';
  expect((first.nested as typeof wire.nested).items[0].value).toBe('caller mutation');
  expect(source.settings).toEqual(wire);
  const uncached = source.slowUncachedSettings;
  (uncached.nested as typeof wire.nested).items[0].value = 'uncached caller mutation';
  expect(source.slowUncachedSettings).toEqual(wire);
  expect(request.mock.calls.slice(1).map(([message]) => message.args[1])).toEqual([
    'settings', 'settings', 'slowUncachedSettings', 'slowUncachedSettings',
  ]);
});

test('native changes are visible without events and before queued source callbacks or after callbacks stop', async () => {
  const { session, create, respond, request, emit } = setup();
  const source = create();
  let name = 'original';
  let settings = { text: 'original' };
  respond.mockImplementation(message => message.args[1] === 'name' ? name : settings);
  const callback = jest.fn();
  session.subscribe('source', callback);
  expect(source.name).toBe('original');
  expect(source.settings).toEqual(settings);
  name = 'native rename without dimensions changing';
  settings = { text: 'plugin changed settings without an event' };
  expect(source.name).toBe(name);
  expect(source.settings).toEqual(settings);
  emit({ generation: 'older-subscription', sources: [{ name, width: 2, height: 3, flags: 1 }] });
  name = 'changed again before delivery';
  expect(source.name).toBe(name);
  expect(callback).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(callback).toHaveBeenCalledTimes(1);
  session.stopCallbacks();
  settings = { text: 'changed with callbacks stopped' };
  expect(source.settings).toEqual(settings);
  expect(request.mock.calls.filter(([message]) => message.operation === 'source.get')).toHaveLength(6);
});

test.each(['input', 'filter'])('%s cross-renderer writes and plugin actions never leave cached source getters', kind => {
  const { session, respond, request } = setup();
  const facade = createSourceFacade(session);
  respond.mockReturnValueOnce({ kind, id: 'shared' });
  const source = kind === 'input' ? facade.InputFactory.create('test', 'name')!
    : facade.FilterFactory.create('test', 'name')!;
  let name = 'original';
  let text = 'original';
  respond.mockImplementation(message => {
    if (message.operation === 'source.get') return message.args[1] === 'name' ? name : { nested: { text } };
    if (message.operation === 'source.set') name = String(message.args[2]);
    if (message.operation === 'source.update') text = 'plugin normalized update';
    if (message.operation === 'source.save') text = 'plugin save';
    if (message.operation === 'source.propertyClicked') { text = 'plugin button'; return false; }
    if (message.operation === 'source.propertyModified') { text = 'plugin modified'; return false; }
    if (message.operation === 'source.properties') return [{
      name: 'action', description: '', longDescription: '', enabled: true, visible: true, type: 8, details: {},
    }];
    return null;
  });
  const owner = new MainBridgeReferenceRpc(() => facade);
  const child = new ChildBridgeReferenceRpc(message => structuredClone(owner.execute(structuredClone(message))));
  const otherChild = new ChildBridgeReferenceRpc(message => structuredClone(owner.execute(structuredClone(message))));
  const remote = child.decode(structuredClone(owner.encode(source)));
  const observer = otherChild.decode(structuredClone(owner.encode(source)));
  expect(remote.name).toBe('original');
  const snapshot = observer.settings;
  remote.name = 'renamed in another renderer';
  expect(observer.name).toBe('renamed in another renderer');
  expect(source.name).toBe('renamed in another renderer');
  remote.update({ text: 'requested value' });
  expect(observer.settings).toEqual({ nested: { text: 'plugin normalized update' } });
  remote.save();
  expect(observer.settings).toEqual({ nested: { text: 'plugin save' } });
  expect(remote.properties.first().buttonClicked()).toBe(true);
  expect(observer.settings).toEqual({ nested: { text: 'plugin modified' } });
  expect(snapshot).toEqual({ nested: { text: 'original' } });
  text = 'native change without RPC';
  expect(remote.settings).toEqual({ nested: { text } });
  expect(request.mock.calls.filter(([message]) => message.operation === 'source.get')).toHaveLength(8);
  const count = request.mock.calls.length;
  if (kind === 'input') remote.release();
  else remote.remove();
  expectCode(() => observer.settings, 'invalid_handle');
  expect(request).toHaveBeenCalledTimes(count + 1);
});

test('previously read getters reject closed generations and new sessions fetch the reused UID', () => {
  const old = setup();
  const source = old.create();
  old.respond.mockReturnValue('old name');
  expect(source.name).toBe('old name');
  old.respond.mockReturnValue({ text: 'old settings' });
  expect(source.settings).toEqual({ text: 'old settings' });
  old.disconnect();
  expectCode(() => source.name, 'session_closed');
  expectCode(() => source.settings, 'session_closed');
  expect(old.request).toHaveBeenCalledTimes(3);
  const next = setup();
  const replacement = next.create();
  next.respond.mockReturnValue('new name');
  expect(replacement.name).toBe('new name');
  next.respond.mockReturnValue({ text: 'new settings' });
  expect(replacement.settings).toEqual({ text: 'new settings' });
  expect(next.request).toHaveBeenCalledTimes(3);
});

const setters = [
  ['name', 'Updated'], ['flags', 7], ['muted', true], ['enabled', false], ['volume', 0.75],
  ['syncOffset', { sec: 1, nsec: 20 }], ['audioMixers', 63], ['monitoringType', 2],
  ['deinterlaceFieldOrder', 1], ['deinterlaceMode', 4],
] as const;

test.each(setters)('setter %s forwards immediately without local state', (property, value) => {
  const { create, respond, request } = setup();
  const source = create();
  Object.assign(source, { [property]: value });
  expect(request.mock.calls[1][0]).toMatchObject({
    operation: 'source.set', args: ['9007199254740993', property, value],
  });
  respond.mockReturnValueOnce(value as BridgeValue);
  expect(source[property]).toEqual(value);
  expect(request.mock.calls[2][0].operation).toBe('source.get');
});

test('update, save and remove forward without merging settings or releasing the handle', () => {
  const { create, respond, request } = setup();
  const source = create();
  source.update({ partial: 1 });
  source.save();
  source.remove();
  respond.mockReturnValueOnce('After remove');
  expect(source.name).toBe('After remove');
  expect(request.mock.calls.slice(1).map(([message]) => [message.operation, message.args])).toEqual([
    ['source.update', ['9007199254740993', { partial: 1 }]],
    ['source.save', ['9007199254740993']],
    ['source.remove', ['9007199254740993']],
    ['source.get', ['9007199254740993', 'name']],
  ]);
});

test('lookups have distinct wrappers; borrowed and created wrappers both forward OSN release', () => {
  const { create, InputFactory, respond, request } = setup();
  const owner = create();
  respond.mockReturnValue({ id: '9007199254740993', kind: 'input' });
  const first = InputFactory.fromName('Original')!;
  const second = InputFactory.fromName('Original')!;
  expect(first).not.toBe(owner);
  expect(second).not.toBe(first);
  first.release();
  first.release();
  expectCode(() => first.save(), 'invalid_handle');
  second.save();
  owner.release();
  owner.release();
  expectCode(() => owner.save(), 'invalid_handle');
  second.save();
  expect(request.mock.calls.filter(([message]) => message.operation === 'source.release')
    .map(([message]) => message.args)).toEqual([
    ['9007199254740993'], ['9007199254740993'],
  ]);
});

test('borrowed release leaves other wrappers to observe backend destruction or surviving references', () => {
  const { create, InputFactory, respond, request } = setup();
  const owner = create();
  respond.mockReturnValueOnce({ id: '9007199254740993', kind: 'input' });
  const borrowed = InputFactory.fromName('Original')!;
  borrowed.release();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'invalid_handle', message: 'Source was destroyed' },
  }) as any);
  expectCode(() => owner.name, 'invalid_handle');
  expect(request.mock.calls[3][0]).toMatchObject({
    operation: 'source.get', args: ['9007199254740993', 'name'],
  });
  respond.mockReturnValueOnce(null);
  expect(InputFactory.fromName('Original')).toBeNull();
});

test.each(['created', 'borrowed'])('failed %s release retains the handle for an explicit retry', ownership => {
  const { create, InputFactory, respond, request } = setup();
  respond.mockReturnValue({ id: '9007199254740993', kind: 'input' });
  const source = ownership === 'created' ? create() : InputFactory.fromName('Original')!;
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'busy', message: 'Source is busy' },
  }) as any);
  expectCode(() => source.release(), 'busy');
  source.save();
  source.release();
  expectCode(() => source.save(), 'invalid_handle');
});

test('closed sessions reject all core operations before contacting the transport', () => {
  const { create, InputFactory, disconnect, request } = setup();
  const source = create();
  disconnect();
  for (const action of [
    () => source.name, () => { source.muted = true; }, () => source.update({}),
    () => source.remove(), () => source.save(), () => source.release(),
    () => InputFactory.fromName('Original'), () => InputFactory.types(),
  ]) expectCode(action, 'session_closed');
  expect(request).toHaveBeenCalledTimes(1);
});

test.each([{}, { id: '', kind: 'input' }, { id: '1', kind: 'unknown' }, 3, []])(
  'malformed source descriptors close the session: %j', descriptor => {
    const { InputFactory, respond, close } = setup();
    respond.mockReturnValueOnce(descriptor as BridgeValue);
    expectCode(() => InputFactory.fromName('Source'), 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['name', 0], ['width', '1920'], ['muted', 1], ['settings', []],
  ['slowUncachedSettings', null], ['syncOffset', { sec: '1', nsec: 2 }],
] as const)('invalid %s reply closes the session', (property, value) => {
  const { create, respond, close } = setup();
  const source = create();
  respond.mockReturnValueOnce(value as BridgeValue);
  expectCode(() => source[property], 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('invalid types and invalid outgoing values are rejected', () => {
  const { InputFactory, respond } = setup();
  respond.mockReturnValueOnce(['test_input', 1]);
  expectCode(() => InputFactory.types(), 'invalid_reply');
  const { create, request } = setup();
  const source = create();
  expectCode(() => { source.volume = Infinity; }, 'invalid_request');
  expectCode(() => source.update({ invalid: undefined } as any), 'invalid_request');
  expect(request).toHaveBeenCalledTimes(1);
});

test.each([
  ['seek', 'time', 1234], ['getDuration', 'duration', 5678], ['getMediaState', 'state', 6],
] as const)('media %s reads synchronously without caching', (member, property, value) => {
  const { create, respond, request } = setup();
  const source = create();
  const read = () => member === 'seek' ? source.seek : source[member]();
  respond.mockReturnValueOnce(value).mockReturnValueOnce(value + 1);
  expect(read()).toBe(value);
  expect(read()).toBe(value + 1);
  expect(request.mock.calls.slice(1).map(([message]) => [message.operation, message.args])).toEqual([
    ['source.mediaGet', ['9007199254740993', property]],
    ['source.mediaGet', ['9007199254740993', property]],
  ]);
});

test.each([0, 1, 2, 3, 4, 5, 6, 7])('media state %i remains the native numeric state', state => {
  const { create, respond } = setup();
  const source = create();
  respond.mockReturnValueOnce(state);
  expect(source.getMediaState()).toBe(state);
});

test.each([
  [0, 0], [1234.9, 1234], [-1234.9, -1234], ['2500.7', 2500], [null, 0], [true, 1],
  [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  [-Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER],
  [4503599627370495.5, 4503599627370495],
  [-4503599627370495.5, -4503599627370495],
] as const)('media seek converts %j using OSN number/int64 semantics', (value, expected) => {
  const { create, request, respond } = setup();
  const source = create();
  respond.mockReturnValueOnce(expected);
  source.seek = value as number;
  expect(request.mock.calls[1][0]).toMatchObject({
    operation: 'source.mediaSetTime', args: ['9007199254740993', expected],
  });
});

test.each([
  NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, -Number.MAX_SAFE_INTEGER - 1,
  2 ** 63, -(2 ** 63) - 2048,
])(
  'media seek rejects non-finite or unsafe %j without a request', value => {
    const { create, request } = setup();
    const source = create();
    expectCode(() => { source.seek = value; }, 'invalid_request');
    expect(request).toHaveBeenCalledTimes(1);
  },
);

test.each(['play', 'pause', 'restart', 'stop'] as const)(
  'media %s forwards immediately and returns undefined', method => {
    const { create, request, respond } = setup();
    const source = create();
    respond.mockReturnValueOnce(null);
    expect(source[method]()).toBeUndefined();
    expect(request.mock.calls[1][0]).toMatchObject({
      operation: 'source.mediaControl', args: ['9007199254740993', method],
    });
    request.mockImplementationOnce(message => ({
      ...message, ok: false, error: { code: 'invalid_reference', message: 'Source was destroyed' },
    }) as any);
    expectCode(() => source[method](), 'invalid_reference');
  },
);

test.each(['seek', 'getDuration', 'getMediaState'] as const)(
  'malformed media %s replies close the session', member => {
    const { create, respond, close } = setup();
    const source = create();
    respond.mockReturnValueOnce('invalid');
    expectCode(() => member === 'seek' ? source.seek : source[member](), 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test('seek ignores post-set time and reads fresh backend time without caching', () => {
  const { create, respond, request } = setup();
  const source = create();
  respond.mockReturnValueOnce(1200).mockReturnValueOnce(1400);
  source.seek = 1500;
  expect(source.seek).toBe(1400);
  expect(request.mock.calls.slice(1).map(([message]) => [message.operation, message.args])).toEqual([
    ['source.mediaSetTime', ['9007199254740993', 1500]],
    ['source.mediaGet', ['9007199254740993', 'time']],
  ]);
});

test.each(['seek', 'play'] as const)('malformed media mutation %s reply closes the session', member => {
  const { create, respond, close } = setup();
  const source = create();
  respond.mockReturnValueOnce(member === 'seek' ? null : 0);
  expectCode(() => {
    if (member === 'seek') source.seek = 100;
    else source.play();
  }, 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('media getter and seek preserve backend errors without closing the session', () => {
  const { create, request, close, respond } = setup();
  const source = create();
  for (const action of [() => source.getDuration(), () => { source.seek = 100; }]) {
    request.mockImplementationOnce(message => ({
      ...message, ok: false, error: { code: 'invalid_reference', message: 'Source was destroyed' },
    }) as any);
    expectCode(action, 'invalid_reference');
  }
  expect(close).not.toHaveBeenCalled();
  respond.mockReturnValueOnce(0);
  expect(source.getMediaState()).toBe(0);
});

test.each(['release', 'disconnect'] as const)('media rejects %s before contacting native code', end => {
  const { create, request, disconnect } = setup();
  const source = create();
  if (end === 'release') source.release();
  else disconnect();
  const requests = request.mock.calls.length;
  for (const action of [
    () => source.seek, () => { source.seek = 100; }, () => source.getDuration(),
    () => source.getMediaState(), () => source.play(), () => source.pause(),
    () => source.restart(), () => source.stop(),
  ]) expectCode(action, end === 'release' ? 'invalid_handle' : 'session_closed');
  expect(request).toHaveBeenCalledTimes(requests);
});

test('unsupported APIs fail explicitly without issuing requests', () => {
  const { create, InputFactory, request } = setup();
  const source = create();
  for (const action of [
    () => source.copyFilters(null), () => source.duplicate(), () => source.sendMessage({}),
    () => source.callHandler('handler', ''),
    () => InputFactory.getPublicSources(),
  ]) expectCode(action, 'not_implemented');
  expect(request).toHaveBeenCalledTimes(1);
});
