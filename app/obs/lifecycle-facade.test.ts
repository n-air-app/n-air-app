import { BridgeRequest, BridgeSession } from './bridge-session';
import { createLifecycleFacade, EVideoCodes } from './lifecycle-facade';

function setup(runtime: string | undefined = 'runtime') {
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: 0 }));
  const close = jest.fn();
  const session = new BridgeSession('lifecycle', { request, close, subscribe: () => () => {} }, jest.fn());
  return { ...createLifecycleFacade(session, runtime), request, close, session };
}

test('initialization forwards the verified runtime rather than the version or crash URL', () => {
  const { NodeObs, request } = setup();
  const { OBS_API_initAPI } = NodeObs;
  expect(OBS_API_initAPI('ja-JP', '設定', '1.0', 'https://example.invalid')).toBe(EVideoCodes.Success);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'backend.init', args: ['ja-JP', '設定', 'runtime'] });
});

test('missing runtime and invalid arguments never contact the backend', () => {
  const { NodeObs, request } = setup('');
  expect(() => NodeObs.OBS_API_initAPI('en-US', 'config', '1')).toThrow('runtime directory');
  expect(() => NodeObs.OBS_API_initAPI('en-US', 'config\0', '1')).toThrow('without NUL');
  expect(request).not.toHaveBeenCalled();
});

test.each([0, -1, -2, -3, -4, -5])('preserves initialization result %s', result => {
  const { NodeObs, request } = setup();
  request.mockImplementation(message => ({ ...message, ok: true, value: result }));
  expect(NodeObs.OBS_API_initAPI('en-US', 'config', '1')).toBe(result);
});

test.each([1, -6, 0.5])('invalid initialization result %s closes the session', result => {
  const { NodeObs, request, close } = setup();
  request.mockImplementation(message => ({ ...message, ok: true, value: result }));
  expect(() => NodeObs.OBS_API_initAPI('en-US', 'config', '1')).toThrow('Invalid OBS initialization result');
  expect(close).toHaveBeenCalledTimes(1);
});

test('destroy is idempotent and invalidates handles after orderly shutdown', () => {
  const { NodeObs, request, close, session } = setup();
  const handle = session.createHandle('source', '1');
  NodeObs.OBS_API_destroyOBS_API();
  NodeObs.OBS_API_destroyOBS_API();
  expect(request.mock.calls[0][0].operation).toBe('backend.destroy');
  expect(request).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(() => session.resolveHandle(handle, 'source')).toThrow('Backend session is closed');
});

test('destroy also closes the transport when backend cleanup fails', () => {
  const { NodeObs, request, close } = setup();
  request.mockImplementation(() => { throw new Error('backend exited'); });
  expect(() => NodeObs.OBS_API_destroyOBS_API()).toThrow('backend exited');
  NodeObs.OBS_API_destroyOBS_API();
  expect(close).toHaveBeenCalledTimes(1);
});
