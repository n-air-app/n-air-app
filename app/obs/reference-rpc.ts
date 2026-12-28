import { randomUUID } from 'node:crypto';

import { markRaw, toRaw } from 'vue';

import { Fader, Volmeter } from './audio-facade';
import { BridgeError, BridgeSession } from './bridge-session';
import { Scene, SceneItem } from './scene-facade';
import { FilterSource, InputSource } from './source-facade';
import { SourceProperties, SourceProperty } from './source-properties';
import { Transition } from './transition-facade';
import { VideoContext } from './video-facade';

const classes = { InputSource, FilterSource, Scene, SceneItem, VideoContext, Fader, Volmeter,
  SourceProperties, SourceProperty, Transition };
const privateMembers = new Set(['constructor', 'uid', 'string', 'number', 'boolean', 'getSettings',
  'getVector', 'moveOrder', 'modify', 'get', 'set', 'getValue', 'setValue', 'sourceOperation',
  'uint32', 'invalidValue', 'expectNull', 'interact', 'mediaNumber', 'mediaControl', 'wrap', 'parse', 'isLevels']);
const marker = 'NAIR_BRIDGE_REFERENCE_V1';

interface Members { methods: string[]; readable: string[]; writable: string[]; }
interface Reference extends Members { _type: typeof marker; epoch: string; id: string; kind: string; }
export interface ReferenceRequest {
  operation: 'root' | 'get' | 'set' | 'call';
  epoch?: string;
  id?: string;
  member?: string;
  args?: unknown[];
}
export type ReferenceReply = { ok: true; value: unknown } | { ok: false; error: { code: string; message: string } };
export interface ReferenceCodec { encode(value: unknown): any; decode(value: unknown): any; }

function isReference(value: any): value is Reference { return value?._type === marker; }
function mapValue(value: any, replace: (value: any) => any, seen = new WeakMap<object, any>()): any {
  value = toRaw(value);
  const replacement = replace(value);
  if (replacement !== value) return replacement;
  if (!value || typeof value !== 'object') {
    if (typeof value === 'function') throw new BridgeError('not_implemented', 'Callbacks cannot cross bridge reference RPC');
    return value;
  }
  if (value._isHelper === true) return value;
  if (value instanceof Date || value instanceof RegExp || value instanceof ArrayBuffer
    || ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const result: any = Array.isArray(value) ? [] : {};
  seen.set(value, result);
  for (const key of Object.keys(value)) {
    Object.defineProperty(result, key, { value: mapValue(value[key], replace, seen), enumerable: true,
      configurable: true, writable: true });
  }
  return result;
}

function members(object: object, kind: string): Members {
  const result: Members = { methods: [], readable: [], writable: [] };
  const wrapper = Object.hasOwn(classes, kind);
  // Only prototype public members of wrappers are exported, never their session/handle fields.
  const descriptors = Object.getOwnPropertyDescriptors(wrapper ? Object.getPrototypeOf(object) : object);
  for (const [name, descriptor] of Object.entries(descriptors)) {
    if (name === 'constructor' || (wrapper && privateMembers.has(name)
      && !((kind === 'SourceProperties' && name === 'get') || (kind === 'Transition' && name === 'set')))) continue;
    if (typeof descriptor.value === 'function') result.methods.push(name);
    else {
      if (descriptor.get || Object.hasOwn(descriptor, 'value')) result.readable.push(name);
      if (descriptor.set || descriptor.writable) result.writable.push(name);
    }
  }
  // Factory facades also have public prototype methods, but private session fields must stay hidden.
  if (!wrapper && Object.getPrototypeOf(object) !== Object.prototype) {
    result.readable = result.readable.filter(name => name === 'video' || name === 'legacySettings');
    result.writable = result.writable.filter(name => name === 'video' || name === 'legacySettings');
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(object)))) {
      if (privateMembers.has(name)) continue;
      if (typeof descriptor.value === 'function') result.methods.push(name);
      if (descriptor.get) result.readable.push(name);
      if (descriptor.set) result.writable.push(name);
    }
  }
  return result;
}

/** One registry in the main renderer; references never create a backend or expose native handles. */
export class MainBridgeReferenceRpc implements ReferenceCodec {
  private facade?: object;
  private epoch = '';
  private nextId = 0;
  private objects = new Map<string, { object: any; reference: Reference }>();
  private references = new WeakMap<object, Reference>();

  constructor(private readonly getFacade: () => object) {}

  private refresh(): void {
    const facade = this.getFacade();
    if (facade === this.facade) return;
    this.facade = facade;
    this.epoch = randomUUID();
    this.objects.clear();
    this.register(facade, 'Facade');
    for (const [name, value] of Object.entries(facade)) {
      if (value && typeof value === 'object' && (name === 'NodeObs' || name.endsWith('Factory')
        || ['Input', 'Filter', 'Scene', 'Transition', 'Video', 'Fader', 'Volmeter', 'Global'].includes(name))) {
        this.register(value, name);
      }
    }
  }

  private register(object: object, kind: string): Reference {
    const previous = this.references.get(object);
    if (previous?.epoch === this.epoch) return previous;
    if (this.nextId % 128 === 0 || this.objects.size >= 10000) {
      for (const [id, entry] of this.objects) {
        if (!this.isLive(entry.object, entry.reference.kind)) this.objects.delete(id);
      }
    }
    if (this.objects.size >= 10000) throw new BridgeError('reference_limit', 'Bridge reference registry is full');
    if (!this.isLive(object, kind)) throw new BridgeError('invalid_handle', 'Stale bridge wrapper');
    const reference: Reference = { _type: marker, epoch: this.epoch, id: String(++this.nextId), kind,
      ...members(object, kind) };
    this.references.set(object, reference);
    this.objects.set(reference.id, { object, reference });
    return reference;
  }

  private isLive(object: any, kind: string): boolean {
    if (!object) return false;
    const constructor = Object.hasOwn(classes, kind) ? classes[kind as keyof typeof classes] : undefined;
    if (!constructor || !(object instanceof constructor)) return true;
    const wrapper: any = object;
    return wrapper.session instanceof BridgeSession && wrapper.session.hasHandle(wrapper.handle);
  }

  encode(value: unknown): any {
    return mapValue(value, item => {
      if (!item || typeof item !== 'object') return item;
      const known = this.references.get(item);
      if (known) {
        this.refresh();
        if (known.epoch !== this.epoch || !this.objects.has(known.id) || !this.isLive(item, known.kind)) {
          throw new BridgeError('invalid_handle', 'Stale bridge wrapper');
        }
        return known;
      }
      for (const [kind, constructor] of Object.entries(classes)) {
        if (item instanceof constructor) { this.refresh(); return this.register(item, kind); }
      }
      return item;
    });
  }

  decode(value: unknown): any {
    return mapValue(value, item => {
      if (!isReference(item)) return item;
      this.refresh();
      return this.resolve(item.epoch, item.id).object;
    });
  }

  private resolve(epoch?: string, id?: string) {
    const entry = id && this.objects.get(id);
    const object = entry && entry.object;
    if (epoch !== this.epoch || !entry || !this.isLive(object, entry.reference.kind)) {
      if (entry && epoch === this.epoch) this.objects.delete(entry.reference.id);
      throw new BridgeError('invalid_handle', 'Foreign or stale bridge reference');
    }
    return { object: object as any, reference: entry.reference };
  }

  execute(request: ReferenceRequest): ReferenceReply {
    try {
      this.refresh();
      if (request.operation === 'root') return { ok: true, value: this.encode(this.facade) };
      const { object, reference } = this.resolve(request.epoch, request.id);
      const member = request.member!;
      if (reference.kind === 'NodeObs' && ['SetWorkingDirectory', 'OBS_API_initAPI',
        'InitShutdownSequence', 'OBS_API_destroyOBS_API'].includes(member)) {
        throw new BridgeError('invalid_owner', 'Only the main renderer may control the backend lifecycle');
      }
      let value: unknown;
      if (request.operation === 'get' && reference.readable.includes(member)) value = object[member];
      else if (request.operation === 'set' && reference.writable.includes(member)) {
        object[member] = this.decode(request.args?.[0]);
      } else if (request.operation === 'call' && reference.methods.includes(member)) {
        value = object[member](...this.decode(request.args ?? []));
        if (!this.isLive(object, reference.kind)) {
          this.objects.delete(reference.id);
        }
      } else throw new BridgeError('invalid_request', 'Bridge member is not exposed');
      return { ok: true, value: this.encode(value) };
    } catch (error) {
      return { ok: false, error: { code: error instanceof BridgeError ? error.code : 'internal_error',
        message: error instanceof Error ? error.message : String(error) } };
    }
  }
}

export class ChildBridgeReferenceRpc implements ReferenceCodec {
  private proxies = new Map<string, WeakRef<object>>();
  private references = new WeakMap<object, Reference>();

  constructor(private readonly send: (request: ReferenceRequest) => ReferenceReply) {}

  root(): any { return this.request({ operation: 'root' }); }

  private request(request: ReferenceRequest): any {
    const reply = this.send(request);
    if (!reply || typeof reply.ok !== 'boolean') throw new BridgeError('invalid_reply', 'Bridge RPC owner unavailable');
    if (!reply.ok) throw new BridgeError(reply.error.code, reply.error.message);
    return this.decode(reply.value);
  }

  encode(value: unknown): any {
    return mapValue(value, item => this.references.get(item) ?? item);
  }

  decode(value: unknown): any {
    return mapValue(value, item => {
      if (!isReference(item)) return item;
      if (typeof item.epoch !== 'string' || typeof item.id !== 'string'
        || !['methods', 'readable', 'writable'].every(key => Array.isArray(item[key as keyof Members])
          && (item[key as keyof Members] as unknown[]).every(name => typeof name === 'string'))) {
        throw new BridgeError('invalid_reply', 'Malformed bridge reference');
      }
      const key = `${item.epoch}:${item.id}`;
      const previous = this.proxies.get(key)?.deref();
      if (previous) return previous;
      if (this.proxies.size >= 10000) {
        for (const [id, proxy] of this.proxies) {
          if (!proxy.deref() || !id.startsWith(`${item.epoch}:`)) this.proxies.delete(id);
        }
      }
      // RPC getters must only run on explicit API access, not Vue's deep traversal.
      const target: any = markRaw({});
      const request = (operation: ReferenceRequest['operation'], member: string, args?: unknown[]) =>
        this.request({ operation, member, args: this.encode(args), epoch: item.epoch, id: item.id });
      for (const name of item.methods) {
        Object.defineProperty(target, name, { value: (...args: unknown[]) => request('call', name, args) });
      }
      for (const name of new Set([...item.readable, ...item.writable])) {
        Object.defineProperty(target, name, { enumerable: true,
          get: item.readable.includes(name) ? () => request('get', name) : undefined,
          set: item.writable.includes(name) ? value => { request('set', name, [value]); } : undefined });
      }
      this.proxies.set(key, new WeakRef(target));
      this.references.set(target, item);
      return target;
    });
  }
}

let codec: ReferenceCodec | undefined;
/** Installed only by the explicitly selected bridge product loader. OSN remains untouched. */
export function installBridgeReferenceCodec(value?: ReferenceCodec): void { codec = value; }
export function encodeBridgeReferences<T>(value: T): T { return codec ? codec.encode(value) : value; }
export function decodeBridgeReferences<T>(value: T): T { return codec ? codec.decode(value) : value; }
