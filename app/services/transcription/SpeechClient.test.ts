import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import FakeTimers from '@sinonjs/fake-timers';

import { createSpeechEventDecoder, SpeechClient } from './SpeechClient';

jest.mock('node:child_process');

const prefix = 'conversation.item.input_audio_transcription.';
const event = (type: string, data: object) => JSON.stringify({ type: prefix + type, item_id: 'one', ...data });

test('accumulates Japanese deltas but emits only the final transcript as text', () => {
  const decode = createSpeechEventDecoder();
  expect(decode(event('delta', { delta: 'こんに' }))).toEqual({ partial: 'こんに' });
  expect(decode(event('delta', { delta: 'ちは' }))).toEqual({ partial: 'こんにちは' });
  expect(decode(event('completed', { transcript: 'こんにちは。' }))).toEqual({ text: 'こんにちは。' });
  expect(decode(event('delta', { delta: '次' }))).toEqual({ partial: '次' });
});

test('clears an unsuccessful utterance and ignores other events', () => {
  const decode = createSpeechEventDecoder();
  decode(event('delta', { delta: '途中' }));
  expect(decode(event('failed', {}))).toEqual({ partial: '' });
  expect(decode(event('delta', { delta: '次' }))).toEqual({ partial: '次' });
  expect(decode(JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'one' }))).toBeUndefined();
});

function makeChild(input: PassThrough | null = new PassThrough()) {
  const child = Object.assign(new EventEmitter(), {
    stdin: input, stdout: new PassThrough(), stderr: new PassThrough(), kill: jest.fn(),
  });
  jest.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  return child;
}

test('uses the speech.cpp default microphone without stdin or PCM polling', () => {
  const clock = FakeTimers.install();
  try {
    const child = makeChild(null);
    const next = jest.fn();
    const subscription = new SpeechClient('speech.exe', 'model', 'models').startTranscription().subscribe(next);
    expect(spawn).toHaveBeenLastCalledWith('speech.exe', ['asr', 'model', '--live', '--vad', 'silero-vad', '--format', 'json', '--device', 'cpu'], expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] }));
    child.emit('spawn');
    expect(clock.countTimers()).toBe(0);
    child.stdout.write(`${event('completed', { transcript: 'こんにちは。' })}\n`);
    expect(next.mock.calls).toEqual([[{ text: 'こんにちは。' }]]);
    subscription.unsubscribe();
    expect(child.kill).toHaveBeenCalledTimes(1);
  } finally {
    clock.uninstall();
  }
});

test.each(['live', 'obs'])('passes auto device selection for %s input', (input) => {
  makeChild();
  const open = input === 'obs' ? jest.fn() : undefined;
  new SpeechClient('speech.exe', 'model', 'models', open, 'auto').startTranscription().subscribe().unsubscribe();
  expect(spawn).toHaveBeenLastCalledWith('speech.exe', expect.arrayContaining(['--device', 'auto']), expect.anything());
});

test('pipes only OBS PCM and does not read or queue more audio while stdin is backed up', () => {
  const clock = FakeTimers.install();
  try {
    const stdin = new PassThrough({ highWaterMark: 1 });
    const child = makeChild(stdin);
    const pcm = Buffer.from([0, 0, 1, 0]);
    const capture = { read: jest.fn().mockReturnValue(pcm), stop: jest.fn() };
    const open = jest.fn(() => capture);
    const subscription = new SpeechClient('speech.exe', 'model', 'models', open).startTranscription().subscribe();
    expect(open).not.toHaveBeenCalled();
    child.emit('spawn');
    clock.tick(20);
    expect(spawn).toHaveBeenLastCalledWith('speech.exe', ['asr', 'model', '-', '--rate', '16000', '--vad', 'silero-vad', '--format', 'json', '--device', 'cpu'], expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(stdin.writableNeedDrain).toBe(true);
    clock.tick(100);
    expect(capture.read).toHaveBeenCalledTimes(1);
    expect(stdin.read()).toEqual(pcm);
    subscription.unsubscribe();
    clock.tick(20);
    expect(capture.read).toHaveBeenCalledTimes(1);
    expect(capture.stop).toHaveBeenCalledTimes(1);
    expect(child.kill).toHaveBeenCalledTimes(1);
  } finally {
    clock.uninstall();
  }
});

test.each(['start', 'read'])('terminates without retry or fallback on OBS %s failure', (phase) => {
  const clock = FakeTimers.install();
  try {
    const child = makeChild();
    const error = () => { throw new Error('capture unavailable'); };
    const capture = { read: jest.fn(error), stop: jest.fn(error) };
    const open = jest.fn(phase === 'start' ? error : () => capture);
    const next = jest.fn();
    const subscription = new SpeechClient('speech.exe', 'model', 'models', open).startTranscription().subscribe(next);
    child.emit('spawn');
    clock.tick(100);
    expect(next.mock.calls).toEqual([[{ microphoneError: true }]]);
    expect(subscription.closed).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(capture.stop.mock.calls).toHaveLength(phase === 'read' ? 1 : 0);
    expect(child.kill).toHaveBeenCalledTimes(1);
  } finally {
    clock.uninstall();
  }
});

test('does not open the source after cancellation before spawn', () => {
  const child = makeChild();
  const open = jest.fn();
  new SpeechClient('speech.exe', 'model', 'models', open).startTranscription().subscribe().unsubscribe();
  child.emit('spawn');
  expect(open).not.toHaveBeenCalled();
});
