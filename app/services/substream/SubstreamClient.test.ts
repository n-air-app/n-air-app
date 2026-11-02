import { NamedPipeClient } from './NamedPipeClient';
import { SubstreamClient } from './SubstreamClient';

jest.mock('../../../obs-api', () => ({ NodeObs: {} }));
jest.mock('./NamedPipeClient');

beforeEach(() => jest.clearAllMocks());

test.each([undefined, 'osn'])('legacy selection %s uses the existing named pipe', async backend => {
  const native = jest.fn();
  const client = new SubstreamClient(backend, native);
  const pipe = (NamedPipeClient as jest.MockedClass<typeof NamedPipeClient>).mock.instances[0];
  (pipe.call as jest.Mock).mockResolvedValue({ status: 'stopped' });
  expect(NamedPipeClient).toHaveBeenCalledWith('\\\\.\\pipe\\NAirSubstream');
  await expect(client.call('status')).resolves.toEqual({ status: 'stopped' });
  expect(pipe.call).toHaveBeenCalledWith('status', {});
  expect(native).not.toHaveBeenCalled();
  client.close();
  expect(pipe.close).toHaveBeenCalled();
});

test('bridge selection dispatches the same command and parameters without opening the legacy pipe', async () => {
  const native = jest.fn(() => ({ result: 'OK' }));
  const client = new SubstreamClient('bridge', native);
  const pipe = (NamedPipeClient as jest.MockedClass<typeof NamedPipeClient>).mock.instances[0];
  const argument = { service: { server: 'rtmp://127.0.0.1/live', key: 'synthetic' } };
  await expect(client.call('start', argument)).resolves.toEqual({ result: 'OK' });
  expect(native).toHaveBeenCalledWith('start', argument);
  expect(pipe.call).not.toHaveBeenCalled();
});

test('native transport failure never falls back to OSN or the old plugin', async () => {
  const client = new SubstreamClient('bridge', () => { throw new Error('Disconnected'); });
  const pipe = (NamedPipeClient as jest.MockedClass<typeof NamedPipeClient>).mock.instances[0];
  await expect(client.call('status')).rejects.toThrow('Disconnected');
  expect(pipe.call).not.toHaveBeenCalled();
});

test('missing native extension is an explicit error', async () => {
  await expect(new SubstreamClient('bridge').call('status')).rejects.toThrow('Native substream API is unavailable');
});
