import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';

type RecordValue = { [key: string]: BridgeValue };

export interface SourcePropertyDescriptor extends RecordValue {
  name: string;
  description: string;
  longDescription: string;
  enabled: boolean;
  visible: boolean;
  type: number;
  details: RecordValue;
}

function record(value: BridgeValue): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone<T extends BridgeValue>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function invalid(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned invalid source properties');
}

function validDescriptor(value: BridgeValue): value is SourcePropertyDescriptor {
  if (!record(value) || typeof value.name !== 'string' || typeof value.description !== 'string'
    || typeof value.longDescription !== 'string' || typeof value.enabled !== 'boolean'
    || typeof value.visible !== 'boolean' || !record(value.details)) return false;
  const details = value.details;
  const numeric = (...keys: string[]) => keys.every(key => typeof details[key] === 'number');
  const path = () => numeric('type') && typeof details.filter === 'string'
    && typeof details.defaultPath === 'string';
  switch (value.type) {
    case 0: case 8: case 14: return !Object.hasOwn(value, 'value');
    case 1: return typeof value.value === 'boolean';
    case 2: case 3: return typeof value.value === 'number' && numeric('type', 'min', 'max', 'step');
    case 4: return typeof value.value === 'string' && numeric('type', 'infoType');
    case 5: return typeof value.value === 'string' && path();
    case 6: {
      const formatType = ['undefined', 'number', 'number', 'string', 'boolean'][details.format as number];
      return numeric('type', 'format') && formatType !== undefined && details.format !== 0
        && typeof value.value === formatType && Array.isArray(details.items)
        && details.items.every(item => record(item) && typeof item.name === 'string'
          && typeof item.enabled === 'boolean' && typeof item.value === formatType);
    }
    case 7: return typeof value.value === 'number';
    case 9: {
      const font = value.value;
      return record(font) && ['face', 'style', 'path'].every(key => typeof font[key] === 'string')
        && typeof font.size === 'number' && typeof font.flags === 'number';
    }
    case 10: return path() && Array.isArray(value.value)
      && value.value.every(item => record(item) && typeof item.value === 'string');
    default: return false;
  }
}

/** Wire snapshots are already OSN-shaped: groups flattened, color-alpha -> color, frame-rate -> list. */
export function getSourceProperties(session: BridgeSession, handle: BridgeHandle): SourceProperties | undefined {
  const uid = session.resolveHandle(handle, handle.kind);
  // Enumeration can run plugin callbacks and update native settings. Lists/devices are
  // dynamic without a source event, so do not reuse descriptors across getter calls.
  const value = session.request('source.properties', [uid]);
  if (value === null) return undefined;
  if (!Array.isArray(value) || !value.every(validDescriptor)) return invalid(session);
  // OSN Properties stores the source UID, independently of the originating JS Source wrapper.
  return new SourceProperties(session, session.createHandle(handle.kind, uid), clone(value));
}

export class SourceProperties {
  constructor(
    private readonly session: BridgeSession,
    private readonly handle: BridgeHandle,
    private readonly entries: readonly SourcePropertyDescriptor[],
  ) {}

  // OSN registers no status accessor, despite the declaration in module.ts.
  get status(): undefined { return undefined; }
  count(): number { return this.entries.length; }
  first(): SourceProperty | undefined { return this.at(0); }
  last(): SourceProperty | undefined { return this.at(this.entries.length - 1); }
  get(name: string): SourceProperty | undefined {
    return this.at(this.entries.findIndex(entry => entry.name === String(name)));
  }
  at(index: number): SourceProperty | undefined {
    const entry = this.entries[index];
    return entry ? new SourceProperty(this.session, this.handle, this, index, entry) : undefined;
  }
}

export class SourceProperty {
  constructor(
    private readonly session: BridgeSession,
    private readonly handle: BridgeHandle,
    private readonly parent: SourceProperties,
    private readonly index: number,
    private readonly entry: SourcePropertyDescriptor,
  ) {}

  get status(): undefined { return undefined; }
  get name(): string { return this.entry.name; }
  get description(): string { return this.entry.description; }
  get longDescription(): string { return this.entry.longDescription; }
  get enabled(): boolean { return this.entry.enabled; }
  get visible(): boolean { return this.entry.visible; }
  get type(): number { return this.entry.type; }
  get value(): BridgeValue | undefined {
    return Object.hasOwn(this.entry, 'value') ? clone(this.entry.value) : undefined;
  }
  get details(): RecordValue { return clone(this.entry.details); }
  next(): SourceProperty | undefined { return this.parent.at(this.index + 1); }
  is_first(): boolean { return this.index === 0; }
  // OSN compares reverse_iterator(find(index)) with rbegin(), never equal for a valid entry.
  is_last(): boolean { return false; }
  previous(): never {
    throw new BridgeError('not_implemented', 'OSN Property.previous constructs an invalid parent; unsupported');
  }

  modified(settings: RecordValue): boolean {
    if (!record(settings)) throw new BridgeError('invalid_request', 'Property.modified requires settings');
    return this.modify(settings);
  }

  buttonClicked(..._args: unknown[]): boolean {
    const uid = this.session.resolveHandle(this.handle, this.handle.kind);
    const value = this.session.request('source.propertyClicked', [uid, this.name]);
    if (typeof value !== 'boolean') return invalid(this.session);
    // OSN ignores the clicked callback's result and tolerates a failed follow-up Modified call.
    try {
      this.modify(null);
    } catch (error) {
      if (!(error instanceof BridgeError) || error.code === 'invalid_reply' || error.code === 'session_closed') throw error;
    }
    return true;
  }

  private modify(settings: RecordValue | null): boolean {
    const uid = this.session.resolveHandle(this.handle, this.handle.kind);
    const value = this.session.request('source.propertyModified', [uid, this.name, settings]);
    return typeof value === 'boolean' ? value : invalid(this.session);
  }
}
