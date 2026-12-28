import { IRODORI_SAMPLE_RATE } from './IrodoriWorker';

// A little scheduling headroom at startup and after an underrun. Consecutive
// chunks otherwise start exactly where the previous one ends.
const PLAYBACK_LEAD = 0.04;

export class IrodoriPlayback {
  private context?: AudioContext;
  private gain?: GainNode;
  private nextTime = 0;
  private paused = false;
  private ended = false;
  private closed = false;
  private started = false;
  private resuming = false;
  private queued: Buffer[] = [];
  private sources = new Set<AudioBufferSourceNode>();
  private resolve!: () => void;
  private reject!: (error: unknown) => void;
  readonly done = new Promise<void>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });

  constructor(private volume: number, private onStart: () => void, private streamPlayback = true) {}

  append(chunk: Buffer): void {
    if (this.closed) return;
    if ((!this.streamPlayback && !this.ended) || (this.paused && !this.context)) {
      this.queued.push(chunk);
      return;
    }
    if (!this.context) {
      this.context = new AudioContext();
      this.gain = this.context.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.context.destination);
    }
    const context = this.context;
    const buffer = context.createBuffer(1, chunk.length / 2, IRODORI_SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = chunk.readInt16LE(i * 2) / 32768;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain!);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
      this.maybeFinish();
    };
    const start = this.nextTime > context.currentTime ? this.nextTime : context.currentTime + PLAYBACK_LEAD;
    source.start(start);
    this.sources.add(source);
    this.nextTime = start + buffer.duration;
    if (!this.started && !this.paused) this.startWhenRunning();
  }

  finish(): void {
    this.ended = true;
    if (!this.paused) this.playQueued();
    this.maybeFinish();
  }

  pause(): void {
    if (this.closed || this.paused) return;
    this.paused = true;
    void this.context?.suspend().catch(this.reject);
  }

  resume(): void {
    if (this.closed || !this.paused) return;
    this.paused = false;
    try {
      if (!this.playQueued()) this.startWhenRunning(true);
      this.maybeFinish();
    } catch (error) {
      this.reject(error);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queued = [];
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    void this.context?.close().catch(() => {});
    this.resolve();
  }

  private playQueued(): boolean {
    if ((!this.streamPlayback && !this.ended) || !this.queued.length) return false;
    const queued = this.queued;
    this.queued = [];
    if (this.streamPlayback) {
      for (const chunk of queued) this.append(chunk);
    } else {
      this.append(Buffer.concat(queued));
    }
    return true;
  }

  private startWhenRunning(force = false) {
    if (!this.context || (this.resuming && !force)) return;
    this.resuming = true;
    void this.context.resume().then(() => {
      if (this.closed || this.paused || this.started) return;
      this.started = true;
      this.onStart();
    }).catch(this.reject).finally(() => { this.resuming = false; });
  }

  private maybeFinish() {
    if (this.ended && !this.queued.length && !this.sources.size) this.resolve();
  }
}
