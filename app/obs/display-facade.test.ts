import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createDisplayFacade, DisplayRenderingMode } from './display-facade';
import { createVideoFacade, VideoContext } from './video-facade';

function setup() {
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  let disconnect = () => {};
  const session = new BridgeSession('display-session', {
    request, close,
    subscribe: (_listener, onDisconnect) => { disconnect = onDisconnect; return () => {}; },
  }, jest.fn());
  const { NodeObs, ERenderingMode } = createDisplayFacade(session);
  const calls = () => request.mock.calls.map(([message]) => [message.operation, message.args]);
  const video = () => {
    respond.mockReturnValueOnce({ kind: 'video', id: '9007199254740997' });
    return createVideoFacade(session).Video.create();
  };
  return { session, NodeObs, ERenderingMode, respond, request, close, calls, video, disconnect: () => disconnect() };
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

test('creates synchronous main/source previews with full-width HWND and optional canvas IDs', () => {
  const { NodeObs, calls, video, ERenderingMode } = setup();
  const canvas = video();
  const window = Buffer.alloc(8);
  window.writeBigUInt64LE(0xfedcba9876543210n);
  expect(NodeObs.OBS_content_createDisplay(window, 'main', 2, true, canvas)).toBeUndefined();
  expect(NodeObs.OBS_content_createSourcePreviewDisplay(window, 'Scene', 'preview', false, canvas)).toBeUndefined();
  NodeObs.OBS_content_createDisplay('00018446744073709551615', 'legacy', 123);
  const window32 = Buffer.alloc(4);
  window32.writeUInt32LE(0xffffffff);
  NodeObs.OBS_content_createSourcePreviewDisplay(window32, 'Input', 'no-canvas');
  expect(calls().slice(1)).toEqual([
    ['display.create', ['18364758544493064720', 'main', 2, true, '9007199254740997']],
    ['display.createSourcePreview', ['18364758544493064720', 'Scene', 'preview', false, '9007199254740997']],
    ['display.create', ['18446744073709551615', 'legacy', 123, false, null]],
    ['display.createSourcePreview', ['4294967295', 'Input', 'no-canvas', false, null]],
  ]);
  expect(ERenderingMode).toBe(DisplayRenderingMode);
  expect([ERenderingMode.OBS_MAIN_RENDERING, ERenderingMode.OBS_STREAMING_RENDERING,
    ERenderingMode.OBS_RECORDING_RENDERING]).toEqual([0, 1, 2]);
});

test.each([Buffer.alloc(8), Buffer.alloc(4), Buffer.alloc(7), '', '0', '-1', '0x1234', '1.2',
  '18446744073709551616', 9007199254740992, null])('rejects invalid/unsafe window identity %s before transport', value => {
  const { NodeObs, calls } = setup();
  expectCode(() => NodeObs.OBS_content_createDisplay(value as Buffer | string, 'main', 0), 'invalid_argument');
  expect(calls()).toEqual([]);
});

test('rejects foreign, forged and released VideoContext references without requests', () => {
  const { session, NodeObs, calls } = setup();
  const other = setup().video();
  expectCode(() => NodeObs.OBS_content_createDisplay('1', 'main', 0, false, other), 'invalid_handle');
  expectCode(() => NodeObs.OBS_content_createDisplay('1', 'main', 0, false, {} as VideoContext), 'invalid_handle');
  const handle = session.createHandle('video', 'video');
  const released = new VideoContext(session, handle);
  session.releaseHandle(handle);
  expectCode(() => NodeObs.OBS_content_createDisplay('1', 'main', 0, false, released), 'invalid_handle');
  expect(calls()).toEqual([]);
});

test('mutators preserve OSN Uint32Value, Int32Value, boolean and default alpha contracts', () => {
  const { NodeObs, calls } = setup();
  NodeObs.OBS_content_createDisplay('1', 'main', 4294967297.9);
  NodeObs.OBS_content_moveDisplay('main', -1, 3.9);
  NodeObs.OBS_content_resizeDisplay('main', 4294967297, Infinity);
  NodeObs.OBS_content_setPaddingSize('main', -2);
  NodeObs.OBS_content_setPaddingColor('main', 257, -1, NaN);
  NodeObs.OBS_content_setPaddingColor('main', 1, 2, 3, 0.5);
  NodeObs.OBS_content_setCropOutlineColor('main', 4, 5, 6);
  NodeObs.OBS_content_setShouldDrawUI('main', true);
  NodeObs.OBS_content_setDrawGuideLines('main', false);
  NodeObs.OBS_content_setDrawRotationHandle('main', false);
  NodeObs.OBS_content_setDayTheme(false);
  NodeObs.OBS_content_setDrawRotationHandle('main', true);
  NodeObs.OBS_content_setDayTheme(true);
  NodeObs.OBS_content_destroyDisplay('main');
  expect(calls()).toEqual([
    ['display.create', ['1', 'main', 1, false, null]],
    ['display.move', ['main', 4294967295, 3]],
    ['display.resize', ['main', 1, 0]],
    ['display.setPaddingSize', ['main', 4294967294]],
    ['display.setPaddingColor', ['main', 257, 4294967295, 0, 255]],
    ['display.setPaddingColor', ['main', 1, 2, 3, 0]],
    ['display.setCropOutlineColor', ['main', 4, 5, 6, 255]],
    ['display.setShouldDrawUI', ['main', true]], ['display.setDrawGuideLines', ['main', false]],
    ['display.setDrawRotationHandle', ['main', false]], ['display.setDayTheme', [false]],
    ['display.setDrawRotationHandle', ['main', true]], ['display.setDayTheme', [true]],
    ['display.destroy', ['main']],
  ]);
});

test('preview getters use fresh signed-int32-shaped synchronous replies, not local geometry caches', () => {
  const { NodeObs, respond, calls } = setup();
  respond.mockReturnValueOnce({ x: 10, y: 23 }).mockReturnValueOnce({ width: 640, height: 360 })
    .mockReturnValueOnce({ x: -1, y: 0 });
  expect(NodeObs.OBS_content_getDisplayPreviewOffset('main')).toEqual({ x: 10, y: 23 });
  expect(NodeObs.OBS_content_getDisplayPreviewSize('main')).toEqual({ width: 640, height: 360 });
  expect(NodeObs.OBS_content_getDisplayPreviewOffset('main')).toEqual({ x: -1, y: 0 });
  expect(calls()).toEqual([
    ['display.getPreviewOffset', ['main']], ['display.getPreviewSize', ['main']],
    ['display.getPreviewOffset', ['main']],
  ]);
});

test.each([null, [], { x: 1 }, { x: 0.1, y: 0 }, { x: '1', y: 0 }, { x: 2147483648, y: 0 }])(
  'invalid offset reply %s closes the session', value => {
    const { NodeObs, respond, close } = setup();
    respond.mockReturnValueOnce(value as BridgeValue);
    expectCode(() => NodeObs.OBS_content_getDisplayPreviewOffset('main'), 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test('invalid size and command replies fail closed', () => {
  const first = setup();
  first.respond.mockReturnValueOnce({ width: 1, height: -2147483649 });
  expectCode(() => first.NodeObs.OBS_content_getDisplayPreviewSize('main'), 'invalid_reply');
  const second = setup();
  second.respond.mockReturnValueOnce(true);
  expectCode(() => second.NodeObs.OBS_content_destroyDisplay('main'), 'invalid_reply');
});

test.each(['invalid_reference', 'duplicate_key', 'not_implemented', 'display_create_failed'])(
  'native %s errors propagate without pretending success or closing the session', code => {
    const { NodeObs, request, close } = setup();
    request.mockImplementationOnce(message => ({
      ...message, ok: false, error: { code, message: 'Native display failure' },
    } as unknown as ReturnType<typeof request>));
    expectCode(() => NodeObs.OBS_content_destroyDisplay('main'), code);
    expect(close).not.toHaveBeenCalled();
  },
);

test('backend disconnect prevents all further display requests', () => {
  const { NodeObs, disconnect, calls } = setup();
  disconnect();
  expectCode(() => NodeObs.OBS_content_resizeDisplay('main', 1, 1), 'session_closed');
  expect(calls()).toEqual([]);
});

test('IOSurface IDs preserve the OSN uint32 return contract', () => {
  const { NodeObs, respond } = setup();
  respond.mockReturnValueOnce(0xffffffff);
  expect(NodeObs.OBS_content_createIOSurface('main')).toBe(0xffffffff);
  respond.mockReturnValueOnce(-1);
  expectCode(() => NodeObs.OBS_content_createIOSurface('main'), 'invalid_reply');
});

test('unsupported platform IOSurface remains an explicit backend operation', () => {
  const { NodeObs, request } = setup();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'not_implemented', message: 'IOSurface is macOS-only' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => NodeObs.OBS_content_createIOSurface('main'), 'not_implemented');
});
