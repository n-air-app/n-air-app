import { isAbsolute } from 'node:path';

import type { PrepareFunc } from 'util/QueueRunner';

import type { Speech } from '../nicolive-comment-synthesizer';

import { IrodoriPlayback } from './IrodoriPlayback';
import { DEFAULT_IRODORI_MODEL, type IrodoriModelId, type IrodoriModels, type IrodoriWorker } from './IrodoriWorker';
import type { ISpeechSynthesizer } from './ISpeechSynthesizer';

export interface IrodoriSettings {
  model: IrodoriModelId;
  voice: 'near' | 'custom' | 'none';
  voicePath: string;
  voiceCaption: string;
  instructions: string;
  seed: number;
  preferGpu: boolean;
  streamPlayback: boolean;
}

export const defaultIrodoriSettings: IrodoriSettings = {
  model: DEFAULT_IRODORI_MODEL, voice: 'near', voicePath: '', voiceCaption: '', instructions: '', seed: 1,
  preferGpu: false, streamPlayback: false,
};

export function makeIrodoriRequest(text: string, settings: IrodoriSettings, rate: number) {
  // Comments are plain text, not v5 stage directions. Normalize full-width delimiters too.
  const plainText = text.replace(/[\[［<＜][^\n\]］>＞]*[\]］>＞]/g, ' ').replace(/[\[\]［］<>＜＞]/g, ' ').trim();
  const options: Record<string, string | number> = {
    voice: settings.voice === 'none' ? 'none' : 'selected',
    speed: Number.isFinite(rate) ? Math.min(4, Math.max(0.25, rate)) : 1,
    seed: Number.isSafeInteger(settings.seed) && settings.seed >= 0 ? settings.seed : defaultIrodoriSettings.seed,
  };
  if (settings.voice === 'none' && settings.voiceCaption.trim()) {
    options.voice_caption = settings.voiceCaption.trim();
  }
  if (settings.instructions.trim()) options.instructions = settings.instructions.trim();
  return { text: plainText, options };
}

export class IrodoriSynthesizer implements ISpeechSynthesizer {
  private worker?: { model: string; voice?: string; device: 'auto' | 'cpu'; process: IrodoriWorker };
  private active?: AbortController;
  private closing?: Promise<void>;

  constructor(
    private models: IrodoriModels,
    private nearPath: string,
    private modelPath: (id: IrodoriModelId) => string | undefined,
    private reportError: (error: boolean) => void,
  ) {}

  close(): Promise<void> | undefined {
    this.active?.abort();
    const process = this.worker?.process;
    this.worker = undefined;
    if (process) {
      const closing = Promise.all([this.closing, process.close()]).then(() => {});
      this.closing = closing;
      void closing.then(() => { if (this.closing === closing) this.closing = undefined; });
    }
    return this.closing;
  }

  speakText(speech: Speech, onstart: () => void, onend: () => void): PrepareFunc {
    return async () => async () => {
      const settings = speech.irodori ?? defaultIrodoriSettings;
      const model = this.modelPath(settings.model);
      if (!model) return null;
      const request = makeIrodoriRequest(speech.text, settings, speech.rate);
      if (!request.text) return null;
      const voice = settings.voice === 'near' ? this.nearPath
        : settings.voice === 'custom' ? settings.voicePath : undefined;
      if (settings.voice === 'custom' && (!voice || !isAbsolute(voice) || !/\.voice\.gguf$/i.test(voice))) {
        this.reportError(true);
        return null;
      }
      const device = settings.preferGpu ? 'auto' : 'cpu';
      if (!this.worker || this.worker.model !== model || this.worker.voice !== voice || this.worker.device !== device) {
        await this.close();
        this.worker = { model, voice, device, process: this.models.start(model, voice, device) };
      }
      const worker = this.worker;
      const controller = new AbortController();
      this.active = controller;
      const { signal } = controller;
      let started = false;
      const playback = new IrodoriPlayback(Math.max(0, Math.min(1, speech.volume ?? 1)), () => {
        started = true;
        this.reportError(false);
        onstart();
      }, settings.streamPlayback);
      signal.addEventListener('abort', () => playback.close(), { once: true });
      const running = (async () => {
        try {
          await Promise.all([
            worker.process.synthesize(request.text, request.options, signal, (chunk) => playback.append(chunk))
              .then(() => playback.finish()),
            playback.done,
          ]);
        } catch {
          if (!signal.aborted) {
            if (this.worker === worker) {
              worker.process.close();
              this.worker = undefined;
            }
            this.reportError(true);
          }
        } finally {
          playback.close();
          if (this.active === controller) this.active = undefined;
          if (started) onend();
        }
      })();
      return {
        running,
        cancel: async () => { controller.abort(); await running; },
        pause: () => playback.pause(),
        resume: () => playback.resume(),
      };
    };
  }
}
