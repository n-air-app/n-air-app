import { BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createPerformanceFacade } from './performance-facade';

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
