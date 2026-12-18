import { createSpeechEventDecoder } from './SpeechClient';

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
