import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';

export interface VideoInfo {
  fpsNum: number;
  fpsDen: number;
  baseWidth: number;
  baseHeight: number;
  outputWidth: number;
  outputHeight: number;
  outputFormat: number;
  colorspace: number;
  range: number;
  scaleType: number;
  fpsType: number;
}

const fields = [
  'fpsNum', 'fpsDen', 'baseWidth', 'baseHeight', 'outputWidth', 'outputHeight',
  'outputFormat', 'colorspace', 'range', 'scaleType', 'fpsType',
] as const;
const videoHandles = new WeakMap<VideoContext, BridgeHandle>();

function invalidValue(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned an invalid Video value');
}

function isRecord(value: BridgeValue): value is { [key: string]: BridgeValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function videoInfo(session: BridgeSession, value: BridgeValue): VideoInfo {
  if (!isRecord(value) || !fields.every(field => typeof value[field] === 'number')) {
    return invalidValue(session);
  }
  return Object.fromEntries(fields.map(field => [field, value[field]])) as unknown as VideoInfo;
}

function serialize(value: VideoInfo): { [key: string]: BridgeValue } {
  // OSN serializes each field with Napi::Number::Uint32Value, not a settings merge.
  return Object.fromEntries(fields.map(field => [field, value[field] >>> 0]));
}

export function resolveVideoContext(session: BridgeSession, video: VideoContext): string {
  const handle = videoHandles.get(video);
  if (!handle) throw new BridgeError('invalid_handle', 'Expected a bridge VideoContext wrapper');
  return session.resolveHandle(handle, 'video');
}

export class VideoContext {
  private lastVideo: VideoInfo | undefined;

  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'video');
    videoHandles.set(this, handle);
  }

  get video(): VideoInfo {
    const id = this.uid();
    if (!this.lastVideo) this.lastVideo = videoInfo(this.session, this.session.request('video.get', [id, 'video']));
    // OSN caches the native reply, but returns a fresh JS object on each read.
    return { ...this.lastVideo };
  }
  set video(value: VideoInfo) {
    const id = this.uid();
    const settings = serialize(value);
    try {
      this.session.request('video.set', [id, 'video', settings]);
    } finally {
      this.lastVideo = undefined;
    }
  }
  get legacySettings(): VideoInfo {
    return videoInfo(this.session, this.session.request('video.get', [this.uid(), 'legacySettings']));
  }
  set legacySettings(value: VideoInfo) {
    this.session.request('video.set', [this.uid(), 'legacySettings', serialize(value)]);
  }
  get skippedFrames(): number { return this.number('skippedFrames'); }
  get encodedFrames(): number { return this.number('encodedFrames'); }

  destroy(): void {
    // OSN does not clear the canvas UID: repeated calls still reach the backend.
    this.session.request('video.destroy', [this.uid()]);
  }

  private uid(): string { return this.session.resolveHandle(this.handle, 'video'); }
  private number(property: string): number {
    const value = this.session.request('video.get', [this.uid(), property]);
    return typeof value === 'number' ? value : invalidValue(this.session);
  }
}

export class VideoFactoryFacade {
  // OSN exports its constructor as both Video and VideoFactory. These app-assigned
  // constructor properties are ordinary JS values, not native instance accessors.
  video?: VideoInfo;
  legacySettings?: VideoInfo;

  constructor(private readonly session: BridgeSession) {}

  create(): VideoContext {
    const value = this.session.request('video.create');
    if (!isRecord(value) || value.kind !== 'video' || typeof value.id !== 'string' || !value.id) {
      return invalidValue(this.session);
    }
    return new VideoContext(this.session, this.session.createHandle('video', value.id));
  }
}

export function createVideoFacade(session: BridgeSession): {
  Video: VideoFactoryFacade;
  VideoFactory: VideoFactoryFacade;
} {
  const factory = new VideoFactoryFacade(session);
  return { Video: factory, VideoFactory: factory };
}
