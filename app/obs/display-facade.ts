import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';
import { resolveVideoContext, VideoContext } from './video-facade';

export enum DisplayRenderingMode {
  OBS_MAIN_RENDERING = 0,
  OBS_STREAMING_RENDERING = 1,
  OBS_RECORDING_RENDERING = 2,
}

function windowIdentity(value: Buffer | string): string {
  // Electron returns a little-endian pointer Buffer. Never pass it through Number.
  if (Buffer.isBuffer(value)) {
    if (value.length !== 8 && value.length !== 4) {
      throw new BridgeError('invalid_argument', 'Expected a 4-byte or 8-byte native window handle');
    }
    const handle = value.length === 8 ? value.readBigUInt64LE() : BigInt(value.readUInt32LE());
    if (handle !== 0n) return handle.toString();
  } else if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const handle = BigInt(value);
    if (handle > 0n && handle <= 0xffffffffffffffffn) return handle.toString();
  }
  throw new BridgeError('invalid_argument', 'Expected a nonzero uint64 window handle');
}

export class DisplayFacade {
  constructor(private readonly session: BridgeSession) {}

  OBS_content_createDisplay(
    window: Buffer | string, key: string, mode: number, renderAtBottom = false, video?: VideoContext,
  ): void {
    this.command('create', [windowIdentity(window), String(key), Number(mode) | 0,
      Boolean(renderAtBottom), video === undefined ? null : resolveVideoContext(this.session, video)]);
  }

  OBS_content_createSourcePreviewDisplay(
    window: Buffer | string, sourceName: string, key: string, renderAtBottom = false, video?: VideoContext,
  ): void {
    this.command('createSourcePreview', [windowIdentity(window), String(sourceName), String(key),
      Boolean(renderAtBottom), video === undefined ? null : resolveVideoContext(this.session, video)]);
  }

  OBS_content_destroyDisplay(key: string): void { this.command('destroy', [String(key)]); }
  OBS_content_resizeDisplay(key: string, width: number, height: number): void {
    this.command('resize', [String(key), Number(width) >>> 0, Number(height) >>> 0]);
  }
  OBS_content_moveDisplay(key: string, x: number, y: number): void {
    this.command('move', [String(key), Number(x) >>> 0, Number(y) >>> 0]);
  }
  OBS_content_setPaddingSize(key: string, size: number): void {
    this.command('setPaddingSize', [String(key), Number(size) >>> 0]);
  }
  OBS_content_setPaddingColor(key: string, r: number, g: number, b: number, a = 255): void {
    this.command('setPaddingColor', [String(key), ...[r, g, b, a].map(value => Number(value) >>> 0)]);
  }
  OBS_content_setCropOutlineColor(key: string, r: number, g: number, b: number, a = 255): void {
    this.command('setCropOutlineColor', [String(key), ...[r, g, b, a].map(value => Number(value) >>> 0)]);
  }
  OBS_content_setShouldDrawUI(key: string, enabled: boolean): void {
    this.command('setShouldDrawUI', [String(key), Boolean(enabled)]);
  }
  OBS_content_setDrawGuideLines(key: string, enabled: boolean): void {
    this.command('setDrawGuideLines', [String(key), Boolean(enabled)]);
  }
  OBS_content_setDrawRotationHandle(key: string, enabled: boolean): void {
    this.command('setDrawRotationHandle', [String(key), Boolean(enabled)]);
  }
  OBS_content_setDayTheme(enabled: boolean): void { this.command('setDayTheme', [Boolean(enabled)]); }
  OBS_content_createIOSurface(key: string): number {
    const value = this.session.request('display.createIOSurface', [String(key)]);
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value;
    return this.invalidReply();
  }
  OBS_content_getDisplayPreviewOffset(key: string): { x: number; y: number } {
    const value = this.record(this.session.request('display.getPreviewOffset', [String(key)]));
    return { x: this.number(value.x), y: this.number(value.y) };
  }
  OBS_content_getDisplayPreviewSize(key: string): { width: number; height: number } {
    const value = this.record(this.session.request('display.getPreviewSize', [String(key)]));
    return { width: this.number(value.width), height: this.number(value.height) };
  }

  private command(operation: string, args: BridgeValue[]): void {
    if (this.session.request(`display.${operation}`, args) !== null) this.invalidReply();
  }
  private number(value: BridgeValue): number {
    if (typeof value === 'number' && Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff) {
      return value;
    }
    return this.invalidReply();
  }
  private record(value: BridgeValue): { [key: string]: BridgeValue } {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
    return this.invalidReply();
  }
  private invalidReply(): never {
    this.session.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid Display value');
  }
}

export function createDisplayFacade(session: BridgeSession): {
  NodeObs: DisplayFacade;
  ERenderingMode: typeof DisplayRenderingMode;
} {
  return { NodeObs: new DisplayFacade(session), ERenderingMode: DisplayRenderingMode };
}
