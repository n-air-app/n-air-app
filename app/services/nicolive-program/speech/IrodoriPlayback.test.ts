import { IrodoriPlayback } from './IrodoriPlayback';

function audioSource() {
  return {
    onended: null as (() => void) | null,
    connect: jest.fn(), disconnect: jest.fn(), start: jest.fn(), stop: jest.fn(),
  };
}

function setup() {
  const sources: ReturnType<typeof audioSource>[] = [];
  const gain = { gain: { value: 0 }, connect: jest.fn() };
  const context = {
    currentTime: 1,
    destination: {},
    createGain: () => gain,
    createBuffer: jest.fn((_channels: number, length: number, rate: number) => {
      const samples = new Float32Array(length);
      return { duration: length / rate, getChannelData: () => samples };
    }),
    createBufferSource: () => {
      const source = audioSource();
      sources.push(source);
      return source;
    },
    suspend: jest.fn().mockResolvedValue(undefined),
    resume: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: jest.fn(() => context) });
  return { context, sources, gain };
}

afterEach(() => Reflect.deleteProperty(globalThis, 'AudioContext'));

test('waits for synthesis to finish and plays all chunks as one buffer', async () => {
  const { context, sources } = setup();
  const onStart = jest.fn();
  const playback = new IrodoriPlayback(1, onStart, false);
  playback.append(Buffer.alloc(9_600));
  playback.pause();
  playback.resume();
  playback.append(Buffer.alloc(4_800));
  expect(sources).toHaveLength(0);
  expect(onStart).not.toHaveBeenCalled();

  playback.pause();
  playback.finish();
  expect(sources).toHaveLength(0);
  playback.resume();
  await Promise.resolve();
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(context.createBuffer).toHaveBeenCalledWith(1, 7_200, 48_000);
  expect(sources).toHaveLength(1);
  sources[0].onended?.();
  await playback.done;
  playback.close();
});

test('discards buffered speech on cancellation before synthesis finishes', async () => {
  const { sources } = setup();
  const playback = new IrodoriPlayback(1, jest.fn(), false);
  playback.append(Buffer.alloc(960));
  playback.close();
  playback.finish();
  await playback.done;
  expect(sources).toHaveLength(0);
});

test('plays the first chunk immediately and waits for scheduled audio after synthesis ends', async () => {
  const { context, sources, gain } = setup();
  const onStart = jest.fn();
  const playback = new IrodoriPlayback(0.6, onStart);
  const chunk = Buffer.alloc(9_600);
  chunk.writeInt16LE(-16_384);
  playback.append(chunk);
  await Promise.resolve();
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(sources[0].start).toHaveBeenCalledWith(1.04);
  expect(gain.gain.value).toBe(0.6);
  expect(context.createBuffer.mock.results[0].value.getChannelData()[0]).toBe(-0.5);

  playback.append(chunk);
  expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(1.14);
  playback.finish();
  const finished = jest.fn();
  void playback.done.then(finished);
  sources[0].onended?.();
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  sources[1].onended?.();
  await playback.done;
  expect(finished).toHaveBeenCalledTimes(1);
  playback.close();
});

test('buffers while paused before the first chunk and stops all scheduled audio on cancel', async () => {
  const { context, sources } = setup();
  const onStart = jest.fn();
  const playback = new IrodoriPlayback(1, onStart);
  playback.pause();
  playback.append(Buffer.alloc(960));
  expect(sources).toHaveLength(0);
  playback.resume();
  await Promise.resolve();
  expect(onStart).toHaveBeenCalledTimes(1);
  playback.pause();
  expect(context.suspend).toHaveBeenCalledTimes(1);

  playback.close();
  playback.resume();
  playback.append(Buffer.alloc(960));
  await playback.done;
  expect(sources).toHaveLength(1);
  expect(sources[0].stop).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1);
});
