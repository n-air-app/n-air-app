import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createOutputFacade, OutputSignalInfo } from './output-facade';
import { createVideoFacade, VideoContext } from './video-facade';

function setup() {
  let receive: (event: unknown) => void = () => {};
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const callbackError = jest.fn();
  const session = new BridgeSession('output-session', {
    request,
    subscribe: listener => { receive = listener; return () => {}; },
    close,
  }, callbackError);
  const facade = createOutputFacade(session);
  const event = (value: BridgeValue) => receive({ version: 1, session: session.id, event: 'output.signal', value });
  return { facade, session, respond, request, close, callbackError, event };
}

const info: OutputSignalInfo = {
  type: 'streaming', signal: 'stop', code: -1, error: 'Output failed', service: 'vertical',
};

function expectCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error('Expected BridgeError');
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
  }
}

test('output controls synchronously forward OSN service ids and return undefined', () => {
  const { facade: f, request, respond } = setup();
  respond.mockReturnValue(true);
  expect(f.OBS_service_startStreaming()).toBeUndefined();
  expect(f.OBS_service_startStreaming('vertical')).toBeUndefined();
  expect(f.OBS_service_startStreaming('horizontal')).toBeUndefined();
  expect(f.OBS_service_stopStreaming(false, 'vertical')).toBeUndefined();
  expect(f.OBS_service_stopStreaming(true, 'unknown')).toBeUndefined();
  expect(f.OBS_service_startRecording()).toBeUndefined();
  expect(f.OBS_service_stopRecording()).toBeUndefined();
  expect(f.OBS_service_startReplayBuffer()).toBeUndefined();
  expect(f.OBS_service_stopReplayBuffer(true)).toBeUndefined();
  expect(f.OBS_service_processReplayBufferHotkey()).toBeUndefined();
  expect(f.OBS_service_splitFile()).toBeUndefined();
  expect(request.mock.calls.map(([r]) => [r.operation, r.args])).toEqual([
    ['output.start', ['streaming', 0]], ['output.start', ['streaming', 1]],
    ['output.start', ['streaming', 0]], ['output.stop', ['streaming', 1, false]],
    ['output.stop', ['streaming', 0, true]], ['output.start', ['recording', 0]],
    ['output.stop', ['recording', 0, false]], ['output.start', ['replay-buffer', 0]],
    ['output.stop', ['replay-buffer', 0, true]], ['output.saveReplay', []], ['output.splitFile', []],
  ]);
});

test('profile context resets synchronously reload backend settings', () => {
  const { facade, request } = setup();
  expect(facade.OBS_service_resetVideoContext()).toBeUndefined();
  expect(facade.OBS_service_resetAudioContext()).toBeUndefined();
  expect(request.mock.calls.map(([r]) => [r.operation, r.args])).toEqual([
    ['backend.resetVideoContext', []], ['backend.resetAudioContext', []],
  ]);
});

test('video assignment resolves authenticated session ownership before forwarding', () => {
  const { facade, session, request, respond } = setup();
  respond.mockReturnValueOnce({ kind: 'video', id: 'canvas' });
  const video = createVideoFacade(session).VideoFactory.create();
  facade.OBS_service_setVideoInfo(video, 'vertical');
  expect(request.mock.calls[1][0].args).toEqual(['canvas', 1]);
  expectCode(() => facade.OBS_service_setVideoInfo({ ...video } as VideoContext, 'horizontal'), 'invalid_handle');
  expectCode(() => setup().facade.OBS_service_setVideoInfo(video, 'horizontal'), 'invalid_handle');
  expect(request).toHaveBeenCalledTimes(2);
});

test('file getters preserve paths and reject malformed values by closing session', () => {
  const { facade, respond, close, request } = setup();
  respond.mockReturnValueOnce('C:\\recordings\\replay.mkv').mockReturnValueOnce('');
  expect(facade.OBS_service_getLastReplay()).toBe('C:\\recordings\\replay.mkv');
  expect(facade.OBS_service_getLastRecording()).toBe('');
  expect(request.mock.calls.map(([r]) => r.args)).toEqual([['replay-buffer'], ['recording']]);
  respond.mockReturnValueOnce(42);
  expectCode(() => facade.OBS_service_getLastReplay(), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('signals during subscribe are delivered after reply and can synchronously query files', async () => {
  const { facade, respond, event, callbackError } = setup();
  const callback = jest.fn(() => expect(facade.OBS_service_getLastReplay()).toBe('replay.mkv'));
  respond.mockImplementationOnce(() => {
    event(info as unknown as BridgeValue);
    expect(callback).not.toHaveBeenCalled();
    return true;
  }).mockReturnValue('replay.mkv');
  expect(facade.OBS_service_connectOutputSignals(callback)).toBe(true);
  expect(callback).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(callback).toHaveBeenCalledWith(info);
  expect(callbackError).not.toHaveBeenCalled();
});

test('replacing and removing callbacks suppresses already queued stale events', async () => {
  const { facade, respond, event } = setup();
  respond.mockReturnValue(true);
  const first = jest.fn();
  const second = jest.fn();
  facade.OBS_service_connectOutputSignals(first);
  event(info as unknown as BridgeValue);
  facade.OBS_service_connectOutputSignals(second);
  await Promise.resolve();
  expect(first).not.toHaveBeenCalled();
  event(info as unknown as BridgeValue);
  await Promise.resolve();
  expect(second).toHaveBeenCalledTimes(1);
  event(info as unknown as BridgeValue);
  facade.OBS_service_removeCallback();
  await Promise.resolve();
  expect(second).toHaveBeenCalledTimes(1);
});

test('backend subscription failure preserves the existing callback and session', async () => {
  const { facade, respond, request, event, close } = setup();
  respond.mockReturnValue(true);
  const first = jest.fn();
  const second = jest.fn();
  facade.OBS_service_connectOutputSignals(first);
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'output_events_failed', message: 'Event failure' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => facade.OBS_service_connectOutputSignals(second), 'output_events_failed');
  event(info as unknown as BridgeValue);
  await Promise.resolve();
  expect(first).toHaveBeenCalledWith(info);
  expect(second).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test.each([
  null, [], { ...info, type: 'substream' }, { ...info, code: 1.5 },
  { ...info, error: null }, { ...info, service: 'horizontal' }, { ...info, signal: false },
])('malformed signals fail closed: %j', async value => {
  const { facade, respond, event, close, callbackError } = setup();
  respond.mockReturnValue(true);
  const callback = jest.fn();
  facade.OBS_service_connectOutputSignals(callback);
  event(value as BridgeValue);
  await Promise.resolve();
  expect(callback).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(callbackError.mock.calls[0][0]).toMatchObject({ code: 'invalid_reply' });
});

test('callback exceptions are reported without terminating the session', async () => {
  const { facade, respond, event, close, callbackError } = setup();
  respond.mockReturnValue(true);
  const error = new Error('listener failed');
  facade.OBS_service_connectOutputSignals(() => { throw error; });
  event(info as unknown as BridgeValue);
  await Promise.resolve();
  expect(callbackError).toHaveBeenCalledWith(error);
  expect(close).not.toHaveBeenCalled();
});

test('start failures remain synchronous and do not masquerade as successful starts', () => {
  const { facade, request, close } = setup();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'output_start_failed', message: 'Output failed to start' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => facade.OBS_service_startRecording(), 'output_start_failed');
  expect(close).not.toHaveBeenCalled();
});
