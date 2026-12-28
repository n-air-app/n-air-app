import { BridgeError, BridgeSession } from './bridge-session';
import { createLoudnessFacade } from './loudness-facade';

test('reads capability once and routes meter operations through the existing session', () => {
  const request = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce({ meterId: 1 });
  const facade = createLoudnessFacade({ request } as unknown as BridgeSession);
  expect(facade.OBS_loudness_supported()).toBe(true);
  expect(facade.OBS_loudness_supported()).toBe(true);
  expect(facade.OBS_loudness_call('create', 0)).toEqual({ meterId: 1 });
  facade.OBS_loudness_call('get', 1);
  facade.OBS_loudness_call('destroy', 1);
  expect(request.mock.calls).toEqual([
    ['loudness.supported'], ['loudness.create', [0]], ['loudness.get', [1]], ['loudness.destroy', [1]],
  ]);
});

test('does not enable measurement on older backends', () => {
  const request = jest.fn(() => { throw new BridgeError('unsupported_operation', 'Not implemented'); });
  const facade = createLoudnessFacade({ request } as unknown as BridgeSession);
  expect(facade.OBS_loudness_supported()).toBe(false);
  expect(facade.OBS_loudness_supported()).toBe(false);
  expect(request.mock.calls).toHaveLength(1);
});
