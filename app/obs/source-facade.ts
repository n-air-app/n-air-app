import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';
import { openSourceAudioCapture } from './source-audio';
import { getSourceProperties, SourceProperties } from './source-properties';

export type SourceSettings = { [key: string]: BridgeValue };
export interface SourceMouseEvent {
  modifiers: number;
  x: number;
  y: number;
}
export interface SourceKeyEvent {
  modifiers: number;
  text: string;
  nativeModifiers: number;
  nativeScancode: number;
  nativeVkey: number;
}

function mouseEvent(event: SourceMouseEvent): SourceSettings {
  return { modifiers: Number(event.modifiers) >>> 0, x: Number(event.x) | 0, y: Number(event.y) | 0 };
}

export interface SourceTimeSpec {
  readonly sec: number;
  readonly nsec: number;
}

function unsupported(member: string): never {
  throw new BridgeError('not_implemented', `Source/Input ${member} is not implemented by this bridge`);
}

function isSettings(value: BridgeValue): value is SourceSettings {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function settingsSnapshot(session: BridgeSession, value: BridgeValue): SourceSettings {
  if (!isSettings(value)) return invalidValue(session);
  // Never lend transport-owned mutable data to callers, even without a getter cache.
  return JSON.parse(JSON.stringify(value));
}

function invalidValue(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned an invalid Source/Input value');
}

const inputHandles = new WeakMap<InputSource, { session: BridgeSession; handle: BridgeHandle }>();
const filterHandles = new WeakMap<FilterSource, BridgeHandle>();

export function resolveFilterSource(session: BridgeSession, filter: FilterSource): string {
  const handle = filterHandles.get(filter);
  if (!handle) throw new BridgeError('invalid_handle', 'Expected a bridge FilterSource wrapper');
  return session.resolveHandle(handle, 'filter');
}

function wrapFilter(session: BridgeSession, value: BridgeValue): FilterSource {
  if (!isSettings(value) || value.kind !== 'filter' || typeof value.id !== 'string' || !value.id) {
    return invalidValue(session);
  }
  return new FilterSource(session, session.createHandle('filter', value.id));
}

/** Filter wrappers share Source operations, but are never valid Input handles. */
export class FilterSource {
  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'filter');
    filterHandles.set(this, handle);
  }

  get id(): string { return this.string('id'); }
  get type(): number { return this.number('type'); }
  get status(): number { return this.number('status'); }
  get outputFlags(): number { return this.number('outputFlags'); }
  get configurable(): boolean { return this.boolean('configurable'); }
  get name(): string { return this.string('name'); }
  set name(value: string) { this.set('name', value); }
  get flags(): number { return this.number('flags'); }
  set flags(value: number) { this.set('flags', value); }
  get muted(): boolean { return this.boolean('muted'); }
  set muted(value: boolean) { this.set('muted', value); }
  get enabled(): boolean { return this.boolean('enabled'); }
  set enabled(value: boolean) { this.set('enabled', value); }
  get settings(): SourceSettings { return this.getSettings('settings'); }
  get slowUncachedSettings(): SourceSettings { return this.getSettings('slowUncachedSettings'); }

  update(settings: SourceSettings): void {
    this.session.request('source.update', [this.uid(), settings]);
  }

  save(): void {
    this.session.request('source.save', [this.uid()]);
  }

  remove(): void {
    this.session.request('source.remove', [this.uid()]);
    // Unlike Input.remove, OSN Filter.remove invalidates this wrapper's source ID.
    this.session.releaseHandle(this.handle);
  }

  release(): void {
    // OSN keeps the UID usable while a parent or another native reference retains the filter.
    this.session.request('source.release', [this.uid()]);
  }

  get properties(): SourceProperties | undefined { return getSourceProperties(this.session, this.handle); }
  load(): never { return unsupported('Filter.load'); }
  callHandler(..._args: unknown[]): never { return unsupported('Filter.callHandler'); }
  sendMouseClick(..._args: unknown[]): never { return unsupported('Filter.sendMouseClick'); }
  sendMouseMove(..._args: unknown[]): never { return unsupported('Filter.sendMouseMove'); }
  sendMouseWheel(..._args: unknown[]): never { return unsupported('Filter.sendMouseWheel'); }
  sendFocus(..._args: unknown[]): never { return unsupported('Filter.sendFocus'); }
  sendKeyClick(..._args: unknown[]): never { return unsupported('Filter.sendKeyClick'); }

  private uid(): string { return this.session.resolveHandle(this.handle, 'filter'); }
  private get(property: string): BridgeValue {
    // Source callbacks report dimensions/flags, not settings, rename or destruction.
    // Local writes and renderer RPC therefore cannot safely invalidate a getter cache.
    return this.session.request('source.get', [this.uid(), property]);
  }
  private set(property: string, value: BridgeValue): void {
    this.session.request('source.set', [this.uid(), property, value]);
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
    return settingsSnapshot(this.session, this.get(property));
  }
}

export class FilterFactoryFacade {
  constructor(private readonly session: BridgeSession) {}

  types(): string[] {
    const value = this.session.request('filter.types');
    if (!Array.isArray(value) || !value.every(type => typeof type === 'string')) {
      return invalidValue(this.session);
    }
    return value as string[];
  }

  create(type: string, name: string, settings: SourceSettings = {}): FilterSource | null {
    const value = this.session.request('filter.create', [type, name, settings]);
    return value === null ? null : wrapFilter(this.session, value);
  }
}

export function resolveInputSource(session: BridgeSession, source: InputSource): string {
  const entry = inputHandles.get(source);
  if (!entry) throw new BridgeError('invalid_handle', 'Expected a bridge InputSource wrapper');
  return session.resolveHandle(entry.handle, 'input');
}

// Not a facade member: child reference proxies cannot call this or supply a local wrapper.
export function openInputAudioCapture(source: object) {
  const entry = inputHandles.get(source as InputSource);
  if (!entry) throw new BridgeError('invalid_owner', 'Audio capture requires a local OBS input');
  return openSourceAudioCapture(entry.session, entry.session.resolveHandle(entry.handle, 'input'));
}

/** Core Input, filter, properties and media API; interaction APIs are unsupported. */
export class InputSource {
  private released = false;

  constructor(
    private readonly session: BridgeSession,
    private readonly handle: BridgeHandle,
  ) {
    session.resolveHandle(handle, 'input');
    inputHandles.set(this, { session, handle });
  }

  get id(): string { return this.string('id'); }
  get type(): number { return this.number('type'); }
  get status(): number { return this.number('status'); }
  get outputFlags(): number { return this.number('outputFlags'); }
  get configurable(): boolean { return this.boolean('configurable'); }
  get active(): boolean { return this.boolean('active'); }
  get showing(): boolean { return this.boolean('showing'); }
  get width(): number { return this.number('width'); }
  get height(): number { return this.number('height'); }
  get name(): string { return this.string('name'); }
  set name(value: string) { this.set('name', value); }
  get flags(): number { return this.number('flags'); }
  set flags(value: number) { this.set('flags', value); }
  get muted(): boolean { return this.boolean('muted'); }
  set muted(value: boolean) { this.set('muted', value); }
  get enabled(): boolean { return this.boolean('enabled'); }
  set enabled(value: boolean) { this.set('enabled', value); }
  get volume(): number { return this.number('volume'); }
  set volume(value: number) { this.set('volume', value); }
  get audioMixers(): number { return this.number('audioMixers'); }
  set audioMixers(value: number) { this.set('audioMixers', value); }
  get monitoringType(): number { return this.number('monitoringType'); }
  set monitoringType(value: number) { this.set('monitoringType', value); }
  get deinterlaceFieldOrder(): number { return this.number('deinterlaceFieldOrder'); }
  set deinterlaceFieldOrder(value: number) { this.set('deinterlaceFieldOrder', value); }
  get deinterlaceMode(): number { return this.number('deinterlaceMode'); }
  set deinterlaceMode(value: number) { this.set('deinterlaceMode', value); }
  get syncOffset(): SourceTimeSpec {
    const value = this.get('syncOffset');
    if (!isSettings(value) || typeof value.sec !== 'number' || typeof value.nsec !== 'number') {
      return invalidValue(this.session);
    }
    return { sec: value.sec, nsec: value.nsec };
  }
  set syncOffset(value: SourceTimeSpec) { this.set('syncOffset', { sec: value.sec, nsec: value.nsec }); }
  get settings(): SourceSettings { return this.getSettings('settings'); }
  get slowUncachedSettings(): SourceSettings { return this.getSettings('slowUncachedSettings'); }

  update(settings: SourceSettings): void {
    this.session.request('source.update', [this.uid(), settings]);
  }

  save(): void {
    this.session.request('source.save', [this.uid()]);
  }

  remove(): void {
    // OBS remove signals other holders; it does not release this wrapper's reference.
    this.session.request('source.remove', [this.uid()]);
  }

  release(): void {
    if (this.released) return;
    const id = this.uid();
    // OSN Input.release removes the source even for wrappers returned by fromName.
    this.session.request('source.release', [id]);
    this.session.releaseHandle(this.handle);
    this.released = true;
  }

  get filters(): FilterSource[] {
    const value = this.session.request('source.filters', [this.uid()]);
    if (!Array.isArray(value)) return invalidValue(this.session);
    return value.map(filter => wrapFilter(this.session, filter));
  }

  findFilter(name: string): FilterSource | undefined {
    const value = this.session.request('source.findFilter', [this.uid(), name]);
    return value === null ? undefined : wrapFilter(this.session, value);
  }

  addFilter(filter: FilterSource): void {
    this.session.request('source.addFilter', [this.uid(), resolveFilterSource(this.session, filter)]);
  }

  removeFilter(filter: FilterSource): void {
    this.session.request('source.removeFilter', [this.uid(), resolveFilterSource(this.session, filter)]);
  }

  setFilterOrder(filter: FilterSource, movement: number): void {
    const args = [this.uid(), resolveFilterSource(this.session, filter)];
    if (!Number.isInteger(movement) || movement < 0 || movement > 3) {
      throw new BridgeError('invalid_request', 'Filter order movement must be Up, Down, Top or Bottom (0–3)');
    }
    this.session.request('source.setFilterOrder', [...args, movement]);
  }

  get properties(): SourceProperties | undefined { return getSourceProperties(this.session, this.handle); }
  duplicate(..._args: unknown[]): never { return unsupported('duplicate'); }
  copyFilters(..._args: unknown[]): never { return unsupported('copyFilters'); }
  sendMessage(..._args: unknown[]): never { return unsupported('sendMessage'); }
  load(): void { this.interact('load'); }
  callHandler(..._args: unknown[]): never { return unsupported('callHandler'); }
  sendMouseClick(event: SourceMouseEvent, type: number, mouseUp: boolean, clickCount: number): void {
    this.interact('mouseClick', [mouseEvent(event), Number(type) >>> 0, Boolean(mouseUp), Number(clickCount) >>> 0]);
  }
  sendMouseMove(event: SourceMouseEvent, mouseLeave: boolean): void {
    this.interact('mouseMove', [mouseEvent(event), Boolean(mouseLeave)]);
  }
  sendMouseWheel(event: SourceMouseEvent, xDelta: number, yDelta: number): void {
    this.interact('mouseWheel', [mouseEvent(event), Number(xDelta) | 0, Number(yDelta) | 0]);
  }
  sendFocus(focus: boolean): void { this.interact('focus', [Boolean(focus)]); }
  sendKeyClick(event: SourceKeyEvent, keyUp: boolean): void {
    this.interact('keyClick', [{
      modifiers: Number(event.modifiers) >>> 0,
      text: String(event.text),
      nativeModifiers: Number(event.nativeModifiers) >>> 0,
      nativeScancode: Number(event.nativeScancode) >>> 0,
      nativeVkey: Number(event.nativeVkey) >>> 0,
    }, Boolean(keyUp)]);
  }

  private interact(action: string, args: BridgeValue[] = []): void {
    const value = this.session.request('source.interact', [this.uid(), action, ...args]);
    if (value !== null) invalidValue(this.session);
  }
  get seek(): number { return this.mediaNumber('time'); }
  set seek(value: number) {
    const id = this.uid();
    // OSN truncates milliseconds toward zero; the JSON bridge requires a lossless integer.
    const milliseconds = Math.trunc(Number(value));
    if (!Number.isSafeInteger(milliseconds)) {
      throw new BridgeError('invalid_request', 'Media seek must truncate to a safe integer');
    }
    // libobs schedules the seek asynchronously; the response is only the current clock.
    const actualTime = this.session.request('source.mediaSetTime', [id, milliseconds]);
    if (typeof actualTime !== 'number') invalidValue(this.session);
  }
  getDuration(): number { return this.mediaNumber('duration'); }
  getMediaState(): number { return this.mediaNumber('state'); }
  play(): void { this.mediaControl('play'); }
  pause(): void { this.mediaControl('pause'); }
  restart(): void { this.mediaControl('restart'); }
  stop(): void { this.mediaControl('stop'); }

  private mediaNumber(property: 'duration' | 'time' | 'state'): number {
    const value = this.session.request('source.mediaGet', [this.uid(), property]);
    return typeof value === 'number' ? value : invalidValue(this.session);
  }

  private mediaControl(action: 'play' | 'pause' | 'restart' | 'stop'): void {
    const value = this.session.request('source.mediaControl', [this.uid(), action]);
    if (value !== null) invalidValue(this.session);
  }

  private uid(): string {
    return this.session.resolveHandle(this.handle, 'input');
  }

  private get(property: string): BridgeValue {
    // Native plugins and other renderers can change a source without a source callback.
    // Keep every read authoritative, including reads before queued callbacks run.
    return this.session.request('source.get', [this.uid(), property]);
  }

  private set(property: string, value: BridgeValue): void {
    this.session.request('source.set', [this.uid(), property, value]);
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
    return settingsSnapshot(this.session, this.get(property));
  }
}

export class InputFactoryFacade {
  constructor(private readonly session: BridgeSession) {}

  types(): string[] {
    const value = this.session.request('source.types');
    if (!Array.isArray(value) || !value.every(type => typeof type === 'string')) {
      return invalidValue(this.session);
    }
    return value as string[];
  }

  create(type: string, name: string, settings: SourceSettings = {}, hotkeys?: SourceSettings): InputSource | null {
    return this.wrap(this.session.request('source.create', [type, name, settings, ...(hotkeys === undefined ? [] : [hotkeys])]));
  }

  fromName(name: string): InputSource | null {
    return this.wrap(this.session.request('source.fromName', [name]), true);
  }

  createPrivate(type: string, name: string, settings: SourceSettings = {}): InputSource | null {
    return this.wrap(this.session.request('source.createPrivate', [type, name, settings]));
  }
  getPublicSources(): never { return unsupported('getPublicSources'); }

  private wrap(value: BridgeValue, lookup = false): InputSource | null {
    if (value === null) return null;
    // OSN Input.fromName wraps any named source, including scenes and transitions.
    const kinds = lookup ? ['input', 'scene', 'transition', 'filter'] : ['input'];
    if (!isSettings(value) || !kinds.includes(String(value.kind)) || typeof value.id !== 'string' || !value.id) {
      return invalidValue(this.session);
    }
    // OSN creates a distinct JS wrapper for every lookup, even for the same native source.
    return new InputSource(this.session, this.session.createHandle('input', value.id));
  }
}

export interface SourceCallbackInfo {
  name: string;
  width: number;
  height: number;
  flags: number;
}

export class SourceCallbacksFacade {
  private generation = 0;
  private unsubscribe?: () => void;

  constructor(private readonly session: BridgeSession) {}

  RegisterSourceCallback(callback: (infos: SourceCallbackInfo[]) => void): boolean {
    if (typeof callback !== 'function') throw new TypeError('Function expected');
    const generation = String(++this.generation);
    const unsubscribe = this.session.subscribe('source', value => {
      if (!isSettings(value) || typeof value.generation !== 'string' || !Array.isArray(value.sources)) {
        return invalidValue(this.session);
      }
      if (value.generation !== generation) return;
      const infos = value.sources.map(info => {
        if (!isSettings(info) || typeof info.name !== 'string' ||
            !['width', 'height', 'flags'].every(key => typeof info[key] === 'number' &&
              Number.isInteger(info[key]) && Number(info[key]) >= 0 && Number(info[key]) <= 0xffffffff)) {
          return invalidValue(this.session);
        }
        return { name: info.name, width: Number(info.width), height: Number(info.height), flags: Number(info.flags) };
      });
      if (infos.length) callback(infos);
    });
    try {
      if (this.session.request('source.subscribe', [generation]) !== true) invalidValue(this.session);
    } catch (error) {
      unsubscribe();
      throw error;
    }
    this.unsubscribe?.();
    this.unsubscribe = unsubscribe;
    return true;
  }

  RemoveSourceCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (!this.session.isClosed && this.session.request('source.unsubscribe') !== null) invalidValue(this.session);
  }
}

export function createSourceFacade(session: BridgeSession): {
  InputFactory: InputFactoryFacade;
  FilterFactory: FilterFactoryFacade;
} {
  return { InputFactory: new InputFactoryFacade(session), FilterFactory: new FilterFactoryFacade(session) };
}
