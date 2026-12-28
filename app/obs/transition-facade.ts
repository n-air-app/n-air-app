import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';
import { Scene } from './scene-facade';
import { FilterSource, InputSource, resolveFilterSource, resolveInputSource, SourceSettings } from './source-facade';
import { getSourceProperties, SourceProperties } from './source-properties';

export type TransitionTarget = InputSource | Scene | Transition | FilterSource;

const transitionHandles = new WeakMap<Transition, BridgeHandle>();

function invalidValue(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned an invalid Transition value');
}

function isRecord(value: BridgeValue): value is SourceSettings {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function descriptor(session: BridgeSession, value: BridgeValue): BridgeHandle {
  if (!isRecord(value) || typeof value.kind !== 'string' || typeof value.id !== 'string' || !value.id) {
    return invalidValue(session);
  }
  if (!['input', 'scene', 'filter', 'transition'].includes(value.kind)) return invalidValue(session);
  return session.createHandle(value.kind, value.id);
}

export function resolveTransitionSource(session: BridgeSession, transition: Transition): string {
  const handle = transitionHandles.get(transition);
  if (!handle) throw new BridgeError('invalid_handle', 'Expected a bridge Transition wrapper');
  return session.resolveHandle(handle, 'transition');
}

export function wrapTransitionSource(session: BridgeSession, value: BridgeValue): Transition {
  const handle = descriptor(session, value);
  if (handle.kind !== 'transition') return invalidValue(session);
  return new Transition(session, handle);
}

function resolveTarget(session: BridgeSession, target: TransitionTarget): string {
  if (target instanceof Transition) return resolveTransitionSource(session, target);
  if (target instanceof FilterSource) return resolveFilterSource(session, target);
  // Scene.source borrows the same native UID; its getter verifies the scene handle first.
  return resolveInputSource(session, target instanceof Scene ? target.source : target);
}

function unsupported(member: string): never {
  throw new BridgeError('not_implemented', `Transition ${member} is not implemented by this bridge`);
}

/** OSN Transition has Source members, but is not an Input wrapper. */
export class Transition {
  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'transition');
    transitionHandles.set(this, handle);
  }

  get id(): string { return this.string('id'); }
  get type(): number { return this.number('type'); }
  get status(): number { return this.number('status'); }
  get outputFlags(): number { return this.number('outputFlags'); }
  get configurable(): boolean { return this.boolean('configurable'); }
  get name(): string { return this.string('name'); }
  set name(value: string) { this.setValue('name', value); }
  get flags(): number { return this.number('flags'); }
  set flags(value: number) { this.setValue('flags', value); }
  get muted(): boolean { return this.boolean('muted'); }
  set muted(value: boolean) { this.setValue('muted', value); }
  get enabled(): boolean { return this.boolean('enabled'); }
  set enabled(value: boolean) { this.setValue('enabled', value); }
  get settings(): SourceSettings { return this.getSettings('settings'); }
  get slowUncachedSettings(): SourceSettings { return this.getSettings('slowUncachedSettings'); }
  get properties(): SourceProperties | undefined { return getSourceProperties(this.session, this.handle); }

  update(settings: SourceSettings): void { this.sourceOperation('source.update', [settings]); }
  save(): void { this.sourceOperation('source.save'); }

  release(): void {
    // OSN Transition.release does not invalidate its UID: an output may still retain it.
    this.sourceOperation('source.release');
  }

  remove(): void {
    this.sourceOperation('source.remove');
    this.session.releaseHandle(this.handle);
  }

  getActiveSource(): InputSource | Scene | undefined {
    const value = this.session.request('transition.getActiveSource', [this.uid()]);
    // OSN's server reports an error after clear/before set rather than a missing wrapper.
    if (value === null) throw new BridgeError('invalid_reference', 'Transition has no active source');
    const handle = descriptor(this.session, value);
    if (handle.kind === 'input') return new InputSource(this.session, handle);
    if (handle.kind === 'scene') return new Scene(this.session, handle);
    // The fixed OSN client only wraps Input and Scene, regardless of the server's source type.
    return undefined;
  }

  clear(): void { this.sourceOperation('transition.clear'); }

  set(target: TransitionTarget): void {
    const id = this.uid();
    const value = this.session.request('transition.set', [id, resolveTarget(this.session, target)]);
    if (value !== null) invalidValue(this.session);
  }

  start(milliseconds: number, target: TransitionTarget): boolean {
    const id = this.uid();
    const value = this.session.request('transition.start', [id, milliseconds >>> 0, resolveTarget(this.session, target)]);
    // The native JS implementation returns a boolean, unlike module.d.ts's void declaration.
    return typeof value === 'boolean' ? value : invalidValue(this.session);
  }

  load(): never { return unsupported('load'); }
  callHandler(..._args: unknown[]): never { return unsupported('callHandler'); }
  sendMouseClick(..._args: unknown[]): never { return unsupported('sendMouseClick'); }
  sendMouseMove(..._args: unknown[]): never { return unsupported('sendMouseMove'); }
  sendMouseWheel(..._args: unknown[]): never { return unsupported('sendMouseWheel'); }
  sendFocus(..._args: unknown[]): never { return unsupported('sendFocus'); }
  sendKeyClick(..._args: unknown[]): never { return unsupported('sendKeyClick'); }

  private uid(): string { return this.session.resolveHandle(this.handle, 'transition'); }
  private get(property: string): BridgeValue { return this.session.request('source.get', [this.uid(), property]); }
  private setValue(property: string, value: BridgeValue): void {
    const result = this.session.request('source.set', [this.uid(), property, value]);
    if (result !== null) invalidValue(this.session);
  }
  private sourceOperation(operation: string, args: BridgeValue[] = []): void {
    const value = this.session.request(operation, [this.uid(), ...args]);
    if (value !== null) invalidValue(this.session);
  }
  private string(property: string): string {
    const value = this.get(property);
    return typeof value === 'string' ? value : invalidValue(this.session);
  }
  private number(property: string): number {
    const value = this.get(property);
    return typeof value === 'number' ? value : invalidValue(this.session);
  }
  private boolean(property: string): boolean {
    const value = this.get(property);
    return typeof value === 'boolean' ? value : invalidValue(this.session);
  }
  private getSettings(property: string): SourceSettings {
    const value = this.get(property);
    return isRecord(value) ? value : invalidValue(this.session);
  }
}

export class TransitionFactoryFacade {
  constructor(private readonly session: BridgeSession) {}

  types(): string[] {
    const value = this.session.request('transition.types');
    if (!Array.isArray(value) || !value.every(type => typeof type === 'string')) return invalidValue(this.session);
    return value as string[];
  }

  create(type: string, name: string, settings: SourceSettings = {}, _hotkeys?: SourceSettings): Transition | null {
    // Fixed OSN ignores the fourth JS argument even though the declaration accepts hotkeys.
    return this.wrap(this.session.request('transition.create', [type, name, settings]));
  }

  createPrivate(type: string, name: string, settings: SourceSettings = {}): Transition | null {
    return this.wrap(this.session.request('transition.createPrivate', [type, name, settings]));
  }

  fromName(name: string): Transition | null {
    return this.wrap(this.session.request('transition.fromName', [name]));
  }

  private wrap(value: BridgeValue): Transition | null {
    return value === null ? null : wrapTransitionSource(this.session, value);
  }
}

export function createTransitionFacade(session: BridgeSession): { TransitionFactory: TransitionFactoryFacade } {
  return { TransitionFactory: new TransitionFactoryFacade(session) };
}
