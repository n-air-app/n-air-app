import { BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createCompatibilityFacade } from './compatibility-facade';
import { createPerformanceFacade } from './performance-facade';
import { VideoContext } from './video-facade';

const sample = {
  CPU: 12.3, numberDroppedFrames: 7, percentageDroppedFrames: 3.5,
  streamingBandwidth: 2500.5, streamingDataOutput: 100.25,
  recordingBandwidth: 6000.25, recordingDataOutput: 42.5,
  frameRate: 29.97, averageTimeToRenderFrame: 0.875, memoryUsage: 321.25,
  diskSpaceAvailable: '1.25 TB', streamingBandwidthSecond: 750.5, streamingDataOutputSecond: 22.75,
};
function setup(value: BridgeValue = sample) {
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value }));
  const close = jest.fn();
  const session = new BridgeSession('performance-test', { request, close, subscribe: () => () => {} }, jest.fn());
  return { session, close, request, ...createPerformanceFacade(session) };
}

test('returns the fixed OSN shape and units without recomputing or mixing secondary counters', () => {
  const { OBS_API_getPerformanceStatistics, request } = setup({ ...sample, unrelated: 1 });
  const result = OBS_API_getPerformanceStatistics();
  expect(result).toEqual(sample);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ operation: 'performance.statistics', args: [] }));
  result.CPU = 99;
  expect(OBS_API_getPerformanceStatistics().CPU).toBe(sample.CPU);
  expect(request).toHaveBeenCalledTimes(2);
});

test('each sample makes exactly one existing native statistics request without caching frame counters', () => {
  const { request, OBS_API_getPerformanceStatistics } = setup();
  const first = OBS_API_getPerformanceStatistics();
  request.mockImplementation(message => ({ ...message, ok: true, value: { ...sample, streamingBandwidth: 987 } }));
  expect(OBS_API_getPerformanceStatistics().streamingBandwidth).toBe(987);
  expect(first.streamingBandwidth).toBe(sample.streamingBandwidth);
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['performance.statistics', []], ['performance.statistics', []],
  ]);
});

test.each([null, true, [], {}, { ...sample, CPU: '1' }, { ...sample, diskSpaceAvailable: 100 },
  { ...sample, streamingBandwidthSecond: null }, { ...sample, frameRate: Infinity }])(
  'malformed statistics close the session: %j', value => {
    const { OBS_API_getPerformanceStatistics, close } = setup(value);
    expect(OBS_API_getPerformanceStatistics).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test('closed sessions never poll or fabricate fallback statistics', () => {
  const { session, request, OBS_API_getPerformanceStatistics } = setup();
  session.close();
  expect(OBS_API_getPerformanceStatistics).toThrow(expect.objectContaining({ code: 'session_closed' }));
  expect(request).not.toHaveBeenCalled();
});

test('backend errors are propagated without zero-filled results', () => {
  const session = new BridgeSession('failure', {
    request: request => ({ ...request, ok: false, error: { code: 'not_initialized', message: 'OBS is not initialized' } }),
    close: jest.fn(), subscribe: () => () => {},
  }, jest.fn());
  expect(createPerformanceFacade(session).OBS_API_getPerformanceStatistics)
    .toThrow(expect.objectContaining({ code: 'not_initialized' }));
});

const frames = { lagged: 2, rendered: 100, skipped: 3, encoded: 90 };

test('product compatibility merge exposes snapshot alongside the unchanged legacy statistics API', () => {
  const { session, request } = setup({ statistics: sample, ...frames });
  const { NodeObs } = createCompatibilityFacade(session);
  expect(NodeObs.OBS_API_getPerformanceSnapshot()).toEqual({ statistics: sample, ...frames });
  request.mockImplementation(message => ({ ...message, ok: true, value: sample }));
  expect(NodeObs.OBS_API_getPerformanceStatistics()).toEqual(sample);
  expect(request.mock.calls.map(([message]) => message.operation)).toEqual([
    'performance.snapshot', 'performance.statistics',
  ]);
});

test('snapshot returns statistics and exact counters in one fresh request per sample', () => {
  const { session, request, OBS_API_getPerformanceSnapshot } = setup({ statistics: sample, ...frames, unrelated: 1 });
  const context = new VideoContext(session, session.createHandle('video', 'canvas'));
  const first = OBS_API_getPerformanceSnapshot(context);
  expect(first).toEqual({ statistics: sample, ...frames });
  first.statistics.CPU = 99;
  first.lagged = 99;
  request.mockImplementation(message => ({ ...message, ok: true, value: { statistics: sample, ...frames, encoded: 101 } }));
  expect(OBS_API_getPerformanceSnapshot(context)).toEqual({ statistics: sample, ...frames, encoded: 101 });
  expect(request.mock.calls.map(([message]) => [message.operation, message.args])).toEqual([
    ['performance.snapshot', ['canvas']], ['performance.snapshot', ['canvas']],
  ]);
});

test('snapshot without a context sends no handle and accepts zero counters', () => {
  const zero = { lagged: 0, rendered: 0, skipped: 0, encoded: 0 };
  const { request, OBS_API_getPerformanceSnapshot } = setup({ statistics: sample, ...zero });
  expect(OBS_API_getPerformanceSnapshot()).toEqual({ statistics: sample, ...zero });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ operation: 'performance.snapshot', args: [] }));
});

test.each(['lagged', 'rendered', 'skipped', 'encoded'] as const)('%s rejects every invalid counter without coercion', field => {
  for (const invalid of [undefined, null, false, '2', -1, NaN, Infinity, -Infinity]) {
    const value: Record<string, BridgeValue> = { statistics: sample, ...frames };
    if (invalid === undefined) delete value[field];
    else value[field] = invalid;
    const { close, OBS_API_getPerformanceSnapshot } = setup(value);
    expect(OBS_API_getPerformanceSnapshot).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
    expect(close).toHaveBeenCalledTimes(1);
  }
});

test.each([null, [], {}, { ...frames }, { ...frames, statistics: { ...sample, CPU: '1' } }])(
  'snapshot rejects malformed replies: %j', value => {
    const { close, OBS_API_getPerformanceSnapshot } = setup(value);
    expect(OBS_API_getPerformanceSnapshot).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test('snapshot rejects forged, foreign-session and released handles before sending a request', () => {
  const { session, request, OBS_API_getPerformanceSnapshot } = setup();
  const foreign = setup().session;
  const handle = session.createHandle('video', 'released');
  const released = new VideoContext(session, handle);
  session.releaseHandle(handle);
  const contexts = [
    {} as VideoContext,
    new VideoContext(foreign, foreign.createHandle('video', 'foreign')),
    released,
  ];
  for (const context of contexts) {
    expect(() => OBS_API_getPerformanceSnapshot(context)).toThrow(expect.objectContaining({ code: 'invalid_handle' }));
  }
  expect(request).not.toHaveBeenCalled();
});

test('snapshot propagates backend stale canvas errors without falling back', () => {
  const { session, request, OBS_API_getPerformanceSnapshot } = setup();
  const context = new VideoContext(session, session.createHandle('video', 'stale'));
  request.mockImplementation(message => ({ ...message, ok: false,
    error: { code: 'invalid_reference', message: 'Video canvas no longer exists' } } as any));
  expect(() => OBS_API_getPerformanceSnapshot(context)).toThrow(expect.objectContaining({ code: 'invalid_reference' }));
  expect(request).toHaveBeenCalledTimes(1);
});

test('closed snapshot sessions never poll', () => {
  const { session, request, OBS_API_getPerformanceSnapshot } = setup();
  session.close();
  expect(OBS_API_getPerformanceSnapshot).toThrow(expect.objectContaining({ code: 'session_closed' }));
  expect(request).not.toHaveBeenCalled();
});
