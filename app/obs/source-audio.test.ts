import { BridgeSession, BridgeValue } from './bridge-session';
import { openSourceAudioCapture } from './source-audio';
import { InputSource, openInputAudioCapture } from './source-facade';

function setup(...values: BridgeValue[]) {
  const session = new BridgeSession('obs', {
    request: ({ version, session, sequence }) => ({ version, session, sequence, ok: true, value: values.shift() }),
    subscribe: () => () => {},
    close: () => {},
  }, () => {});
  return { session, request: jest.spyOn(session, 'request') };
}

test('opens by native handle, decodes PCM, and stops only its own capture ID', () => {
  const { session, request } = setup(71, '', 'AAABAA==', null);
  const input = new InputSource(session, session.createHandle('input', '42'));
  const capture = openInputAudioCapture(input);
  expect(capture.read()).toBeUndefined();
  expect(capture.read()).toEqual(Buffer.from([0, 0, 1, 0]));
  capture.stop();
  capture.stop();
  expect(capture.read()).toBeUndefined();
  expect(request.mock.calls).toEqual([
    ['sourceAudio.start', [{ id: 42 }]],
    ['sourceAudio.read', [{ captureId: 71 }]],
    ['sourceAudio.read', [{ captureId: 71 }]],
    ['sourceAudio.stop', [{ captureId: 71 }]],
  ]);
});

test.each(['42', 0, -1, 1.5, null])('rejects invalid capture ID %s', (id) => {
  const { session } = setup(id);
  expect(() => openSourceAudioCapture(session, '42')).toThrow('Invalid OBS audio capture ID');
});

test.each([null, 'YQ==', 'AAAA!', 'AAE', 'AAB=', 'A'.repeat(50_000)])('rejects malformed, unaligned or oversized PCM', (data) => {
  const { session } = setup(1, data, null);
  const capture = openSourceAudioCapture(session, '42');
  expect(() => capture.read()).toThrow('Invalid OBS audio capture data');
  expect(() => capture.stop()).not.toThrow();
});

test('does not send stop after the owner disconnects', () => {
  const { session, request } = setup(1);
  const capture = openSourceAudioCapture(session, '42');
  session.close();
  capture.stop();
  expect(request).toHaveBeenCalledTimes(1);
});
