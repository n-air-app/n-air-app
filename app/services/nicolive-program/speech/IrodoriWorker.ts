import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const IRODORI_MODELS = ['pdd2', 'pdd4'] as const;
export type IrodoriModelId = (typeof IRODORI_MODELS)[number];
export const DEFAULT_IRODORI_MODEL: IrodoriModelId = 'pdd2';
const modelName = (id: IrodoriModelId) => `irodori-tts-v5-${id}:q4_k`;
const QUANTIZATION = 'q4_k';
export const IRODORI_SAMPLE_RATE = 48_000;
const TIMEOUT = 120_000;

export class IrodoriModels {
  constructor(public exe: string, private directory: string) {}

  private get options() {
    return {
      windowsHide: true,
      env: { ...process.env, SPEECH_MODEL_DIR: this.directory, SPEECH_NO_UPDATE_CHECK: '1' },
    };
  }

  async readCatalog() {
    const { stdout } = await run(this.exe, ['models', '--json'], this.options);
    const { models, version } = JSON.parse(stdout) as {
      models: { name: string; files: { type: string; fetched: boolean; path: string }[] }[];
      version?: unknown;
    };
    const paths: Partial<Record<IrodoriModelId, string>> = {};
    for (const id of IRODORI_MODELS) {
      const path = models.find(({ name }) => name === `irodori-tts-v5-${id}`)?.files.find(
        (file) => file.type === QUANTIZATION && file.fetched === true,
      )?.path;
      if (path) paths[id] = path;
    }
    return { paths, version: typeof version === 'string' ? version.trim() || null : null };
  }

  async download(id: IrodoriModelId, signal: AbortSignal, onProgress: (progress: number) => void): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.exe, ['pull', modelName(id)], {
        ...this.options,
        signal,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        const match = [...chunk.matchAll(/(\d+(?:\.\d+)?)%/g)].at(-1);
        if (match) onProgress(Math.min(100, Number(match[1])));
      });
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error('Irodori download failed'));
      });
    });
  }

  async remove(id: IrodoriModelId): Promise<void> {
    await run(this.exe, ['rm', modelName(id)], this.options);
  }

  start(modelPath: string, voicePath: string | undefined, device: 'auto' | 'cpu') {
    const args = ['worker', modelPath, '--device', device, '--codec-decoder', 'w384-48k', '--no-warmup'];
    if (voicePath) args.push('--add-voice', `selected=${voicePath}`);
    return new IrodoriWorker(spawn(this.exe, args, this.options));
  }
}

interface WorkerMessage {
  type: string;
  protocol?: number;
  id?: string;
  pcm?: string;
}

export class IrodoriWorker {
  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;
  private ready = new Promise<void>((resolve, reject) => {
    this.resolveReady = resolve;
    this.rejectReady = reject;
  });
  private nextId = 0;
  private closed = false;
  private starting: ReturnType<typeof setTimeout>;
  private pending = new Map<string, (message: WorkerMessage) => void>();
  private exited: Promise<void>;

  constructor(private child: ChildProcessWithoutNullStreams) {
    this.exited = new Promise((resolve) => child.once('close', () => resolve()));
    // The process can exit before the first synthesis awaits readiness.
    void this.ready.catch(() => {});
    this.starting = setTimeout(() => this.close(), TIMEOUT);
    child.stderr.resume();
    child.once('error', () => this.close());
    child.once('exit', () => this.close());
    child.stdin.on('error', () => this.close());
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      try {
        const message = JSON.parse(line) as WorkerMessage;
        if (message.type === 'ready' && message.protocol === 4) {
          clearTimeout(this.starting);
          this.resolveReady();
        } else if (message.id) {
          this.pending.get(message.id)?.(message);
        } else {
          this.close();
        }
      } catch {
        this.close();
      }
    });
  }

  close() {
    if (this.closed) return this.exited;
    this.closed = true;
    clearTimeout(this.starting);
    this.rejectReady(new Error('Irodori worker closed'));
    for (const handle of this.pending.values()) handle({ type: 'error' });
    this.child.kill();
    return this.exited;
  }

  async synthesize(
    text: string,
    options: Record<string, string | number>,
    signal: AbortSignal,
    onPcm: (chunk: Buffer) => void,
  ): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      void this.ready.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', abort);
      });
    });
    signal.throwIfAborted();
    if (this.closed) throw new Error('Irodori worker closed');
    const id = String(++this.nextId);
    return new Promise<void>((resolve, reject) => {
      let bytes = 0;
      const timer = setTimeout(() => this.close(), TIMEOUT);
      const cleanup = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        signal.removeEventListener('abort', abort);
      };
      const send = (message: object) => this.child.stdin.write(`${JSON.stringify(message)}\n`);
      const abort = () => {
        cleanup();
        send({ type: 'cancel', id });
        reject(signal.reason);
      };
      this.pending.set(id, (message) => {
        if (message.type === 'chunk' && typeof message.pcm === 'string') {
          const chunk = Buffer.from(message.pcm, 'base64');
          bytes += chunk.length;
          if (chunk.length % 2 || bytes > IRODORI_SAMPLE_RATE * 2 * 60) this.close();
          else if (chunk.length) onPcm(chunk);
        } else if (message.type === 'end' && bytes > 0) {
          cleanup();
          resolve();
        } else if (message.type !== 'progress') {
          cleanup();
          reject(new Error('Irodori synthesis failed'));
        }
      });
      signal.addEventListener('abort', abort, { once: true });
      send({ type: 'synthesize', id, text, ...options });
    });
  }
}
