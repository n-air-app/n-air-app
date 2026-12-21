import { defaultIrodoriSettings, makeIrodoriRequest } from './IrodoriSynthesizer';

test('uses the bundled voice by default without a caption', () => {
  expect(makeIrodoriRequest('こんにちは', {
    ...defaultIrodoriSettings,
    voiceCaption: '保存済みの特徴',
    instructions: ' 明るく ',
  }, 0.8)).toEqual({
    text: 'こんにちは',
    options: { voice: 'selected', speed: 0.8, seed: 1, instructions: '明るく' },
  });
});

test('supports a caption without a voice file and clamps speed to the model range', () => {
  expect(makeIrodoriRequest('コメント', {
    ...defaultIrodoriSettings,
    voice: 'none',
    voiceCaption: '低めの声',
    seed: 0,
  }, 10).options).toEqual({ voice: 'none', speed: 4, seed: 0, voice_caption: '低めの声' });
});

test.each([42, Number.MAX_SAFE_INTEGER])('passes a valid seed (%s)', (seed) => {
  expect(makeIrodoriRequest('コメント', { ...defaultIrodoriSettings, seed }, 1).options.seed).toBe(seed);
});

test.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])('falls back for an invalid seed (%s)', (seed) => {
  expect(makeIrodoriRequest('コメント', { ...defaultIrodoriSettings, seed }, 1).options.seed).toBe(1);
});

test('does not pass v5 stage directions from comments', () => {
  const { text } = makeIrodoriRequest(
    '[pause]<whisper>こんにちは</whisper>［fast］', defaultIrodoriSettings, 1,
  );
  expect(text).toBe('こんにちは');
});
