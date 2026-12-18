import { ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import { Observable } from 'rxjs';

export type TranscriptionMessage = { partial: string } | { text: string } | { processExited: string };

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
  private child: ChildProcess | null = null;

  constructor(private exe: string, private model: string, private modelDir: string) {}

  startTranscription(): Observable<TranscriptionMessage> {
    return new Observable((subscriber) => {
      const child = spawn(this.exe, ['asr', this.model, '--vad', 'silero-vad', '--live', '--format', 'json', '--device', 'cpu'], {
        env: { ...process.env, SPEECH_MODEL_DIR: this.modelDir, SPEECH_NO_UPDATE_CHECK: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child = child;
      const lines = createInterface({ input: child.stdout });
      const decode = createSpeechEventDecoder();
      lines.on('line', (line) => {
        try {
          const message = decode(line);
          if (message) subscriber.next(message);
        } catch {
          // Never include unparsed text (which may contain speech) in logs.
        }
      });
      child.stderr.resume();
      child.on('error', (err) => subscriber.next({ processExited: `Launch error: ${err.message}` }));
      child.once('close', (code) => subscriber.next({ processExited: `code:${code}` }));
      return () => {
        lines.close();
        if (this.child === child) this.stopTranscription();
      };
    });
  }

  stopTranscription() {
    const child = this.child;
    this.child = null;
    child?.kill();
  }
}
