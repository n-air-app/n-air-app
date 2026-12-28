import * as Sentry from '@sentry/vue';

import { Speech } from '../nicolive-comment-synthesizer';

import { findVoicevoxItemOrDefault, VoicevoxSynthesizer } from './VoicevoxSynthesizer';

jest.mock('@sentry/vue', () => ({
  withScope: jest.fn((fn: (scope: any) => void) =>
    fn({
      setLevel: jest.fn(),
      setTag: jest.fn(),
      setExtra: jest.fn(),
      setFingerprint: jest.fn(),
    }),
  ),
  captureException: jest.fn(),
}));

const makeSpeech = (): Speech => ({
  text: 'テスト',
  synthesizer: 'voicevox',
  rate: 1.0,
  voicevox: { id: '1', name: 'ずんだもん' },
});

describe('VoicevoxSynthesizer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('output', () => {
    const setupFetch = () => {
      const fetchMock = jest.fn().mockResolvedValue({ json: async () => ({}), blob: async () => ({}) });
      jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
      return fetchMock;
    };
    const requestedSpeakers = (fetchMock: jest.Mock) =>
      fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('speaker'));

    it('選択されている話者で合成する', async () => {
      const fetchMock = setupFetch();
      const synth = new VoicevoxSynthesizer();
      jest.spyOn(synth, 'playAudioAndWait').mockResolvedValue();

      await synth.output({ ...makeSpeech(), voicevox: { id: '43', name: '' } });

      expect(requestedSpeakers(fetchMock)).toEqual(['43', '43']);
    });

    it('話者が未選択(空文字)なら既定の話者で合成する', async () => {
      const fetchMock = setupFetch();
      const synth = new VoicevoxSynthesizer();
      jest.spyOn(synth, 'playAudioAndWait').mockResolvedValue();

      await synth.output({ ...makeSpeech(), voicevox: { id: '', name: '' } });

      expect(requestedSpeakers(fetchMock)).toEqual(['1', '1']);
    });
  });

  describe('findVoicevoxItemOrDefault', () => {
    // API が返す id は数値
    const items = [{ id: 2 }, { id: 1 }, { id: 43 }] as unknown as { id: string }[];

    it('保存されている話者を返す', () => {
      expect(findVoicevoxItemOrDefault(items, '43')).toBe(items[2]);
      expect(findVoicevoxItemOrDefault(items, 43 as unknown as string)).toBe(items[2]);
    });

    it('未選択、または一覧にない話者なら既定の話者を返す', () => {
      expect(findVoicevoxItemOrDefault(items, '')).toBe(items[1]);
      expect(findVoicevoxItemOrDefault(items, '999')).toBe(items[1]);
    });

    it('既定の話者も一覧になければ先頭を返す', () => {
      expect(findVoicevoxItemOrDefault([items[0], items[2]], '')).toBe(items[0]);
    });
  });

  describe('speakText', () => {
    it('VOICEVOX 未起動 (Failed to fetch) の場合、Sentry に送らず console.warn のみ', async () => {
      const synth = new VoicevoxSynthesizer();
      jest.spyOn(synth, 'output').mockRejectedValue(new TypeError('Failed to fetch'));
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const speech = makeSpeech();
      const outer = synth.speakText(speech, jest.fn(), jest.fn());
      const inner = await outer();
      const result = await inner!();
      if (result) await result.running;

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('[VoicevoxSynthesizer]');
      expect(Sentry.captureException).not.toHaveBeenCalled();
    });

    it('その他のエラーは Sentry.captureException を呼ぶ', async () => {
      const synth = new VoicevoxSynthesizer();
      jest.spyOn(synth, 'output').mockRejectedValue(new Error('unexpected error'));
      jest.spyOn(console, 'info').mockImplementation(() => {});

      const speech = makeSpeech();
      const outer = synth.speakText(speech, jest.fn(), jest.fn());
      const inner = await outer();
      const result = await inner!();
      if (result) await result.running;

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });
  });
});
