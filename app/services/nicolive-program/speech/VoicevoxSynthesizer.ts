import { SentryReport } from 'util/sentry-report';

import { Speech } from '../nicolive-comment-synthesizer';

import { ISpeechSynthesizer } from './ISpeechSynthesizer';

export const VoicevoxURL = 'http://localhost:50021';

/** 話者が選ばれていないときに使う話者 (ずんだもん あまあま) */
export const DefaultVoicevoxId = '1';

/**
 * 保存されている id の話者を一覧から探す。未選択、または一覧にないときは既定の話者を返す。
 * VOICEVOX の API が返す id は数値なので、文字列にそろえて比べる。
 */
export function findVoicevoxItemOrDefault<T extends { id: string }>(
  items: T[],
  id: string,
): T | undefined {
  const find = (target: string) => items.find((item) => String(item.id) === String(target));
  return find(id) ?? find(DefaultVoicevoxId) ?? items[0];
}

export class VoicevoxSynthesizer implements ISpeechSynthesizer {
  private speakingPromise: Promise<void> | null = null;
  private speakingResolve: (() => void) | null = null;
  private speakingCounter: number = 0;

  private audio: HTMLAudioElement | null = null;
  private canceled = false;

  async playAudioAndWait(blob: Blob): Promise<void> {
    return new Promise((resolve, reject) => {
      this.audio?.pause();

      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      this.audio = audio;

      const done = () => {
        audio.src = '';
        this.audio = null;
        URL.revokeObjectURL(url);
        resolve();
      };

      audio.addEventListener('pause', done, { once: true });
      audio.addEventListener('ended', done, { once: true });

      audio.play().catch((error) => reject(error));
    });
  }

  async output(speech: Speech) {
    this.canceled = false;
    // 話者を選ばずに VOICEVOX を有効にすると、id は空文字のまま保存されている
    const id = speech.voicevox?.id || DefaultVoicevoxId;
    // POSTだがqueryで
    const r1 = await fetch(
      `${VoicevoxURL}/audio_query?speaker=${id}&text=${encodeURIComponent(speech.text)}`,
      { method: 'POST' },
    );
    if (this.canceled) return;

    const r2 = await r1.json();
    if (this.canceled) return;
    r2.speedScale = speech.rate;
    r2.volumeScale = speech.volume;

    const r3 = await fetch(`${VoicevoxURL}/synthesis?speaker=${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/wav' },
      body: JSON.stringify(r2),
    });

    const r4 = await r3.blob();
    if (this.canceled) return;
    await this.playAudioAndWait(r4);
  }

  speakText(speech: Speech, onstart: () => void, onend: () => void) {
    return async () => async () => {
      if (!speech || speech.text === '') {
        return null;
      }
      if (!this.speakingPromise) {
        this.speakingPromise = new Promise((resolve) => {
          this.speakingResolve = resolve;
        });
      }

      onstart();
      this.output(speech)
        .catch((error) => {
          if (error instanceof TypeError && error.message.includes('Failed to fetch')) {
            console.warn(`[VoicevoxSynthesizer] VOICEVOX server unavailable - text:${speech.text}`);
            return;
          }
          SentryReport.error('VoicevoxSynthesizer', 'speakText', error, {
            tags: { in: 'VoicevoxSynthesizer:speakText' },
            extra: { speech, error },
            fingerprint: ['VoicevoxSynthesizer', 'speakText', 'error'],
          });
          console.info(`VoicevoxSynthesizer: text:${JSON.stringify(speech.text)} -> ${error}`);
        })
        .finally(() => {
          if (--this.speakingCounter === 0) {
            this.speakingResolve?.();
            this.speakingPromise = null;
            this.speakingResolve = null;
          }
          onend();
        });

      this.speakingCounter++;
      return {
        cancel: async () => {
          this.audio?.pause();
          this.audio = null;
          this.canceled = true;
        },
        running: this.speakingPromise,
      };
    };
  }
}
