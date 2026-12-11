import * as Sentry from '@sentry/vue';
import { Subject } from 'rxjs';
import { InitAfter } from 'services/core';
import { Inject } from 'services/core/injector';
import { mutation, StatefulService } from 'services/core/stateful-service';
import { $t } from 'services/i18n';
import { TDisplayType } from 'services/settings-v2/video';
import { ISource, ISourceAddOptions, SourcesService } from 'services/sources';
import { TransitionsService } from 'services/transitions';
import { uuidv4 } from 'services/utils';
import { WindowsService } from 'services/windows';
import namingHelpers from 'util/NamingHelpers';
import { markObsOp } from 'util/sentry-obs-breadcrumb';

import * as obs from '../../../obs-api';
import { IVideo } from '../../../obs-api';
import { RtvcStateService } from '../../services/rtvcStateService';

import { EBlendingMethod, EBlendingMode, EScaleType, Scene, SceneItem } from './index';

export type TSceneNodeModel = ISceneItem | ISceneItemFolder;

export interface IScene extends IResource {
  id: string;
  name: string;
  nodes: (ISceneItem | ISceneItemFolder)[];
}

export interface ISceneNodeAddOptions {
  id?: string; // A new ID will be assigned if one is not provided
  sourceAddOptions?: ISourceAddOptions;
  select?: boolean; // Immediately select this source
  initialTransform?: IPartialTransform;
}

export interface ISceneItemInfo {
  id: string;
  sourceId: string;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  visible: boolean;
  crop: ICrop;
  locked?: boolean;
  rotation?: number;
  scaleFilter?: EScaleType;
  blendingMode?: EBlendingMode;
  blendingMethod?: EBlendingMethod;

  display?: TDisplayType;
  output?: IVideo;
  position?: IVec2;
}

export interface IScenesState {
  activeSceneId: string;
  displayOrder: string[];
  scenes: Dictionary<IScene>;
}

export interface ISceneCreateOptions {
  duplicateSourcesFromScene?: string;
  sceneId?: string; // A new ID will be generated if one is not provided
  makeActive?: boolean;
}

export interface ITransform {
  position: IVec2;
  scale: IVec2;
  crop: ICrop;
  rotation: number;
}

export interface IPartialTransform {
  position?: Partial<IVec2>;
  scale?: Partial<IVec2>;
  crop?: Partial<ICrop>;
  rotation?: number;
}

export interface ISceneItemSettings {
  transform: ITransform;
  visible: boolean;
  locked: boolean;
  scaleFilter: EScaleType;
  blendingMode: EBlendingMode;
  blendingMethod: EBlendingMethod;

  output?: IVideo;
  display?: TDisplayType;
  position?: IVec2;
}

export interface IPartialSettings {
  transform?: IPartialTransform;
  visible?: boolean;
  locked?: boolean;
  scaleFilter?: EScaleType;
  blendingMode?: EBlendingMode;
  blendingMethod?: EBlendingMethod;
  /**
   *  for obs.ISceneItem, the `output` property is `video`
   */
  output?: IVideo;
  display?: TDisplayType;
  position?: IVec2;
}

export interface ISceneItem extends ISceneItemSettings, ISceneItemNode {
  sceneItemId: string;
  sourceId: string;
  obsSceneItemId: number;
  sceneNodeType: 'item';
  blendingMode: EBlendingMode;
  blendingMethod: EBlendingMethod;
  /**
   *  for obs.ISceneItem, the `output` property is `video`
   */
  output?: IVideo;
  position?: IVec2;
}

export type TSceneNodeType = 'item' | 'folder';

export interface ISceneItemNode extends IResource {
  id: string;
  sceneId: string;
  sceneNodeType: TSceneNodeType;
  parentId?: string;

  isRemoved?: boolean;
  display?: TDisplayType;
  output?: IVideo;
}

export interface ISceneItemFolder extends ISceneItemNode {
  name: string;
  sceneNodeType: 'folder';
}

@InitAfter('VideoSettingsService')
export class ScenesService extends StatefulService<IScenesState> {
  static initialState: IScenesState = {
    activeSceneId: '',
    displayOrder: [],
    scenes: {},
  };

  sceneAdded = new Subject<IScene>();
  sceneRemoved = new Subject<IScene>();
  sceneSwitched = new Subject<IScene>();
  itemAdded = new Subject<ISceneItem & ISource>();
  itemRemoved = new Subject<ISceneItem & ISource>();
  itemUpdated = new Subject<ISceneItem & ISource>();

  @Inject() private windowsService: WindowsService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private transitionsService: TransitionsService;
  @Inject() private rtvcStateService: RtvcStateService;

  @mutation()
  private ADD_SCENE(id: string, name: string) {
    this.state.scenes[id] = {
      id,
      name,
      resourceId: 'Scene' + JSON.stringify([id]),
      nodes: [],
    };
    this.state.displayOrder.push(id);
  }

  @mutation()
  private REMOVE_SCENE(id: string) {
    delete this.state.scenes[id];

    this.state.displayOrder = this.state.displayOrder.filter((x) => x !== id);
  }

  @mutation()
  private MAKE_SCENE_ACTIVE(id: string) {
    this.state.activeSceneId = id;
  }

  @mutation()
  private SET_SCENE_ORDER(order: string[]) {
    this.state.displayOrder = order;
  }

  createScene(name: string, options: ISceneCreateOptions = {}) {
    markObsOp('ScenesService', 'createScene');
    // Get an id to identify the scene on the frontend
    const id = options.sceneId || `scene_${uuidv4()}`;
    const obsScene = obs.SceneFactory.create(id);
    if (!obsScene) throw new Error(`Failed to create OBS scene: ${id}`);
    this.ADD_SCENE(id, name);
    this.sourcesService.addSource(obsScene.source, name, { sourceId: id });

    if (options.duplicateSourcesFromScene) {
      const oldScene = this.getScene(options.duplicateSourcesFromScene)!;
      const newScene = this.getScene(id)!;

      oldScene
        .getItems()
        .slice()
        .reverse()
        .forEach((item) => {
          const newItem = newScene.addSource(item.sourceId);
          if (newItem) newItem.setSettings(item.getSettings());
        });
    }

    this.sceneAdded.next(this.state.scenes[id]);
    if (options.makeActive) this.makeSceneActive(id);
    return this.getScene(id);
  }

  removeScene(id: string, force = false): IScene | null {
    if (!force && Object.keys(this.state.scenes).length < 2) {
      return null;
    }

    const scene = this.getScene(id);
    if (!scene) {
      return null;
    }
    markObsOp('ScenesService', 'removeScene', { sceneId: id });
    const sceneModel = this.state.scenes[id];

    if (!force) this.rtvcStateService.didRemoveScene(id);

    // remove all sources from scene
    scene.getItems().forEach((sceneItem) => scene.removeItem(sceneItem.sceneItemId));

    // remove scene from other scenes if it has been added as a source
    this.getSceneItems().forEach((sceneItem) => {
      if (sceneItem.sourceId !== scene.id) return;
      sceneItem.getScene().removeItem(sceneItem.sceneItemId);
    });

    this.REMOVE_SCENE(id);

    if (this.state.activeSceneId === id) {
      const sceneIds = Object.keys(this.state.scenes);

      if (sceneIds[0]) {
        this.makeSceneActive(sceneIds[0]);
      }
    }

    this.sceneRemoved.next(sceneModel);
    return sceneModel;
  }

  removeAllScenes() {
    this.scenes.forEach((scene) => scene.remove(true));
  }

  setLockOnAllScenes(locked: boolean) {
    this.scenes.forEach((scene) => scene.setLockOnAllItems(locked));
  }

  /**
   * 全シーンの全アイテムの position/scale を指定の倍率でスケールする。
   * キャンバス解像度(Base)の変更に合わせて既存のレイアウトを保つために使う。
   * crop はソース元画像基準のため変更しない。
   *
   * scale はアイテムの回転前(ローカル)座標系の軸に対する値のため、90/270度回転している
   * アイテムはローカルX軸がキャンバスのY軸に対応する（ScalableRectangle.zeroRotation()と同様の対応）。
   * そのため倍率を入れ替えて適用する。
   */
  rescaleAllScenes(factorX: number, factorY: number) {
    this.scenes.forEach((scene) => {
      scene.getItems().forEach((item) => {
        const { position, scale, rotation } = item.transform;
        const isRotated90or270 = Math.abs(rotation % 180) === 90;
        const scaleFactorX = isRotated90or270 ? factorY : factorX;
        const scaleFactorY = isRotated90or270 ? factorX : factorY;
        item.setTransform({
          position: { x: position.x * factorX, y: position.y * factorY },
          scale: { x: scale.x * scaleFactorX, y: scale.y * scaleFactorY },
        });
      });
    });
  }

  getSourceScenes(sourceId: string): Scene[] {
    const resultScenes: Scene[] = [];
    this.scenes.forEach((scene) => {
      const items = scene.getItems().filter((sceneItem) => sceneItem.sourceId === sourceId);
      if (items.length > 0) resultScenes.push(scene);
    });
    return resultScenes;
  }

  makeSceneActive(id: string): boolean {
    const scene = this.getScene(id);
    if (!scene) return false;

    const activeScene = this.activeScene;
    markObsOp('ScenesService', 'makeSceneActive', { sceneId: id });

    Sentry.addBreadcrumb({
      category: 'scenes',
      message: `makeSceneActive: ${activeScene?.name ?? '(none)'} → ${scene.name}`,
      level: 'info',
    });

    this.transitionsService.transition(activeScene && activeScene.id, scene.id);

    this.MAKE_SCENE_ACTIVE(id);
    this.sceneSwitched.next(scene.getModel());

    this.rtvcStateService.didChangeScene(id, this.sourcesService);

    return true;
  }

  setSceneOrder(order: string[]) {
    this.SET_SCENE_ORDER(order);
  }

  // Utility functions / getters

  getModel(): IScenesState {
    return this.state;
  }

  getScene(id: string): Scene | null {
    return !this.state.scenes[id] ? null : new Scene(id);
  }

  getSceneByName(name: string) {
    const foundId = Object.keys(this.state.scenes).find((id) => this.state.scenes[id].name === name);
    return foundId ? this.getScene(foundId) : null;
  }

  getSceneItem(sceneItemId: string): SceneItem | null {
    for (const scene of this.scenes) {
      const sceneItem = scene.getItem(sceneItemId);
      if (sceneItem) return sceneItem;
    }
    return null;
  }

  getSceneItems(): SceneItem[] {
    const sceneItems: SceneItem[] = [];
    this.scenes.forEach((scene) => sceneItems.push(...scene.getItems()));
    return sceneItems;
  }

  getScenes(): Scene[] {
    return this.scenes;
  }

  get scenes(): Scene[] {
    return this.state.displayOrder
      .map((id) => this.getScene(id))
      .filter((s): s is Scene => s !== null);
  }

  get activeSceneId(): string {
    return this.state.activeSceneId;
  }

  get activeScene(): Scene {
    return this.getScene(this.state.activeSceneId)!;
  }

  suggestName(name: string): string {
    return namingHelpers.suggestName(name, (name: string) => {
      const ind = this.activeScene.getNodes().findIndex((node) => node.name === name);
      return ind !== -1;
    });
  }

  showNameScene(options: { rename?: string; itemsToGroup?: string[] } = {}) {
    this.windowsService.showWindow({
      componentName: 'NameScene',
      title: options.rename ? $t('scenes.renameScene') : $t('scenes.nameScene'),
      queryParams: options,
      size: {
        width: 400,
        height: 250,
      },
    });
  }

  showNameFolder(
    options: {
      renameId?: string;
      itemsToGroup?: string[];
      parentId?: string;
    } = {},
  ) {
    this.windowsService.showWindow({
      componentName: 'NameFolder',
      title: options.renameId ? $t('sources.renameFolder') : $t('sources.nameFolder'),
      queryParams: options,
      size: {
        width: 400,
        height: 250,
      },
    });
  }

  showDuplicateScene(sceneName: string) {
    this.windowsService.showWindow({
      componentName: 'NameScene',
      title: $t('scenes.nameScene'),
      queryParams: { sceneToDuplicate: sceneName },
      size: {
        width: 400,
        height: 250,
      },
    });
  }
}
