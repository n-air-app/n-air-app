import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';
import type { IInput } from './compatibility-contract';
import { InputSource, resolveInputSource } from './source-facade';

export interface VolmeterCallbackInfo {
  sourceName: string;
  magnitude: number[];
  peak: number[];
  inputPeak: number[];
}

function invalidValue(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned an invalid Audio value');
}

function isRecord(value: BridgeValue): value is { [key: string]: BridgeValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function audioHandle(session: BridgeSession, kind: string, value: BridgeValue): BridgeHandle {
  if (!isRecord(value) || value.kind !== kind || typeof value.id !== 'string' || !value.id) {
    return invalidValue(session);
  }
  return session.createHandle(kind, value.id);
}

function encodeFloat(value: number): number | string {
  const number = Math.fround(Number(value));
  if (Number.isNaN(number)) return 'NaN';
  if (number === Infinity) return '+Infinity';
  if (number === -Infinity) return '-Infinity';
  return number;
}

function decodeFloat(session: BridgeSession, value: BridgeValue): number {
  if (typeof value === 'number') return value;
  if (value === '+Infinity') return Infinity;
  if (value === '-Infinity') return -Infinity;
  if (value === 'NaN') return NaN;
  return invalidValue(session);
}

export class Fader {
  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'fader');
  }

  get db(): number { return this.get('db'); }
  set db(value: number) { this.set('db', value); }
  get deflection(): number { return this.get('deflection'); }
  set deflection(value: number) { this.set('deflection', value); }
  get mul(): number { return this.get('mul'); }
  set mul(value: number) { this.set('mul', value); }

  attach(source: IInput | InputSource): void {
    this.session.request('fader.attach', [this.uid(), resolveInputSource(this.session, source as InputSource)]);
  }
  detach(): void { this.session.request('fader.detach', [this.uid()]); }
  destroy(): void {
    // OSN retains the UID: subsequent calls must still reach native validation.
    this.session.request('fader.destroy', [this.uid()]);
  }

  private uid(): string { return this.session.resolveHandle(this.handle, 'fader'); }
  private get(property: string): number {
    return decodeFloat(this.session, this.session.request('fader.get', [this.uid(), property]));
  }
  private set(property: string, value: number): void {
    this.session.request('fader.set', [this.uid(), property, encodeFloat(value)]);
  }
}

export class FaderFactoryFacade {
  constructor(private readonly session: BridgeSession) {}

  create(type: number): Fader {
    const value = this.session.request('fader.create', [Number(type) | 0]);
    return new Fader(this.session, audioHandle(this.session, 'fader', value));
  }
}

export class Volmeter {
  // The fixed OSN declares this in TS but does not expose a native accessor.
  declare updateInterval: number;

  constructor(
    private readonly session: BridgeSession,
    private readonly handle: BridgeHandle,
    private readonly removeFromCallbacks: (id: string) => void,
  ) {
    session.resolveHandle(handle, 'volmeter');
  }

  attach(source: IInput | InputSource): void {
    this.session.request('volmeter.attach', [this.uid(), resolveInputSource(this.session, source as InputSource)]);
  }
  detach(): void { this.session.request('volmeter.detach', [this.uid()]); }
  destroy(): void {
    const id = this.uid();
    this.removeFromCallbacks(id);
    this.session.request('volmeter.destroy', [id]);
  }

  private uid(): string { return this.session.resolveHandle(this.handle, 'volmeter'); }
}

export class VolmeterFactoryFacade {
  constructor(private readonly session: BridgeSession, private readonly callbacks: AudioCallbacksFacade) {}

  create(type: number): Volmeter {
    const value = this.session.request('volmeter.create', [Number(type) | 0]);
    const handle = audioHandle(this.session, 'volmeter', value);
    this.callbacks.add(handle.id);
    return new Volmeter(this.session, handle, id => this.callbacks.remove(id));
  }
}

export class AudioCallbacksFacade {
  private readonly meters = new Set<string>();
  private unsubscribe?: () => void;

  constructor(private readonly session: BridgeSession) {}

  add(id: string): void { this.meters.add(id); }
  remove(id: string): void { this.meters.delete(id); }

  RegisterVolmeterCallback(callback: (infos: VolmeterCallbackInfo[]) => void): boolean {
    if (typeof callback !== 'function') throw new TypeError('Function expected');
    const unsubscribe = this.session.subscribe('volmeter', value => callback(this.parse(value)));
    try {
      this.session.request('volmeter.subscribe');
    } catch (error) {
      unsubscribe();
      throw error;
    }
    this.unsubscribe?.();
    this.unsubscribe = unsubscribe;
    return true;
  }

  RemoveVolmeterCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.session.request('volmeter.unsubscribe');
  }

  private parse(value: BridgeValue): VolmeterCallbackInfo[] {
    if (!Array.isArray(value)) return invalidValue(this.session);
    const infos: VolmeterCallbackInfo[] = [];
    for (const item of value) {
      if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.sourceName !== 'string'
        || !this.isLevels(item.magnitude) || !this.isLevels(item.peak) || !this.isLevels(item.inputPeak)
        || item.magnitude.length !== item.peak.length || item.peak.length !== item.inputPeak.length) {
        return invalidValue(this.session);
      }
      if (this.meters.has(item.id)) {
        infos.push({ sourceName: item.sourceName, magnitude: [...item.magnitude],
          peak: [...item.peak], inputPeak: [...item.inputPeak] });
      }
    }
    return infos;
  }

  private isLevels(value: BridgeValue): value is number[] {
    return Array.isArray(value) && value.length <= 8 && value.every(level => typeof level === 'number');
  }
}

export function createAudioFacade(session: BridgeSession): {
  Fader: FaderFactoryFacade;
  FaderFactory: FaderFactoryFacade;
  Volmeter: VolmeterFactoryFacade;
  VolmeterFactory: VolmeterFactoryFacade;
  NodeObs: AudioCallbacksFacade;
} {
  const NodeObs = new AudioCallbacksFacade(session);
  const fader = new FaderFactoryFacade(session);
  const volmeter = new VolmeterFactoryFacade(session, NodeObs);
  return { Fader: fader, FaderFactory: fader, Volmeter: volmeter, VolmeterFactory: volmeter, NodeObs };
}
