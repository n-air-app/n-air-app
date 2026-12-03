import childProcess from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'crypto';
import { join } from 'path';

import { getNVoicePath } from '@n-air-app/n-voice-package';
import { access } from 'fs/promises';

import { NVoiceClient } from './NVoiceClient';

describe('NVoiceClient', () => {
  const dir = getNVoicePath();
  let client: NVoiceClient;
  let engine: childProcess.ChildProcess | undefined;
  let spawnSpy: jest.SpiedFunction<typeof childProcess.spawn>;

  beforeEach(() => {
    engine = undefined;
    const spawn = childProcess.spawn;
    spawnSpy = jest.spyOn(childProcess, 'spawn').mockImplementation((...args) => {
      engine = spawn(...args);
      return engine;
    });
    client = new NVoiceClient({
      baseDir: dir,
      onError: (err: Error) => {
        console.error(err);
      },
    });
  });

  afterEach(async () => {
    try {
      if (engine && engine.exitCode === null && engine.signalCode === null) {
        const closed = once(engine, 'close');
        engine.kill();
        await closed;
      }
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test('empty', async () => {
    const filename = join(dir, `test-${randomUUID()}.wav`);
    expect((await client.talk(1.0, '', filename)).wave).toBeNull();
  });

  test('"テスト"', async () => {
    const filename = join(dir, `test-${randomUUID()}.wav`);
    const { wave, labels } = await client.talk(1.0, 'テスト', filename);
    expect(wave).not.toBeNull();
    expect(labels.map((l) => l.phoneme)).toEqual([
      'silB',
      't',
      'e',
      's',
      'U',
      't',
      'o',
      'silE',
    ]);
    await expect(access(filename)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(filename + '.txt')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  }, 20000 /* longer timeout */);
});
