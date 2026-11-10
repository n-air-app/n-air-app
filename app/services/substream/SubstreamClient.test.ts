import { NamedPipeClient } from './NamedPipeClient';
import { SubstreamClient } from './SubstreamClient';

jest.mock('../../../obs-api', () => ({ NodeObs: {} }));
jest.mock('./NamedPipeClient');

beforeEach(() => jest.clearAllMocks());

test.each([undefined, 'bridge'])('selection %s uses native substream without a named pipe', async backend => {
  const native = jest.fn(() => ({ status: 'stopped' }));
  const client = new SubstreamClient(backend, native);
  expect(NamedPipeClient).not.toHaveBeenCalled();
  await expect(client.call('status')).resolves.toEqual({ status: 'stopped' });
  expect(native).toHaveBeenCalledWith('status', {});
  client.close();
});

test.each(['osn', 'unknown'])('rejects backend %s', backend => {
  expect(() => new SubstreamClient(backend)).toThrow('official bridge');
  expect(NamedPipeClient).not.toHaveBeenCalled();
});

test('bridge selection dispatches the same command and parameters without opening the legacy pipe', async () => {
  const native = jest.fn(() => ({ result: 'OK' }));
  const client = new SubstreamClient('bridge', native);
  const argument = { service: { server: 'rtmp://127.0.0.1/live', key: 'synthetic' } };
  await expect(client.call('start', argument)).resolves.toEqual({ result: 'OK' });
  expect(native).toHaveBeenCalledWith('start', argument);
  expect(NamedPipeClient).not.toHaveBeenCalled();
});

test('native transport failure never falls back to OSN or the old plugin', async () => {
  const client = new SubstreamClient('bridge', () => { throw new Error('Disconnected'); });
  await expect(client.call('status')).rejects.toThrow('Disconnected');
  expect(NamedPipeClient).not.toHaveBeenCalled();
});

test('missing native extension is an explicit error', async () => {
  await expect(new SubstreamClient('bridge').call('status')).rejects.toThrow('Native substream API is unavailable');
});
