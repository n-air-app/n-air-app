import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';
import { Scene } from './scene-facade';
import { FilterSource, InputSource, resolveFilterSource, resolveInputSource } from './source-facade';
import { resolveTransitionSource, Transition, wrapTransitionSource } from './transition-facade';

export type OutputSource = InputSource | FilterSource | Scene | Transition;

function resolveSource(session: BridgeSession, source: OutputSource): string {
  if (source instanceof Transition) return resolveTransitionSource(session, source);
  if (source instanceof Scene) return resolveInputSource(session, source.source);
  if (source instanceof FilterSource) return resolveFilterSource(session, source);
  return resolveInputSource(session, source);
}

export class GlobalFacade {
  constructor(private readonly session: BridgeSession) {}

  get locale(): string {
    const value = this.session.request('global.get', ['locale']);
    if (typeof value === 'string') return value;
    return this.invalidValue();
  }
  set locale(value: string) {
    this.expectNull(this.session.request('global.set', ['locale', String(value)]));
  }
  get laggedFrames(): number { return this.uint32(this.session.request('global.get', ['laggedFrames'])); }
  get totalFrames(): number { return this.uint32(this.session.request('global.get', ['totalFrames'])); }

  getOutputFlagsFromId(type: string): number {
    return this.uint32(this.session.request('global.getOutputFlagsFromId', [String(type)]));
  }

  private uint32(value: BridgeValue): number {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value;
    return this.invalidValue();
  }

  private invalidValue(): never {
    this.session.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid Global value');
  }

  getOutputSource(channel: number): InputSource | Scene | Transition | undefined {
    const value = this.session.request('global.getOutputSource', [Number(channel) >>> 0]);
    if (value === null) return undefined;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)
      && typeof value.id === 'string' && value.id) {
      if (value.kind === 'transition') return wrapTransitionSource(this.session, value);
      if (value.kind === 'scene') return new Scene(this.session, this.session.createHandle('scene', value.id));
      if (value.kind === 'input') return new InputSource(this.session, this.session.createHandle('input', value.id));
      if (value.kind === 'filter') return undefined;
    }
    this.session.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid output source');
  }

  setOutputSource(channel: number, source: OutputSource | null | undefined): void {
    const id = source == null ? null : resolveSource(this.session, source);
    this.expectNull(this.session.request('global.setOutputSource', [Number(channel) >>> 0, id]));
  }

  private expectNull(value: BridgeValue): void {
    if (value === null) return;
    this.session.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid output source result');
  }
}

export function createGlobalFacade(session: BridgeSession): { Global: GlobalFacade } {
  return { Global: new GlobalFacade(session) };
}
