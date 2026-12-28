import { BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createGlobalFacade } from './global-facade';
import { createSceneFacade, Scene } from './scene-facade';
import { createSourceFacade, InputSource } from './source-facade';
import { createTransitionFacade, Transition } from './transition-facade';

function setup() {
  const respond = jest.fn((_request: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('global-test', {
    request, close, subscribe: () => () => {},
  }, jest.fn());
  return { session, respond, request, close, ...createGlobalFacade(session) };
}

test.each([
  ['input', InputSource], ['scene', Scene], ['transition', Transition],
] as const)('output getter returns distinct %s wrappers', (kind, constructor) => {
  const { Global, respond, request } = setup();
  respond.mockReturnValue({ kind, id: '9007199254740993' });
  const source = Global.getOutputSource(0);
  expect(source).toBeInstanceOf(constructor);
  expect(Global.getOutputSource(0)).not.toBe(source);
  expect(request.mock.calls[0][0].args).toEqual([0]);
});

test('empty and filter outputs match the fixed client undefined result', () => {
  const { Global, respond } = setup();
  expect(Global.getOutputSource(0)).toBeUndefined();
  respond.mockReturnValue({ kind: 'filter', id: 'filter' });
  expect(Global.getOutputSource(0)).toBeUndefined();
});

test.each(['input', 'scene', 'transition', 'filter'] as const)('setter resolves a %s wrapper', kind => {
  const { Global, respond, request, session } = setup();
  respond.mockReturnValueOnce({ kind, id: 'opaque' });
  const sources = createSourceFacade(session);
  const source = kind === 'input' ? sources.InputFactory.create('color', 'input')!
    : kind === 'filter' ? sources.FilterFactory.create('gain', 'filter')!
      : kind === 'scene' ? createSceneFacade(session).SceneFactory.create('scene')
        : createTransitionFacade(session).TransitionFactory.create('cut', 'cut');
  Global.setOutputSource(0, source);
  expect(request.mock.calls[1][0]).toMatchObject({ operation: 'global.setOutputSource', args: [0, 'opaque'] });
});

test('setter accepts scene.source and null and converts channels to uint32', () => {
  const { Global, respond, request, session } = setup();
  respond.mockReturnValueOnce({ kind: 'scene', id: 'scene' });
  const scene = createSceneFacade(session).SceneFactory.create('scene')!;
  Global.setOutputSource(4294967296, scene.source);
  Global.setOutputSource(0, null);
  Global.setOutputSource(0, undefined);
  expect(request.mock.calls.slice(1).map(([message]) => message.args)).toEqual([
    [0, 'scene'], [0, null], [0, null],
  ]);
});

test('foreign and forged wrappers are rejected before mutation', () => {
  const local = setup();
  const foreign = setup();
  foreign.respond.mockReturnValueOnce({ kind: 'input', id: 'foreign' });
  const source = createSourceFacade(foreign.session).InputFactory.create('color', 'foreign')!;
  expect(() => local.Global.setOutputSource(0, source)).toThrow(expect.objectContaining({ code: 'invalid_handle' }));
  expect(() => local.Global.setOutputSource(0, Object.create(InputSource.prototype)))
    .toThrow(expect.objectContaining({ code: 'invalid_handle' }));
  expect(local.request).not.toHaveBeenCalled();
});

test.each([{}, { kind: 'unknown', id: 'id' }, { kind: 'scene', id: '' }, true])(
  'malformed output descriptors close the session: %j', value => {
    const { Global, respond, close } = setup();
    respond.mockReturnValue(value as BridgeValue);
    expect(() => Global.getOutputSource(0)).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test('invalid mutation responses close the session', () => {
  const { Global, respond, close } = setup();
  respond.mockReturnValue(true);
  expect(() => Global.setOutputSource(0, null)).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
  expect(close).toHaveBeenCalledTimes(1);
});

test('locale, frame statistics and type flags preserve synchronous values', () => {
  const { Global, respond, request } = setup();
  respond.mockReturnValueOnce('ja-JP');
  expect(Global.locale).toBe('ja-JP');
  Global.locale = 'en-US';
  respond.mockReturnValueOnce(7).mockReturnValueOnce(123).mockReturnValueOnce(9);
  expect(Global.laggedFrames).toBe(7);
  expect(Global.totalFrames).toBe(123);
  expect(Global.getOutputFlagsFromId('gain_filter')).toBe(9);
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['global.get', ['locale']], ['global.set', ['locale', 'en-US']],
    ['global.get', ['laggedFrames']], ['global.get', ['totalFrames']],
    ['global.getOutputFlagsFromId', ['gain_filter']],
  ]);
});

test.each([-1, 0.5, 4294967296, '1', null])('invalid frame counts close the session: %j', value => {
  const { Global, respond, close } = setup();
  respond.mockReturnValue(value);
  expect(() => Global.totalFrames).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['scene', 'transition', 'filter'] as const)('removed %s wrappers are rejected before setting output', kind => {
  const { Global, respond, request, session } = setup();
  respond.mockReturnValueOnce({ kind, id: 'removed' });
  const source = kind === 'scene' ? createSceneFacade(session).SceneFactory.create('scene')!
    : kind === 'transition' ? createTransitionFacade(session).TransitionFactory.createPrivate('cut', 'cut')!
      : createSourceFacade(session).FilterFactory.create('gain', 'gain')!;
  source.remove();
  request.mockClear();
  expect(() => Global.setOutputSource(0, source)).toThrow(expect.objectContaining({ code: 'invalid_handle' }));
  expect(request).not.toHaveBeenCalled();
});

test('closed sessions reject getters and setters', () => {
  const { Global, session } = setup();
  session.close();
  expect(() => Global.getOutputSource(0)).toThrow(expect.objectContaining({ code: 'session_closed' }));
  expect(() => Global.setOutputSource(0, null)).toThrow(expect.objectContaining({ code: 'session_closed' }));
});
