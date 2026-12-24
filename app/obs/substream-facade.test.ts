import { BridgeRequest, BridgeSession } from './bridge-session';
import { createSubstreamFacade } from './substream-facade';

function setup() {
  const value = { result: 'OK' };
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value }));
  const session = new BridgeSession('substream', { request, subscribe: () => () => {}, close: jest.fn() }, jest.fn());
  return { session, request, value, facade: createSubstreamFacade(session) };
}

test('substream forwards independent commands without using the main or vertical output API', () => {
  const { request, facade, value } = setup();
  const param = { videoId: 'obs_x264', service: { server: 'rtmp://127.0.0.1/live', key: 'synthetic' } };
  expect(facade.OBS_substream_call('start', param)).toEqual(value);
  facade.OBS_substream_call('status');
  facade.OBS_substream_call('enumEncoderTypes');
  facade.OBS_substream_call('stop');
  expect(request.mock.calls.map(([r]) => [r.operation, r.args])).toEqual([
    ['substream.start', [param]], ['substream.status', []], ['substream.enumEncoderTypes', []], ['substream.stop', []],
  ]);
});

test('unknown commands and disconnected sessions fail explicitly', () => {
  const { session, facade, request } = setup();
  expect(() => facade.OBS_substream_call('unknown' as any)).toThrow('Unknown substream command');
  expect(request).not.toHaveBeenCalled();
  session.close();
  expect(() => facade.OBS_substream_call('status')).toThrow();
});
