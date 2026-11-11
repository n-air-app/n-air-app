import { BridgeError, BridgeHandle, BridgeSession, BridgeValue } from './bridge-session';
import { ESceneDupType } from './compatibility-values';
import { InputSource, resolveInputSource, SourceSettings } from './source-facade';
import { resolveVideoContext, VideoContext } from './video-facade';

export interface SceneItemInfo {
  name?: string;
  scaleX: number;
  scaleY: number;
  visible: boolean;
  x: number;
  y: number;
  rotation: number;
  crop: SceneCrop;
  streamVisible: boolean;
  recordingVisible: boolean;
  scaleFilter: number;
  blendingMode: number;
  blendingMethod?: number;
}

export interface SceneVector { x: number; y: number; }
export interface SceneCrop { left: number; top: number; right: number; bottom: number; }
export interface SceneTransform {
  pos: SceneVector;
  rot: number;
  scale: SceneVector;
  alignment: number;
  boundsType: number;
  boundsAlignment: number;
  bounds: SceneVector;
}

function unsupported(member: string): never {
  throw new BridgeError('not_implemented', `Scene/SceneItem ${member} is not implemented by this bridge`);
}

function invalidValue(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned an invalid Scene/SceneItem value');
}

function isRecord(value: BridgeValue): value is { [key: string]: BridgeValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function descriptor(session: BridgeSession, value: BridgeValue, kind: string): BridgeHandle {
  if (!isRecord(value) || value.kind !== kind || typeof value.id !== 'string' || !value.id) {
    return invalidValue(session);
  }
  return session.createHandle(kind, value.id);
}

function vector(value: BridgeValue): value is BridgeValue & SceneVector {
  return isRecord(value) && typeof value.x === 'number' && typeof value.y === 'number';
}

function wrapScene(session: BridgeSession, value: BridgeValue): Scene {
  return new Scene(session, descriptor(session, value, 'scene'));
}

function wrapItem(session: BridgeSession, value: BridgeValue): SceneItem {
  return new SceneItem(session, descriptor(session, value, 'sceneItem'));
}

/** Synchronous core only. Native identities stay opaque and are not OBS item IDs. */
export class SceneItem {
  private removed = false;

  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'sceneItem');
  }

  get source(): InputSource {
    const value = this.get('source');
    if (!isRecord(value) || !['input', 'scene'].includes(value.kind as string)
      || typeof value.id !== 'string' || !value.id) return invalidValue(this.session);
    return new InputSource(this.session, this.session.createHandle('input', value.id));
  }
  get scene(): Scene { return wrapScene(this.session, this.get('scene')); }
  get id(): number { return this.number('id'); }
  get visible(): boolean { return this.boolean('visible'); }
  set visible(value: boolean) { this.set('visible', value); }
  get selected(): boolean { return this.boolean('selected'); }
  set selected(value: boolean) { this.set('selected', value); }
  get position(): SceneVector { return this.getVector('position'); }
  set position(value: SceneVector) { this.set('position', { x: value.x, y: value.y }); }
  get scale(): SceneVector { return this.getVector('scale'); }
  set scale(value: SceneVector) { this.set('scale', { x: value.x, y: value.y }); }
  get bounds(): SceneVector { return this.getVector('bounds'); }
  set bounds(value: SceneVector) { this.set('bounds', { x: value.x, y: value.y }); }
  get rotation(): number { return this.number('rotation'); }
  set rotation(value: number) { this.set('rotation', value); }
  get alignment(): number { return this.number('alignment'); }
  set alignment(value: number) { this.set('alignment', value); }
  get boundsAlignment(): number { return this.number('boundsAlignment'); }
  set boundsAlignment(value: number) { this.set('boundsAlignment', value); }
  get boundsType(): number { return this.number('boundsType'); }
  set boundsType(value: number) { this.set('boundsType', value); }
  get scaleFilter(): number { return this.number('scaleFilter'); }
  set scaleFilter(value: number) { this.set('scaleFilter', value); }
  get blendingMethod(): number { return this.number('blendingMethod'); }
  set blendingMethod(value: number) { this.set('blendingMethod', value); }
  get blendingMode(): number { return this.number('blendingMode'); }
  set blendingMode(value: number) { this.set('blendingMode', value); }
  get crop(): SceneCrop {
    const value = this.get('crop');
    if (!isRecord(value) || !['left', 'top', 'right', 'bottom'].every(key => typeof value[key] === 'number')) {
      return invalidValue(this.session);
    }
    return { left: value.left as number, top: value.top as number, right: value.right as number, bottom: value.bottom as number };
  }
  set crop(value: SceneCrop) {
    this.set('crop', { left: value.left, top: value.top, right: value.right, bottom: value.bottom });
  }
  get transformInfo(): SceneTransform {
    const value = this.get('transformInfo');
    if (!isRecord(value) || !vector(value.pos) || !vector(value.scale) || !vector(value.bounds)
      || !['rot', 'alignment', 'boundsType', 'boundsAlignment'].every(key => typeof value[key] === 'number')) {
      return invalidValue(this.session);
    }
    return {
      pos: { x: value.pos.x, y: value.pos.y }, rot: value.rot as number,
      scale: { x: value.scale.x, y: value.scale.y }, alignment: value.alignment as number,
      boundsType: value.boundsType as number, boundsAlignment: value.boundsAlignment as number,
      bounds: { x: value.bounds.x, y: value.bounds.y },
    };
  }
  set transformInfo(value: SceneTransform) {
    this.set('transformInfo', {
      pos: { x: value.pos.x, y: value.pos.y }, rot: value.rot,
      scale: { x: value.scale.x, y: value.scale.y }, alignment: value.alignment,
      boundsType: value.boundsType, boundsAlignment: value.boundsAlignment,
      bounds: { x: value.bounds.x, y: value.bounds.y },
    });
  }

  remove(): void {
    if (this.removed) return;
    this.session.request('item.remove', [this.uid()]);
    this.session.releaseHandle(this.handle);
    this.removed = true;
  }

  moveUp(): void { this.moveOrder('up'); }
  moveDown(): void { this.moveOrder('down'); }
  moveTop(): void { this.moveOrder('top'); }
  moveBottom(): void { this.moveOrder('bottom'); }
  move(position: number): void { this.moveOrder(position); }
  deferUpdateBegin(): never { return unsupported('deferUpdateBegin'); }
  deferUpdateEnd(): never { return unsupported('deferUpdateEnd'); }
  get streamVisible(): boolean { return this.boolean('streamVisible'); }
  set streamVisible(value: boolean) { this.set('streamVisible', Boolean(value)); }
  get recordingVisible(): boolean { return this.boolean('recordingVisible'); }
  set recordingVisible(value: boolean) { this.set('recordingVisible', Boolean(value)); }
  get video(): VideoContext {
    // A scene item borrows the canvas; returning a wrapper does not retain native ownership.
    return new VideoContext(this.session, descriptor(this.session, this.get('video'), 'video'));
  }
  set video(value: VideoContext) {
    const id = this.uid();
    this.session.request('item.set', [id, 'video', resolveVideoContext(this.session, value)]);
  }

  private uid(): string { return this.session.resolveHandle(this.handle, 'sceneItem'); }
  private moveOrder(order: 'up' | 'down' | 'top' | 'bottom' | number): void {
    this.session.request('item.move', [this.uid(), order]);
  }
  private get(property: string): BridgeValue { return this.session.request('item.get', [this.uid(), property]); }
  private set(property: string, value: BridgeValue): void { this.session.request('item.set', [this.uid(), property, value]); }
  private number(property: string): number {
    const value = this.get(property);
    return typeof value === 'number' ? value : invalidValue(this.session);
  }
  private boolean(property: string): boolean {
    const value = this.get(property);
    return typeof value === 'boolean' ? value : invalidValue(this.session);
  }
  private getVector(property: string): SceneVector {
    const value = this.get(property);
    return vector(value) ? { x: value.x, y: value.y } : invalidValue(this.session);
  }
}

export class Scene {
  private released = false;

  constructor(private readonly session: BridgeSession, private readonly handle: BridgeHandle) {
    session.resolveHandle(handle, 'scene');
  }

  get source(): InputSource {
    // OSN Scene.source is an Input wrapper over the same source identity, not a new source.
    return new InputSource(this.session, this.session.createHandle('input', this.uid()));
  }
  get name(): string { return this.source.name; }
  set name(value: string) { this.source.name = value; }
  get id(): string { return this.source.id; }
  get type(): number { return this.source.type; }
  get status(): number { return this.source.status; }
  get outputFlags(): number { return this.source.outputFlags; }
  get configurable(): boolean { return this.source.configurable; }
  get flags(): number { return this.source.flags; }
  set flags(value: number) { this.source.flags = value; }
  get muted(): boolean { return this.source.muted; }
  set muted(value: boolean) { this.source.muted = value; }
  get enabled(): boolean { return this.source.enabled; }
  set enabled(value: boolean) { this.source.enabled = value; }
  get settings(): SourceSettings { return this.source.settings; }
  get slowUncachedSettings(): SourceSettings { return this.source.slowUncachedSettings; }
  update(settings: SourceSettings): void { this.source.update(settings); }
  save(): void { this.source.save(); }

  add(source: InputSource, transform?: SceneItemInfo, video?: VideoContext): SceneItem | null {
    const id = this.uid();
    const sourceId = resolveInputSource(this.session, source);
    const args: BridgeValue[] = [id, sourceId];
    if (arguments.length >= 2) {
      if (!transform || !transform.crop) throw new TypeError('Expected a scene item transform with crop');
      // OSN's add shape is flat and distinct from SceneItem.transformInfo; name is ignored.
      args.push({
        scaleX: Number(transform.scaleX), scaleY: Number(transform.scaleY),
        visible: Boolean(transform.visible), x: Number(transform.x), y: Number(transform.y),
        rotation: Number(transform.rotation),
        crop: {
          left: Math.trunc(Number(transform.crop.left)), top: Math.trunc(Number(transform.crop.top)),
          right: Math.trunc(Number(transform.crop.right)), bottom: Math.trunc(Number(transform.crop.bottom)),
        },
        streamVisible: Boolean(transform.streamVisible), recordingVisible: Boolean(transform.recordingVisible),
        scaleFilter: transform.scaleFilter >>> 0, blendingMode: transform.blendingMode >>> 0,
        blendingMethod: (transform.blendingMethod ?? 0) >>> 0,
      });
    }
    if (arguments.length >= 3) args.push(resolveVideoContext(this.session, video!));
    const value = this.session.request('scene.add', args);
    return value === null ? null : wrapItem(this.session, value);
  }

  getItems(): SceneItem[] {
    const value = this.session.request('scene.items', [this.uid()]);
    if (!Array.isArray(value)) return invalidValue(this.session);
    return value.map(item => wrapItem(this.session, item));
  }

  remove(): void {
    // The exported OSN Scene.remove delegates to Source.remove and invalidates its own wrapper.
    this.source.remove();
    this.session.releaseHandle(this.handle);
  }

  release(): void {
    if (this.released) return;
    this.session.request('scene.release', [this.uid()]);
    this.session.releaseHandle(this.handle);
    this.released = true;
  }

  get properties(): never { return unsupported('properties'); }
  duplicate(name: string, type: ESceneDupType): Scene {
    if (typeof name !== 'string' || !name || !Number.isInteger(type) || type < 0 || type > 3) {
      throw new TypeError('Expected a scene name and valid duplication mode');
    }
    return wrapScene(this.session, this.session.request('scene.duplicate', [this.uid(), name, type]));
  }
  findItem(id: string | number): SceneItem {
    if (typeof id !== 'string' && typeof id !== 'number') throw new TypeError('Expected a source name or scene item ID');
    const value = this.session.request('scene.findItem', [this.uid(), typeof id === 'number' ? Math.trunc(id) : id]);
    return wrapItem(this.session, value);
  }
  getItemAtIdx(_index: number): never { return unsupported('getItemAtIdx'); }
  getItemsInRange(..._args: unknown[]): never { return unsupported('getItemsInRange'); }
  // OSN MoveItem uses top-first indexes, unlike GetItems and SceneItem.move.
  moveItem(oldIndex: number, newIndex: number): void {
    this.session.request('scene.moveItem', [this.uid(), oldIndex, newIndex]);
  }
  orderItems(order: number[]): void {
    // OSN passes OBS item IDs unchanged; libobs's head insertion reverses subsequent enum order.
    this.session.request('scene.orderItems', [this.uid(), order]);
  }
  load(): never { return unsupported('load'); }
  sendMouseClick(..._args: unknown[]): never { return unsupported('sendMouseClick'); }
  sendMouseMove(..._args: unknown[]): never { return unsupported('sendMouseMove'); }
  sendMouseWheel(..._args: unknown[]): never { return unsupported('sendMouseWheel'); }
  sendFocus(..._args: unknown[]): never { return unsupported('sendFocus'); }
  sendKeyClick(..._args: unknown[]): never { return unsupported('sendKeyClick'); }
  callHandler(..._args: unknown[]): never { return unsupported('callHandler'); }

  private uid(): string { return this.session.resolveHandle(this.handle, 'scene'); }
}

export class SceneFactoryFacade {
  constructor(private readonly session: BridgeSession) {}

  create(name: string): Scene | null {
    const value = this.session.request('scene.create', [name]);
    return value === null ? null : wrapScene(this.session, value);
  }

  fromName(name: string): Scene | null {
    const value = this.session.request('scene.fromName', [name]);
    return value === null ? null : wrapScene(this.session, value);
  }

  createPrivate(_name: string): never { return unsupported('createPrivate'); }
}

export function createSceneFacade(session: BridgeSession): {
  SceneFactory: SceneFactoryFacade;
  scenes: () => Scene[];
} {
  return {
    SceneFactory: new SceneFactoryFacade(session),
    scenes: () => {
      const value = session.request('scene.list');
      if (!Array.isArray(value)) return invalidValue(session);
      return value.map(scene => wrapScene(session, scene));
    },
  };
}
