import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createSceneFacade, Scene } from './scene-facade';
import { createSourceFacade, InputSource, resolveInputSource } from './source-facade';
import { SourceProperties } from './source-properties';
import { createTransitionFacade, resolveTransitionSource, Transition, wrapTransitionSource } from './transition-facade';

const transitionDescriptor = { kind: 'transition', id: '9007199254740993' };
const sceneDescriptor = { kind: 'scene', id: '9007199254740995' };
const inputDescriptor = { kind: 'input', id: '9007199254740997' };

function setup() {
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  let disconnected = () => {};
  const session = new BridgeSession('transition-session', {
    request, close,
    subscribe: (_listener, onDisconnect) => {
      disconnected = onDisconnect;
      return () => {};
    },
  }, jest.fn());
  const facade = createTransitionFacade(session);
  function transition() {
    respond.mockReturnValueOnce(transitionDescriptor);
    return facade.TransitionFactory.create('cut_transition', 'Cut')!;
  }
  function scene() {
    respond.mockReturnValueOnce(sceneDescriptor);
    return createSceneFacade(session).SceneFactory.create('Scene')!;
  }
  function input() {
    respond.mockReturnValueOnce(inputDescriptor);
    return createSourceFacade(session).InputFactory.create('test_input', 'Input')!;
  }
  const calls = () => request.mock.calls.map(([message]) => [message.operation, message.args]);
  return { ...facade, session, respond, request, close, transition, scene, input, calls, disconnect: () => disconnected() };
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

test('factory creates public/private transitions and lookups as distinct synchronous wrappers', () => {
  const { TransitionFactory, respond, calls, session } = setup();
  const settings = { color: 123, switch_point: 0.5 };
  respond.mockReturnValue(transitionDescriptor);
  const first = TransitionFactory.create('fade_to_color_transition', 'Fade', settings, { ignored: true })!;
  const second = TransitionFactory.fromName('Fade')!;
  const third = TransitionFactory.createPrivate('fade_transition', 'Private')!;
  expect(first).toBeInstanceOf(Transition);
  expect(first).not.toBe(second);
  expect(second).not.toBe(third);
  expect(resolveTransitionSource(session, first)).toBe(transitionDescriptor.id);
  expectCode(() => resolveInputSource(session, first as unknown as InputSource), 'invalid_handle');
  expect(calls()).toEqual([
    ['transition.create', ['fade_to_color_transition', 'Fade', settings]],
    ['transition.fromName', ['Fade']], ['transition.createPrivate', ['fade_transition', 'Private', {}]],
  ]);
});

test('empty types and failed factories preserve empty/null wire conventions', () => {
  const { TransitionFactory, respond, calls } = setup();
  respond.mockReturnValueOnce([]).mockReturnValueOnce(['cut_transition', 'fade_transition']);
  expect(TransitionFactory.types()).toEqual([]);
  expect(TransitionFactory.types()).toEqual(['cut_transition', 'fade_transition']);
  expect(TransitionFactory.create('unknown', 'Absent')).toBeNull();
  expect(TransitionFactory.createPrivate('unknown', 'Absent', {})).toBeNull();
  expect(TransitionFactory.fromName('Absent')).toBeNull();
  expect(calls().slice(0, 2)).toEqual([['transition.types', []], ['transition.types', []]]);
});

test('set/start/clear use scene source UID and return native start success/failure', () => {
  const { transition, scene, respond, calls } = setup();
  const cut = transition();
  const destination = scene();
  expect(cut.set(destination)).toBeUndefined();
  respond.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect(cut.start(300, destination)).toBe(true);
  expect(cut.start(0, destination)).toBe(false);
  expect(cut.clear()).toBeUndefined();
  expect(calls().slice(2)).toEqual([
    ['transition.set', [transitionDescriptor.id, sceneDescriptor.id]],
    ['transition.start', [transitionDescriptor.id, 300, sceneDescriptor.id]],
    ['transition.start', [transitionDescriptor.id, 0, sceneDescriptor.id]],
    ['transition.clear', [transitionDescriptor.id]],
  ]);
});

test.each([[300.9, 300], [-1, 4294967295], [4294967297, 1], [NaN, 0], [Infinity, 0]])(
  'start duration %s matches OSN Uint32Value coercion to %s', (duration, wireDuration) => {
    const { transition, scene, respond, calls } = setup();
    const cut = transition();
    const destination = scene();
    respond.mockReturnValueOnce(true);
    expect(cut.start(duration, destination)).toBe(true);
    expect(calls().at(-1)).toEqual(['transition.start', [transitionDescriptor.id, wireDuration, sceneDescriptor.id]]);
  },
);

test('set/start accept genuine source wrappers without confusing source type IDs with handles', () => {
  const { transition, input, respond, calls } = setup();
  const cut = transition();
  const destination = input();
  cut.set(destination);
  respond.mockReturnValueOnce(true);
  cut.start(100, destination);
  expect(calls().slice(-2)).toEqual([
    ['transition.set', [transitionDescriptor.id, inputDescriptor.id]],
    ['transition.start', [transitionDescriptor.id, 100, inputDescriptor.id]],
  ]);
});

test('set accepts transition/filter Source wrappers but input resolver remains input-only', () => {
  const { transition, respond, calls, session } = setup();
  const cut = transition();
  respond.mockReturnValueOnce({ kind: 'filter', id: 'filter-uid' });
  const filter = createSourceFacade(session).FilterFactory.create('color_filter', 'Filter')!;
  cut.set(filter);
  cut.set(cut);
  expect(calls().slice(-2)).toEqual([
    ['transition.set', [transitionDescriptor.id, 'filter-uid']],
    ['transition.set', [transitionDescriptor.id, transitionDescriptor.id]],
  ]);
  expectCode(() => resolveInputSource(session, cut as unknown as InputSource), 'invalid_handle');
});

test('active Scene/Input lookups return distinct correctly typed wrappers with opaque identities', () => {
  const { transition, respond, session, calls } = setup();
  const cut = transition();
  respond.mockReturnValueOnce(sceneDescriptor).mockReturnValueOnce(sceneDescriptor)
    .mockReturnValueOnce(inputDescriptor).mockReturnValueOnce(inputDescriptor);
  const scene = cut.getActiveSource() as Scene;
  expect(scene).toBeInstanceOf(Scene);
  expect(cut.getActiveSource()).not.toBe(scene);
  expect(resolveInputSource(session, scene.source)).toBe(sceneDescriptor.id);
  const input = cut.getActiveSource() as InputSource;
  expect(input).toBeInstanceOf(InputSource);
  expect(cut.getActiveSource()).not.toBe(input);
  expect(resolveInputSource(session, input)).toBe(inputDescriptor.id);
  expect(calls().slice(-4)).toEqual(Array(4).fill(['transition.getActiveSource', [transitionDescriptor.id]]));
});

test('no-active source throws as in OSN; non-Input/Scene descriptors map to undefined', () => {
  const { transition, respond, request, close } = setup();
  const cut = transition();
  expectCode(() => cut.getActiveSource(), 'invalid_reference');
  respond.mockReturnValueOnce(transitionDescriptor).mockReturnValueOnce({ kind: 'filter', id: 'filter' });
  expect(cut.getActiveSource()).toBeUndefined();
  expect(cut.getActiveSource()).toBeUndefined();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'invalid_reference', message: 'No active source' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => cut.getActiveSource(), 'invalid_reference');
  expect(close).not.toHaveBeenCalled();
});

const properties = [
  ['id', 'cut_transition'], ['name', 'Cut'], ['type', 2], ['status', 0], ['outputFlags', 1],
  ['configurable', true], ['flags', 8], ['muted', false], ['enabled', true],
  ['settings', { color: 123 }], ['slowUncachedSettings', { color: 234 }],
] as const;

test.each(properties)('Source getter %s fetches backend data without caching', (property, value) => {
  const { transition, respond, calls } = setup();
  const cut = transition();
  respond.mockReturnValue(value as BridgeValue);
  expect(cut[property]).toEqual(value);
  expect(cut[property]).toEqual(value);
  expect(calls().slice(-2)).toEqual(Array(2).fill(['source.get', [transitionDescriptor.id, property]]));
});

test('Source setters/update/save route the same UID and never mutate speculative state', () => {
  const { transition, calls } = setup();
  const cut = transition();
  cut.name = 'Renamed';
  cut.flags = 8;
  cut.muted = true;
  cut.enabled = false;
  cut.update({ color: 123 });
  cut.save();
  expect(calls().slice(1)).toEqual([
    ['source.set', [transitionDescriptor.id, 'name', 'Renamed']],
    ['source.set', [transitionDescriptor.id, 'flags', 8]],
    ['source.set', [transitionDescriptor.id, 'muted', true]],
    ['source.set', [transitionDescriptor.id, 'enabled', false]],
    ['source.update', [transitionDescriptor.id, { color: 123 }]], ['source.save', [transitionDescriptor.id]],
  ]);
});

test('properties share Source property implementation used by transition DefaultManager', () => {
  const { transition, respond, calls } = setup();
  const cut = transition();
  respond.mockReturnValueOnce([{
    name: 'color', description: 'Color', longDescription: '', enabled: true, visible: true,
    type: 7, details: {}, value: 123,
  }]);
  const properties = cut.properties!;
  expect(properties).toBeInstanceOf(SourceProperties);
  expect(properties.count()).toBe(1);
  expect(properties.first()!.value).toBe(123);
  respond.mockReturnValueOnce(true);
  expect(properties.first()!.modified({ color: 234 })).toBe(true);
  expect(calls().slice(-2)).toEqual([
    ['source.properties', [transitionDescriptor.id]],
    ['source.propertyModified', [transitionDescriptor.id, 'color', { color: 234 }]],
  ]);
  expect(cut.properties).toBeUndefined();
});

test('release is forwarded repeatedly and keeps the transition UID usable while output retains it', () => {
  const { transition, respond, calls, session } = setup();
  const cut = transition();
  cut.release();
  cut.release();
  expect(resolveTransitionSource(session, cut)).toBe(transitionDescriptor.id);
  respond.mockReturnValueOnce('Cut');
  expect(cut.name).toBe('Cut');
  cut.clear();
  expect(calls().slice(1)).toEqual([
    ['source.release', [transitionDescriptor.id]], ['source.release', [transitionDescriptor.id]],
    ['source.get', [transitionDescriptor.id, 'name']], ['transition.clear', [transitionDescriptor.id]],
  ]);
});

test('remove invalidates only its own wrapper, not a separate lookup for the same native UID', () => {
  const { transition, respond, TransitionFactory, calls, session } = setup();
  const first = transition();
  respond.mockReturnValueOnce(transitionDescriptor);
  const second = TransitionFactory.fromName('Cut')!;
  first.remove();
  const count = calls().length;
  expectCode(() => first.clear(), 'invalid_handle');
  expectCode(() => first.release(), 'invalid_handle');
  expectCode(() => first.remove(), 'invalid_handle');
  expectCode(() => resolveTransitionSource(session, first), 'invalid_handle');
  expect(calls()).toHaveLength(count);
  second.clear();
});

test('failed remove keeps wrapper valid; native start/self-target failures propagate without closing session', () => {
  const { transition, request, calls, session, close } = setup();
  const cut = transition();
  const reject = (message: BridgeRequest) => ({
    ...message, ok: false, error: { code: 'invalid_reference', message: 'Rejected' },
  } as unknown as ReturnType<typeof request>);
  request.mockImplementationOnce(reject);
  expectCode(() => cut.remove(), 'invalid_reference');
  expect(resolveTransitionSource(session, cut)).toBe(transitionDescriptor.id);
  request.mockImplementationOnce(reject);
  expectCode(() => cut.start(200, cut), 'invalid_reference');
  expect(calls().at(-1)).toEqual(['transition.start', [transitionDescriptor.id, 200, transitionDescriptor.id]]);
  expect(close).not.toHaveBeenCalled();
});

test('forged/foreign/released targets fail locally before transport requests', () => {
  const local = setup();
  const cut = local.transition();
  const foreign = setup();
  const foreignInput = foreign.input();
  const foreignScene = foreign.scene();
  const removed = local.transition();
  removed.remove();
  const input = local.input();
  input.release();
  for (const target of [foreignInput, foreignScene, foreign.transition(), removed, input,
    Object.create(Transition.prototype), Object.create(InputSource.prototype), {}]) {
    const count = local.calls().length;
    expectCode(() => cut.set(target), 'invalid_handle');
    expectCode(() => cut.start(100, target), 'invalid_handle');
    expect(local.calls()).toHaveLength(count);
  }
  expectCode(() => resolveTransitionSource(local.session, Object.create(Transition.prototype)), 'invalid_handle');
});

test('disconnect rejects transition operations and stale targets without transport requests', () => {
  const { transition, scene, disconnect, calls, session } = setup();
  const cut = transition();
  const target = scene();
  disconnect();
  const count = calls().length;
  expectCode(() => cut.getActiveSource(), 'session_closed');
  expectCode(() => cut.set(target), 'session_closed');
  expectCode(() => resolveTransitionSource(session, cut), 'session_closed');
  expect(calls()).toHaveLength(count);
});

test.each([{}, { kind: 'input', id: '1' }, { kind: 'transition', id: '' }, { kind: 'transition', id: 42 }])(
  'malformed transition descriptor %j closes the session', value => {
    const { session, close } = setup();
    expectCode(() => wrapTransitionSource(session, value as BridgeValue), 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['types', 3], ['name', 3], ['type', 'wrong'], ['configurable', 1], ['settings', []],
  ['active', { kind: 'unknown', id: '1' }], ['start', 1], ['clear', false], ['update', true],
])('invalid %s result fails closed', (property, value) => {
  const { transition, scene, respond, TransitionFactory, close } = setup();
  const cut = transition();
  const target = scene();
  respond.mockReturnValueOnce(value as BridgeValue);
  expectCode(() => {
    switch (property) {
      case 'types': return TransitionFactory.types();
      case 'name': return cut.name;
      case 'type': return cut.type;
      case 'configurable': return cut.configurable;
      case 'settings': return cut.settings;
      case 'active': return cut.getActiveSource();
      case 'start': return cut.start(100, target);
      case 'clear': return cut.clear();
      default: return cut.update({});
    }
  }, 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['load', 'callHandler', 'sendMouseClick', 'sendMouseMove', 'sendMouseWheel', 'sendFocus', 'sendKeyClick'] as const)(
  'complex interaction %s is explicitly unsupported without backend work', member => {
    const { transition, calls } = setup();
    const cut = transition();
    const count = calls().length;
    expectCode(() => cut[member](), 'not_implemented');
    expect(calls()).toHaveLength(count);
  },
);
