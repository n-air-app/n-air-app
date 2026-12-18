/**
 * N Air's synchronous OBS boundary, not a declaration of a native addon.
 * Interfaces describe the app's needs and the bridge's public wrappers; private
 * session/handle fields deliberately never cross this structural boundary.
 */
import type { ESceneDupType } from './compatibility-values';
import type { SceneCrop, SceneItemInfo, SceneTransform, SceneVector } from './scene-facade';
import type { SourceKeyEvent, SourceMouseEvent, SourceTimeSpec } from './source-facade';
import type { VideoInfo } from './video-facade';

// Plugin settings are an open schema (fonts, devices and plugin-specific objects).
// Consumers validate individual values when converting them to UI form data.
export type ISettings = Record<string, any>;
export type ITimeSpec = SourceTimeSpec;
export type IVideoInfo = VideoInfo;
export type ISceneItemInfo = SceneItemInfo & { name: string };

export interface IProperty {
  readonly name: string;
  readonly description: string;
  readonly longDescription: string;
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly type: number;
  readonly value: any;
  readonly details: object;
  next(): IProperty | undefined;
  is_first(): boolean;
  is_last(): boolean;
  modified(settings: ISettings): boolean;
}

export interface IProperties {
  count(): number;
  first(): IProperty | undefined;
  last(): IProperty | undefined;
  get(name: string): IProperty | undefined;
  at(index: number): IProperty | undefined;
}

export interface IBooleanProperty extends IProperty { readonly value: boolean; }
export interface IColorProperty extends IProperty { readonly value: number; }
export interface IButtonProperty extends IProperty { buttonClicked(source?: ISource): boolean; }
export interface INumberProperty extends IProperty {
  readonly value: number;
  readonly details: { type: number; min: number; max: number; step: number };
}
export interface ITextProperty extends IProperty {
  readonly value: string;
  readonly details: { type: number; infoType: number };
}
export interface IPathProperty extends IProperty {
  readonly value: string;
  readonly details: { type: number; filter: string; defaultPath: string };
}
export interface IListProperty extends IProperty {
  readonly value: string | number | boolean;
  readonly details: {
    type: number;
    format: number;
    items: { name: string; value: string | number | boolean; enabled: boolean }[];
  };
}
export interface IEditableListProperty extends IProperty {
  readonly value: { value: string }[];
  readonly details: { type: number; filter: string; defaultPath: string };
}
export interface IFontProperty extends IProperty {
  readonly value: { face: string; style: string; path: string; size: number; flags: number };
}

export interface ISource {
  readonly id: string;
  readonly type: number;
  readonly status: number;
  readonly outputFlags: number;
  readonly configurable: boolean;
  name: string;
  flags: number;
  muted: boolean;
  enabled: boolean;
  readonly settings: ISettings;
  readonly slowUncachedSettings: ISettings;
  readonly properties: IProperties | undefined;
  update(settings: ISettings): void;
  save(): void;
  remove(): void;
  release(): void;
}

export interface IFilter extends ISource {}

export interface IInput extends ISource {
  readonly active: boolean;
  readonly showing: boolean;
  readonly width: number;
  readonly height: number;
  volume: number;
  audioMixers: number;
  monitoringType: number;
  deinterlaceFieldOrder: number;
  deinterlaceMode: number;
  syncOffset: ITimeSpec;
  readonly filters: IFilter[];
  findFilter(name: string): IFilter | undefined;
  addFilter(filter: IFilter): void;
  removeFilter(filter: IFilter): void;
  setFilterOrder(filter: IFilter, movement: number): void;
  load(): void;
  sendMouseClick(event: SourceMouseEvent, type: number, mouseUp: boolean, clickCount: number): void;
  sendMouseMove(event: SourceMouseEvent, mouseLeave: boolean): void;
  sendMouseWheel(event: SourceMouseEvent, xDelta: number, yDelta: number): void;
  sendFocus(focus: boolean): void;
  sendKeyClick(event: SourceKeyEvent, keyUp: boolean): void;
  seek: number;
  getDuration(): number;
  getMediaState(): number;
  play(): void;
  pause(): void;
  restart(): void;
  stop(): void;
}

export interface IVideo {
  video: IVideoInfo;
  legacySettings: IVideoInfo;
  readonly skippedFrames: number;
  readonly encodedFrames: number;
  destroy(): void;
}

export interface ISceneItem {
  readonly source: IInput;
  readonly scene: IScene;
  readonly id: number;
  visible: boolean;
  selected: boolean;
  position: SceneVector;
  scale: SceneVector;
  bounds: SceneVector;
  rotation: number;
  alignment: number;
  boundsAlignment: number;
  boundsType: number;
  scaleFilter: number;
  blendingMethod: number;
  blendingMode: number;
  crop: SceneCrop;
  transformInfo: SceneTransform;
  streamVisible: boolean;
  recordingVisible: boolean;
  video: IVideo;
  remove(): void;
  moveUp(): void;
  moveDown(): void;
  moveTop(): void;
  moveBottom(): void;
  move(position: number): void;
}

export interface IScene extends ISource {
  readonly source: IInput;
  add(source: IInput, transform?: SceneItemInfo, video?: IVideo): ISceneItem | null;
  getItems(): ISceneItem[];
  findItem(id: string | number): ISceneItem;
  moveItem(oldIndex: number, newIndex: number): void;
  orderItems(order: number[]): void;
  /** Required by studio mode; the current bridge explicitly rejects this operation. */
  duplicate(name: string, type: ESceneDupType): IScene;
}

export interface ITransition extends ISource {
  getActiveSource(): IInput | IScene | undefined;
  clear(): void;
  set(source: ISource): void;
  start(milliseconds: number, source: ISource): boolean;
}

export interface IFader {
  db: number;
  deflection: number;
  mul: number;
  attach(source: IInput): void;
  detach(): void;
  destroy(): void;
}
export interface IVolmeter {
  updateInterval: number;
  attach(source: IInput): void;
  detach(): void;
  destroy(): void;
}

export interface IInputFactory {
  types(): string[];
  create(type: string, name: string, settings?: ISettings, hotkeys?: ISettings): IInput | null;
  createPrivate(type: string, name: string, settings?: ISettings): IInput | null;
  fromName(name: string): IInput | null;
}
export interface IFilterFactory {
  types(): string[];
  create(type: string, name: string, settings?: ISettings): IFilter | null;
}
export interface ISceneFactory {
  create(name: string): IScene | null;
  fromName(name: string): IScene | null;
}
export interface ITransitionFactory {
  types(): string[];
  create(type: string, name: string, settings?: ISettings, hotkeys?: ISettings): ITransition | null;
  createPrivate(type: string, name: string, settings?: ISettings): ITransition | null;
  fromName(name: string): ITransition | null;
}
export interface IVideoFactory {
  video?: IVideoInfo;
  legacySettings?: IVideoInfo;
  create(): IVideo;
}
export interface IGlobal {
  locale: string;
  readonly laggedFrames: number;
  readonly totalFrames: number;
  getOutputFlagsFromId(type: string): number;
  getOutputSource(channel: number): IInput | IScene | ITransition | undefined;
  setOutputSource(channel: number, source: ISource | null | undefined): void;
}
export interface IIPC {
  host(uuid: string): number;
  disconnect(): void;
}

export declare const InputFactory: IInputFactory;
export declare const FilterFactory: IFilterFactory;
export declare const SceneFactory: ISceneFactory;
export declare const TransitionFactory: ITransitionFactory;
export declare const VideoFactory: IVideoFactory;
export declare const Video: IVideoFactory;
export declare const FaderFactory: { create(type: number): IFader };
export declare const VolmeterFactory: { create(type: number): IVolmeter };
export declare const Global: IGlobal;
export declare const IPC: IIPC;

export declare function addItems(scene: IScene, items: ISceneItemInfo[]): (ISceneItem | null)[];
export declare function createSources(sources: {
  type: string;
  name: string;
  settings: ISettings;
  filters?: { type: string; name: string; settings: ISettings; enabled?: boolean }[];
  muted?: boolean;
  volume?: number;
  syncOffset?: ITimeSpec;
  deinterlaceMode?: number;
  deinterlaceFieldOrder?: number;
}[]): IInput[];
export declare function getSourcesSize(names: string[]): {
  name: string; width: number; height: number; outputFlags: number;
}[];
