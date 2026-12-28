import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import type { SourceAudioCapture } from 'obs/source-audio';
import { Observable } from 'rxjs';

export type TranscriptionMessage = { partial: string } | { text: string } | { processExited: string } | { microphoneError: true };

export function createSpeechEventDecoder() {
  const partials = new Map<string, string>();
  return (line: string): TranscriptionMessage | undefined => {
    const event = JSON.parse(line);
    if (!event || typeof event.item_id !== 'string') return;
    if (event.type === 'conversation.item.input_audio_transcription.delta' && typeof event.delta === 'string') {
      const partial = (partials.get(event.item_id) ?? '') + event.delta;
      partials.set(event.item_id, partial);
      return { partial };
    }
    if (event.type === 'conversation.item.input_audio_transcription.completed' && typeof event.transcript === 'string') {
      partials.delete(event.item_id);
      return { text: event.transcript };
    }
    if (event.type === 'conversation.item.input_audio_transcription.failed') {
      partials.delete(event.item_id);
      return { partial: '' };
    }
  };
}

export class SpeechClient {
  constructor(
    private exe: string,
    private model: string,
    private modelDir: string,
    private openCapture?: () => SourceAudioCapture,
    private device: 'auto' | 'cpu' = 'cpu',
  ) {}

  startTranscription(): Observable<TranscriptionMessage> {
    return new Observable((subscriber) => {
      const openCapture = this.openCapture;
      const inputArgs = openCapture ? ['-', '--rate', '16000'] : ['--live'];
      const child = spawn(this.exe, ['asr', this.model, ...inputArgs, '--vad', 'silero-vad', '--format', 'json', '--device', this.device], {
        env: { ...process.env, SPEECH_MODEL_DIR: this.modelDir, SPEECH_NO_UPDATE_CHECK: '1' },
        stdio: [openCapture ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const { stdin, stdout, stderr } = child;
      if ((openCapture && !stdin) || !stdout || !stderr) {
        child.on('error', () => {});
        child.kill();
        subscriber.next({ processExited: 'Launch error: speech.cpp pipes are unavailable' });
        subscriber.complete();
        return;
      }
      const lines = createInterface({ input: stdout });
      const decode = createSpeechEventDecoder();
      lines.on('line', (line) => {
        try {
          const message = decode(line);
          if (message) subscriber.next(message);
        } catch {
          // Never include unparsed text (which may contain speech) in logs.
        }
      });
      stderr.resume();
      const fail = (message: TranscriptionMessage) => {
        subscriber.next(message);
        subscriber.complete();
      };
      child.on('error', () => fail({ processExited: 'Launch error: speech.cpp could not start' }));
      child.once('close', (code) => fail({ processExited: `code:${code}` }));

      let capture: SourceAudioCapture | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (openCapture && stdin) {
        stdin.on('error', () => fail({ processExited: 'PCM input error' }));
        const poll = () => {
          if (subscriber.closed) return;
          if (stdin.destroyed) {
            fail({ processExited: 'PCM input closed' });
            return;
          }
          try {
            // Do not queue PCM in JS while stdin is full. The backend bounds its own queue.
            if (!stdin.writableNeedDrain && stdin.writableLength === 0) {
              const pcm = capture?.read();
              if (pcm?.length) stdin.write(pcm);
            }
            if (!subscriber.closed) timer = setTimeout(poll, 20);
          } catch {
            fail({ microphoneError: true });
          }
        };
        child.once('spawn', () => {
          if (subscriber.closed) return;
          try {
            capture = openCapture();
            timer = setTimeout(poll, 20);
          } catch {
            fail({ microphoneError: true });
          }
        });
      }
      return () => {
        clearTimeout(timer);
        lines.close();
        try {
          capture?.stop();
        } catch {
          // A disconnected backend must not prevent the child from being terminated.
        } finally {
          stdin?.destroy();
          if (child.exitCode == null && child.signalCode == null) child.kill();
        }
      };
    });
  }
}
