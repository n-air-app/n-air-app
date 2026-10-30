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

test('module directory is forwarded to the backend without changing the verified runtime', () => {
  const { NodeObs, request } = setup();
  NodeObs.SetWorkingDirectory('runtime');
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'backend.setWorkingDirectory', args: ['runtime'] });
  NodeObs.OBS_API_initAPI('en-US', 'config', '1');
  expect(request.mock.calls[1][0].args).toEqual(['en-US', 'config', 'runtime']);
});

test.each(['', 'runtime\0', null, 1])('invalid module directory %s never contacts the backend', directory => {
  const { NodeObs, request } = setup();
  expect(() => NodeObs.SetWorkingDirectory(directory as string)).toThrow('nonempty string without NUL');
  expect(request).not.toHaveBeenCalled();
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

test('shutdown sequence stops queued callbacks without destroying the backend', async () => {
  const { NodeObs, session, request, close } = setup();
  const listener = jest.fn();
  session.subscribe('signal', listener);
  NodeObs.InitShutdownSequence();
  NodeObs.InitShutdownSequence();
  expect(() => session.subscribe('signal', listener)).toThrow('Backend callbacks have been stopped');
  expect(request).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(NodeObs.OBS_API_initAPI('en-US', 'config', '1')).toBe(0);
  NodeObs.OBS_API_destroyOBS_API();
  await Promise.resolve();
  expect(listener).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([message]) => message.operation)).toEqual(['backend.init', 'backend.destroy']);
  expect(close).toHaveBeenCalledTimes(1);
});

test('destroy also closes the transport when backend cleanup fails', () => {
  const { NodeObs, request, close } = setup();
  request.mockImplementation(() => { throw new Error('backend exited'); });
  expect(() => NodeObs.OBS_API_destroyOBS_API()).toThrow('backend exited');
  NodeObs.OBS_API_destroyOBS_API();
  expect(close).toHaveBeenCalledTimes(1);
});
