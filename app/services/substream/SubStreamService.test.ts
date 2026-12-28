import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('./SubstreamClient', () => ({
  SubstreamClient: jest.fn().mockImplementation(() => ({ call: jest.fn(), close: jest.fn() })),
}));

const setup = createSetupFunction();

beforeEach(() => {
  jest.resetModules();
});

function service() {
  setup();
  const { SubStreamService } = require('./SubStreamService');
  const instance = SubStreamService.instance();
  instance.setState({ use: true, url: 'rtmp://127.0.0.1/live', key: 'synthetic' });
  return instance;
}

test('start passes the existing parameters and reports backend creation errors', async () => {
  const instance = service();
  instance.client.call.mockImplementation(async (command: string) => command === 'status'
    ? { busy: false, streaming: false, status: 'stopped', error: '' }
    : { error: 'video encoder create failed' });
  await expect(instance.start()).resolves.toBe('video encoder create failed');
  expect(instance.client.call).toHaveBeenCalledWith('start', expect.objectContaining({
    videoId: 'h264', audioId: 'aac', service: { server: 'rtmp://127.0.0.1/live', key: 'synthetic' },
    video: { bitrate: 2500, keyint_sec: 2 }, audio: { bitrate: 128 },
  }));
  expect(instance.isExecutingCommand).toBe(false);
});

test('disabled substream and disabled synchronization never dispatch commands', async () => {
  const instance = service();
  instance.setState({ use: false });
  await instance.start();
  await instance.syncStart();
  await instance.syncStop();
  expect(instance.client.call).not.toHaveBeenCalled();
});

test.each(['start', 'stop'])('%s clears its command guard after native RPC failure', async command => {
  const instance = service();
  instance.client.call.mockRejectedValueOnce(new Error('Disconnected'));
  await expect(instance[command]()).rejects.toThrow('Disconnected');
  expect(instance.isExecutingCommand).toBe(false);
  instance.client.call.mockImplementation(async (name: string) => name === 'status'
    ? { busy: false, streaming: command === 'stop', status: 'stopped', error: '' }
    : { result: 'OK' });
  await instance[command]();
  expect(instance.client.call).toHaveBeenCalledWith(command, ...(command === 'start' ? [expect.any(Object)] : []));
});
