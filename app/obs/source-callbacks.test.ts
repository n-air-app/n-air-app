import { BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { SourceCallbacksFacade } from './source-facade';

function setup() {
  let receive: (event: unknown) => void = () => {};
  const respond = jest.fn((message: BridgeRequest): BridgeValue => message.operation === 'source.subscribe' ? true : null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const errors = jest.fn();
  const session = new BridgeSession('callbacks', {
    request,
    subscribe: listener => { receive = listener; return () => {}; },
    close,
  }, errors);
  const callbacks = new SourceCallbacksFacade(session);
  const emit = (sources: BridgeValue, generation = '1') => receive({
    version: 1, session: 'callbacks', event: 'source', value: { generation, sources },
  });
  return { session, callbacks, request, respond, close, errors, emit };
}

const infos = [{ name: '映像 🎨', width: 320, height: 180, flags: 1 }];

test('source callbacks return OSN results and deliver whole batches asynchronously', async () => {
  const { callbacks, request, emit } = setup();
  const callback = jest.fn();
  expect(callbacks.RegisterSourceCallback(callback)).toBe(true);
  emit([...infos, { name: 'second', width: 640, height: 480, flags: 7 }]);
  expect(callback).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(callback).toHaveBeenCalledWith([...infos, { name: 'second', width: 640, height: 480, flags: 7 }]);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'source.subscribe', args: ['1'] });
  expect(callbacks.RemoveSourceCallback()).toBeUndefined();
  expect(request.mock.calls[1][0]).toMatchObject({ operation: 'source.unsubscribe', args: [] });
});

test('source removal suppresses queued deliveries and re-registration ignores stale generations', async () => {
  const { callbacks, emit } = setup();
  const first = jest.fn();
  const second = jest.fn();
  callbacks.RegisterSourceCallback(first);
  emit(infos);
  callbacks.RemoveSourceCallback();
  callbacks.RegisterSourceCallback(second);
  emit(infos, '1');
  emit(infos, '2');
  await Promise.resolve();
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  callbacks.RegisterSourceCallback(first);
  emit(infos, '2');
  emit(infos, '3');
  await Promise.resolve();
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledTimes(1);
});

test('source callbacks reject invalid functions without requesting or replacing registration', () => {
  const { callbacks, request } = setup();
  expect(() => callbacks.RegisterSourceCallback(null!)).toThrow(TypeError);
  expect(request).not.toHaveBeenCalled();
});

test.each([
  [{ name: 'invalid', width: -1, height: 1, flags: 1 }],
  [{ name: 'invalid', width: 0.5, height: 1, flags: 1 }],
  [{ name: 'invalid', width: 1, height: 1, flags: 4294967296 }],
  [{ name: 'invalid', width: 1, height: 1 }],
])('malformed source callback batch closes the session: %j', async info => {
  const { callbacks, emit, close, errors } = setup();
  const callback = jest.fn();
  callbacks.RegisterSourceCallback(callback);
  emit([info]);
  await Promise.resolve();
  expect(close).toHaveBeenCalledTimes(1);
  expect(callback).not.toHaveBeenCalled();
  expect(errors.mock.calls[0][0]).toMatchObject({ code: 'invalid_reply' });
});

test('callback errors are reported without stopping other batches; disconnect cancels delivery', async () => {
  const { callbacks, emit, session, errors, request } = setup();
  const callback = jest.fn<void, [unknown]>(() => { throw new Error('consumer'); });
  callbacks.RegisterSourceCallback(callback);
  emit(infos);
  emit([]);
  await Promise.resolve();
  expect(errors).toHaveBeenCalledTimes(1);
  expect(callback).toHaveBeenCalledTimes(1);
  emit(infos);
  session.close();
  await Promise.resolve();
  expect(callback).toHaveBeenCalledTimes(1);
  expect(callbacks.RemoveSourceCallback()).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(1);
});

test('failed native registration removes the listener and rejects malformed acknowledgements', async () => {
  const { callbacks, emit, respond, close } = setup();
  respond.mockReturnValueOnce(false);
  expect(() => callbacks.RegisterSourceCallback(jest.fn())).toThrow(expect.objectContaining({ code: 'invalid_reply' }));
  emit(infos);
  await Promise.resolve();
  expect(close).toHaveBeenCalledTimes(1);
});
