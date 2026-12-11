import { BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createCompatibilityFacade } from './compatibility-facade';

function setup() {
  let listener: (event: unknown) => void = () => {};
  const respond = jest.fn((message: BridgeRequest): BridgeValue => {
    if (message.operation === 'video.create') return { kind: 'video', id: 'video-1' };
    if (message.operation === 'volmeter.create') return { kind: 'volmeter', id: 'meter-1' };
    if (message.operation === 'output.subscribe') return true;
    return null;
  });
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('combined', {
    request,
    subscribe: next => { listener = next; return () => {}; },
    close,
  }, jest.fn());
  return { facade: createCompatibilityFacade(session), session, request, respond, close,
    emit: (event: string, value: BridgeValue) => listener({ version: 1, session: session.id, event, value }) };
}

test('constructing the aggregate is lazy and retains factory aliases', () => {
  const { facade: f, request } = setup();
  expect(request).not.toHaveBeenCalled();
  expect(f.Video).toBe(f.VideoFactory);
  expect(f.Fader).toBe(f.FaderFactory);
  expect(f.Volmeter).toBe(f.VolmeterFactory);
  for (const name of ['InputFactory', 'FilterFactory', 'SceneFactory', 'TransitionFactory', 'Global']) {
    expect(f).toHaveProperty(name);
  }
  expect(f.ERenderingMode.OBS_MAIN_RENDERING).toBe(0);
  expect(f.NodeObs).not.toHaveProperty('session');
});

test('NodeObs retains settings, display and output methods with bound receivers', () => {
  const { facade: f, request } = setup();
  const { OBS_settings_getListCategories, OBS_content_resizeDisplay, OBS_service_startRecording } = f.NodeObs;
  expect(OBS_settings_getListCategories()).toContain('StreamSecond');
  OBS_content_resizeDisplay('main', 640, 360);
  OBS_service_startRecording();
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['display.resize', ['main', 640, 360]], ['output.start', ['recording', 0]],
  ]);
});

test('aggregate shutdown completes backend cleanup before closing the shared session', () => {
  const { facade: f, request, close } = setup();
  expect(f.EVideoCodes.Success).toBe(0);
  f.NodeObs.OBS_API_destroyOBS_API();
  f.NodeObs.OBS_API_destroyOBS_API();
  expect(request.mock.calls.map(([message]) => message.operation)).toEqual(['backend.destroy']);
  expect(close).toHaveBeenCalledTimes(1);
  expect(request.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
});

test('video identities are shared across the display and output facade', () => {
  const { facade: f, request } = setup();
  const video = f.Video.create();
  f.NodeObs.OBS_content_createDisplay('123', 'main', f.ERenderingMode.OBS_MAIN_RENDERING, false, video);
  f.NodeObs.OBS_service_setVideoInfo(video, 'vertical');
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['video.create', []],
    ['display.create', ['123', 'main', 0, false, 'video-1']],
    ['output.setVideo', ['video-1', 1]],
  ]);
});

test('combined audio and output callbacks use the same session without replacing each other', async () => {
  const { facade: f, emit } = setup();
  f.Volmeter.create(0);
  const audio = jest.fn();
  const output = jest.fn();
  const { RegisterVolmeterCallback } = f.NodeObs;
  expect(RegisterVolmeterCallback(audio)).toBe(true);
  expect(f.NodeObs.OBS_service_connectOutputSignals(output)).toBe(true);
  emit('volmeter', [{ id: 'meter-1', sourceName: 'mic', magnitude: [-20], peak: [-10], inputPeak: [-8] }]);
  emit('output.signal', { type: 'recording', signal: 'start', code: 0, error: '', service: 'default' });
  await Promise.resolve();
  expect(audio).toHaveBeenCalledTimes(1);
  expect(output).toHaveBeenCalledTimes(1);
  f.NodeObs.RemoveVolmeterCallback();
  emit('volmeter', []);
  emit('output.signal', { type: 'recording', signal: 'stop', code: 0, error: '', service: 'default' });
  await Promise.resolve();
  expect(audio).toHaveBeenCalledTimes(1);
  expect(output).toHaveBeenCalledTimes(2);
});

test('closing the shared session invalidates every aggregated API', () => {
  const { facade: f, session, close, request } = setup();
  const video = f.Video.create();
  session.close();
  expect(() => f.InputFactory.types()).toThrow('Backend session is closed');
  expect(() => f.NodeObs.OBS_content_resizeDisplay('main', 640, 360)).toThrow('Backend session is closed');
  expect(() => f.NodeObs.OBS_service_setVideoInfo(video, 'default')).toThrow('Backend session is closed');
  expect(close).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
});
