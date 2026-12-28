import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';

import { IrodoriWorker } from './IrodoriWorker';

test('cancels an in-flight synthesis and streams PCM before the next request ends', async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: jest.fn() });
  const worker = new IrodoriWorker(child as unknown as ChildProcessWithoutNullStreams);
  const respond = (message: object) => stdout.write(`${JSON.stringify(message)}\n`);

  try {
    respond({ type: 'ready', protocol: 4 });
    const controller = new AbortController();
    const firstCommand = once(stdin, 'data');
    const firstPcm = jest.fn();
    const first = worker.synthesize('一つ目', { voice: 'none' }, controller.signal, firstPcm);
    const rejected = expect(first).rejects.toHaveProperty('name', 'AbortError');
    const [firstLine] = await firstCommand;
    const { id } = JSON.parse(firstLine.toString());
    const cancelCommand = once(stdin, 'data');
    controller.abort();
    const [cancelLine] = await cancelCommand;
    expect(JSON.parse(cancelLine.toString())).toEqual({ type: 'cancel', id });
    await rejected;
    respond({ type: 'chunk', id, pcm: 'AgA=' });
    respond({ type: 'cancelled', id });
    expect(firstPcm).not.toHaveBeenCalled();

    const secondCommand = once(stdin, 'data');
    const onPcm = jest.fn();
    const second = worker.synthesize('二つ目', { voice: 'none' }, new AbortController().signal, onPcm);
    const [secondLine] = await secondCommand;
    const { id: nextId } = JSON.parse(secondLine.toString());
    expect(nextId).not.toBe(id);
    respond({ type: 'chunk', id: nextId, pcm: 'AgA=' });
    expect(onPcm.mock.calls).toEqual([[Buffer.from([2, 0])]]);
    respond({ type: 'chunk', id: nextId, pcm: 'BAA=' });
    respond({ type: 'end', id: nextId });
    await second;
    expect(onPcm.mock.calls).toEqual([[Buffer.from([2, 0])], [Buffer.from([4, 0])]]);
  } finally {
    worker.close();
    stdout.end();
  }
  expect(child.kill).toHaveBeenCalledTimes(1);
});
