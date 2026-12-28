import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import type { IVideo } from './compatibility-contract';
import { createVideoFacade, resolveVideoContext, VideoContext, VideoInfo } from './video-facade';

const info: VideoInfo = {
  fpsNum: 60000, fpsDen: 1001, baseWidth: 1920, baseHeight: 1080,
  outputWidth: 1280, outputHeight: 720, outputFormat: 1, colorspace: 2,
  range: 2, scaleType: 1, fpsType: 2,
};

function setup() {
  let disconnected = () => {};
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('video-session', {
    request,
    subscribe: (_listener, onDisconnect) => {
      disconnected = onDisconnect;
      return () => {};
    },
    close,
  }, jest.fn());
  const facade = createVideoFacade(session);
  function create(id = '9007199254740993') {
    respond.mockReturnValueOnce({ kind: 'video', id });
    return facade.VideoFactory.create();
  }
  return { ...facade, session, respond, request, close, create, disconnect: () => disconnected() };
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

function calls(request: ReturnType<typeof setup>['request']) {
  return request.mock.calls.map(([message]) => [message.operation, message.args]);
}

test('Video and VideoFactory alias the same constructor-like factory; static assignments are inert', () => {
  const { Video, VideoFactory, request } = setup();
  expect(Video).toBe(VideoFactory);
  expect(Video.video).toBeUndefined();
  expect(Video.legacySettings).toBeUndefined();
  Video.video = info;
  Video.legacySettings = info;
  expect(VideoFactory.video).toBe(info);
  expect(VideoFactory.legacySettings).toBe(info);
  expect(request).not.toHaveBeenCalled();
});

test('create returns synchronous distinct contexts with session-scoped opaque identities', () => {
  const { create, session, request } = setup();
  const first = create();
  const second = create('9007199254740994');
  const osn: IVideo = first;
  expect(osn).toBeInstanceOf(VideoContext);
  expect(first).not.toBe(second);
  expect(resolveVideoContext(session, first)).toBe('9007199254740993');
  expect(resolveVideoContext(session, second)).toBe('9007199254740994');
  expect(calls(request)).toEqual([['video.create', []], ['video.create', []]]);
  expectCode(() => resolveVideoContext(setup().session, first), 'invalid_handle');
  expectCode(() => resolveVideoContext(session, { ...first } as VideoContext), 'invalid_handle');
  expectCode(() => resolveVideoContext(session, Object.create(VideoContext.prototype)), 'invalid_handle');
});

test('video getter caches per wrapper while returning fresh complete info objects', () => {
  const { create, respond, request } = setup();
  const context = create();
  respond.mockReturnValue({ ...info });
  const first = context.video;
  first.fpsNum = 30;
  expect(context.video).toEqual(info);
  expect(context.video).not.toBe(first);
  expect(calls(request)).toEqual([
    ['video.create', []], ['video.get', ['9007199254740993', 'video']],
  ]);
  const second = create();
  respond.mockReturnValue({ ...info, fpsNum: 30 });
  expect(second.video.fpsNum).toBe(30);
});

test('video assignment forwards every reset and invalidates cache without replacing FPS or dimensions', () => {
  const { create, respond, request } = setup();
  const context = create();
  respond.mockReturnValue({ ...info });
  expect(context.video).toEqual(info);
  context.video = info;
  context.video = info;
  respond.mockReturnValueOnce({ ...info, outputWidth: 1276 });
  expect(context.video.outputWidth).toBe(1276);
  expect(calls(request).slice(2)).toEqual([
    ['video.set', ['9007199254740993', 'video', info]],
    ['video.set', ['9007199254740993', 'video', info]],
    ['video.get', ['9007199254740993', 'video']],
  ]);
});

test('setter failure invalidates video cache and preserves the backend error without disconnecting', () => {
  const { create, respond, request, close } = setup();
  const context = create();
  respond.mockReturnValue({ ...info });
  expect(context.video).toEqual(info);
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'video_active', message: 'Cannot reset active video' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => { context.video = info; }, 'video_active');
  respond.mockReturnValueOnce({ ...info, fpsNum: 30 });
  expect(context.video.fpsNum).toBe(30);
  expect(close).not.toHaveBeenCalled();
});

test('legacySettings is always read from the shared backend and never invalidates video cache', () => {
  const { create, respond, request } = setup();
  const first = create();
  const second = create('other-canvas');
  respond.mockReturnValue({ ...info });
  expect(first.video).toEqual(info);
  first.legacySettings = { ...info, fpsNum: 30 };
  respond.mockReturnValue({ ...info, fpsNum: 30 });
  expect(first.legacySettings.fpsNum).toBe(30);
  expect(second.legacySettings.fpsNum).toBe(30);
  expect(first.legacySettings.fpsNum).toBe(30);
  expect(first.video).toEqual(info);
  expect(calls(request).slice(3)).toEqual([
    ['video.set', ['9007199254740993', 'legacySettings', { ...info, fpsNum: 30 }]],
    ['video.get', ['9007199254740993', 'legacySettings']],
    ['video.get', ['other-canvas', 'legacySettings']],
    ['video.get', ['9007199254740993', 'legacySettings']],
  ]);
});

test.each(['video', 'legacySettings'] as const)('%s setter serializes eleven uint32 fields only', property => {
  const { create, request } = setup();
  const context = create();
  const input = { ...info, fpsNum: 0, fpsDen: -1, baseWidth: 1920.9, outputWidth: 1283, outputHeight: 721,
    fpsType: Number.NaN, extra: true };
  context[property] = input;
  expect(calls(request)[1]).toEqual(['video.set', ['9007199254740993', property, {
    ...info, fpsNum: 0, fpsDen: 4294967295, baseWidth: 1920, outputWidth: 1283, outputHeight: 721, fpsType: 0,
  }]]);
  expect(input.fpsDen).toBe(-1);
});

test.each(['skippedFrames', 'encodedFrames'] as const)('%s reads current per-context counters each time', property => {
  const { create, respond, request } = setup();
  const context = create();
  respond.mockReturnValueOnce(0).mockReturnValueOnce(42);
  expect(context[property]).toBe(0);
  expect(context[property]).toBe(42);
  expect(calls(request).slice(1)).toEqual([
    ['video.get', ['9007199254740993', property]], ['video.get', ['9007199254740993', property]],
  ]);
});

test('destroy preserves OSN repeated forwarding; backend controls remaining canvas lifetime', () => {
  const { create, session, request } = setup();
  const context = create();
  context.destroy();
  context.destroy();
  expect(resolveVideoContext(session, context)).toBe('9007199254740993');
  expect(calls(request).slice(1)).toEqual([
    ['video.destroy', ['9007199254740993']], ['video.destroy', ['9007199254740993']],
  ]);
});

test('destroy errors leave the wrapper usable for cleanup retries', () => {
  const { create, request, close } = setup();
  const context = create();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'video_active', message: 'Canvas is active' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => context.destroy(), 'video_active');
  context.destroy();
  expect(close).not.toHaveBeenCalled();
  expect(calls(request).slice(1)).toEqual([
    ['video.destroy', ['9007199254740993']], ['video.destroy', ['9007199254740993']],
  ]);
});

test('cached video remains readable after destroy just as OSN retains its cached reply', () => {
  const { create, respond, request } = setup();
  const context = create();
  respond.mockReturnValue({ ...info });
  expect(context.video).toEqual(info);
  context.destroy();
  expect(context.video).toEqual(info);
  expect(request).toHaveBeenCalledTimes(3);
});

test('disconnect rejects even cached reads and prevents any further transport operations', () => {
  const { create, respond, request, disconnect } = setup();
  const context = create();
  respond.mockReturnValue({ ...info });
  expect(context.video).toEqual(info);
  disconnect();
  expectCode(() => context.video, 'session_closed');
  expectCode(() => context.legacySettings, 'session_closed');
  expectCode(() => context.encodedFrames, 'session_closed');
  expectCode(() => { context.video = info; }, 'session_closed');
  expectCode(() => { context.legacySettings = info; }, 'session_closed');
  expectCode(() => context.destroy(), 'session_closed');
  expect(request).toHaveBeenCalledTimes(2);
});

test.each([null, [], 'video', {}, { kind: 'input', id: '1' }, { kind: 'video', id: '' },
  { kind: 'video', id: 1 }] as BridgeValue[])('malformed create result %j closes session', value => {
  const { VideoFactory, respond, close } = setup();
  respond.mockReturnValueOnce(value);
  expectCode(() => VideoFactory.create(), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['video', 'legacySettings'] as const)('malformed %s result closes session', property => {
  const { fpsType: _fpsType, ...missingField } = info;
  for (const value of [null, [], missingField, { ...info, fpsType: '2' }, { ...info, fpsNum: null },
    { ...info, fpsDen: Number.POSITIVE_INFINITY }]) {
    const { create, respond, close } = setup();
    const context = create();
    respond.mockReturnValueOnce(value);
    expectCode(() => context[property], 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  }
});

test.each(['skippedFrames', 'encodedFrames'] as const)('malformed %s counter closes session', property => {
  const { create, respond, close } = setup();
  const context = create();
  respond.mockReturnValueOnce('42');
  expectCode(() => context[property], 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});
