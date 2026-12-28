import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const DEFAULT_SPEECH_MODEL = 'reazonspeech-v2:q4_k';

export type ModelStatus = {
  state: 'not_downloaded' | 'downloading' | 'installing' | 'downloaded' | 'download_error' | 'load_error' | 'cancelled';
  progress?: number;
  error_message?: string;
};

interface CatalogFile {
  type: string;
  size: number;
  fetched: boolean;
}

interface CatalogModel {
  task: string;
  name: string;
  languages: string[];
  type: string;
  files: CatalogFile[];
}

export class SpeechModels {
  models: { name: string; description: string; blocked: boolean; status: ModelStatus }[] = [];
  version: string | null = null;

  constructor(private exe: string, private modelDir: string) {}

  async load() {
    if (!existsSync(this.exe)) return;
    const { stdout } = await this.run(['models', '--json']);
    const { models, version }: { models: CatalogModel[]; version?: unknown } = JSON.parse(stdout);
    const vadReady = models.some((model) => model.name === 'silero-vad' && model.files.some((file) => file.type === model.type && file.fetched === true));
    this.models = models.filter((model) => model.task === 'recognition')
      .sort((a, b) => Number(b.languages.includes('ja')) - Number(a.languages.includes('ja')))
      .flatMap((model) => model.files.map((file) => ({
        name: `${model.name}:${file.type}`,
        description: `${model.name} · ${file.type} · ${Math.ceil(file.size / 1_000_000)} MB`,
        blocked: model.name === 'klab-asr-v1.0',
        status: { state: vadReady && file.fetched === true ? 'downloaded' : 'not_downloaded' },
      })));
    this.version = typeof version === 'string' ? version.trim() || null : null;
  }

  status(name: string): ModelStatus {
    return this.models.find((model) => model.name === name)?.status ?? { state: 'not_downloaded' };
  }

  setStatus(name: string, status: ModelStatus) {
    const model = this.models.find((item) => item.name === name);
    if (model) model.status = status;
  }

  async pull(name: string, signal: AbortSignal, onProgress: (progress: number) => void) {
    const model = this.models.find((model) => model.name === name);
    if (!model || model.blocked) throw new Error('Model is not available');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.exe, ['pull', 'silero-vad', name], {
        env: { ...process.env, SPEECH_MODEL_DIR: this.modelDir, SPEECH_NO_UPDATE_CHECK: '1' },
        signal,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        const matches = [...chunk.matchAll(/(\d+(?:\.\d+)?)%/g)];
        if (matches.length) onProgress(Number(matches.at(-1)?.[1]));
      });
      let error: Error | undefined;
      child.once('error', (err) => { error = err; });
      child.once('close', (code) => {
        if (code === 0 && !error) resolve();
        else reject(error ?? new Error(`speech pull exited with code ${code}`));
      });
    });
  }

  async remove(name: string) {
    if (!this.models.some((model) => model.name === name)) throw new Error('Unknown model');
    await this.run(['rm', name]);
  }

  private run(args: string[]) {
    return run(this.exe, args, {
      env: { ...process.env, SPEECH_MODEL_DIR: this.modelDir, SPEECH_NO_UPDATE_CHECK: '1' },
      windowsHide: true,
    });
  }
}
