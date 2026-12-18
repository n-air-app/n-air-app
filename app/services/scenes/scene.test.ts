/** @jest-environment jsdom */

/**
 * Scene.reconcileNodeOrderWithObs (moveNodes経由) のテスト
 *
 * ドラッグ操作中の削除・シーン切替との競合などでVuex state上のアイテムと
 * OBSネイティブ側のアイテム集合が一時的にズレたとき、対応するOBS側アイテムが
 * 見つからないアイテムはスキップして処理を継続することを検証する (N-AIR-APP-FWY, G8M)。
 */
import { createSetupFunction } from 'util/test-setup';

jest.mock('@sentry/vue', () => ({
  captureMessage: jest.fn(),
  withScope: jest.fn((cb) => cb({
    setLevel: jest.fn(),
    setTag: jest.fn(),
    setFingerprint: jest.fn(),
    setExtra: jest.fn(),
    setContext: jest.fn(),
  })),
}));

jest.mock('util/sentry-obs-breadcrumb', () => ({
  markObsOp: jest.fn(),
  setObsOpObserver: jest.fn(),
  getLastObsOp: jest.fn(),
  assertObsObjectDefined: jest.fn(),
}));

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/core/service-helper', () => ({
  ServiceHelper: () => () => {},
}));

const setup = createSetupFunction();

jest.mock('obs/api', () => ({
  addItems: jest.fn(),
  EScaleType: { Disable: 0 },
  EBlendingMode: { Normal: 0 },
  EBlendingMethod: { Default: 0 },
}));

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

describe('Scene: nullable OBS additions', () => {
  test('addがnullの場合state、選択、イベントを変更しない', () => {
    setup();
    const { Scene } = require('./scene');
    const added = jest.fn();
    const selected = jest.fn();
    const context = {
      sourcesService: { getSource: () => ({ getObsInput: () => ({}) }) },
      canAddSource: () => true,
      getObsScene: () => ({ add: () => null }),
      ADD_SOURCE_TO_SCENE: added,
      selectionService: { select: selected },
    };
    expect(Scene.prototype.addSource.call(context, 'source')).toBeNull();
    expect(added).not.toHaveBeenCalled();
    expect(selected).not.toHaveBeenCalled();
  });

  test('addItemsの失敗したスロットを消費して次の成功項目との対応を維持する', () => {
    const { scene } = prepare({ itemIds: [], obsItemIds: [] });
    const obs = require('obs/api');
    obs.addItems.mockReturnValue([null, { id: 42, position: { x: 1, y: 2 } }]);

    scene.addSources([
      { sceneNodeType: 'item', id: 'failed', sourceId: 'source1' },
      { sceneNodeType: 'item', id: 'success', sourceId: 'source2' },
    ]);

    expect(scene.getModel().nodes).toEqual([
      expect.objectContaining({ id: 'success', sourceId: 'source2', obsSceneItemId: 42 }),
    ]);
  });
});

describe('Scene: restoring item attributes', () => {
  const item = { sceneNodeType: 'item', id: 'item', sourceId: 'source', x: 12, scaleX: 2, visible: false };

  test('OBSのコンテキスト設定後の位置と、省略された属性の既定値を保持する', () => {
    const videoContext = { canvasId: 'horizontal' };
    const { scene, obsScene } = prepare({ itemIds: [], obsItemIds: [], videoContext });
    const nativeItem = {
      id: 42,
      video: null as typeof videoContext | null,
      get position() {
        return this.video?.canvasId === 'horizontal' ? { x: 13, y: 4 } : { x: 12, y: 0 };
      },
    };
    require('obs/api').addItems.mockReturnValue([nativeItem]);
    const findItem = jest.fn(() => nativeItem);
    Object.assign(obsScene, { findItem });

    scene.addSources([item]);

    expect(nativeItem.video).toEqual(videoContext);
    expect(findItem).not.toHaveBeenCalled();
    expect(scene.getModel().nodes).toEqual([
      expect.objectContaining({
        obsSceneItemId: 42,
        position: { x: 13, y: 4 },
        transform: {
          position: { x: 12, y: 0 }, scale: { x: 2, y: 1 }, rotation: 0,
          crop: { top: 0, bottom: 0, left: 0, right: 0 },
        },
        visible: false,
        locked: false,
      }),
    ]);
  });

  test('OBSのコンテキスト設定に失敗しても登録済みの項目は既定値で残し、失敗を伝える', () => {
    const { scene } = prepare({ itemIds: [], obsItemIds: [], videoContext: {} });
    const error = new Error('OBS video context failed');
    require('obs/api').addItems.mockReturnValue([{
      id: 42,
      position: { x: 3, y: 4 },
      set video(_value: unknown) { throw error; },
    }]);

    expect(() => scene.addSources([item])).toThrow(error);
    expect(scene.getModel().nodes).toEqual([
      expect.objectContaining({ id: 'item', obsSceneItemId: 42, position: { x: 3, y: 4 }, visible: true }),
    ]);
  });
});

function makeObsScene(items: { id: number }[]) {
  return {
    getItems: jest.fn(() => [...items]),
    moveItem: jest.fn((from: number, to: number) => {
      const topFirst = items.reverse();
      topFirst.splice(to, 0, topFirst.splice(from, 1)[0]);
      topFirst.reverse();
    }),
  };
}

function prepare({
  itemIds,
  obsItemIds,
  videoContext = null,
}: {
  itemIds: { sceneItemId: string; sourceId: string; obsSceneItemId: number }[];
  obsItemIds: number[];
  videoContext?: object | null;
}) {
  const sceneId = 'scene1';
  const nodes = itemIds.map(({ sceneItemId, sourceId, obsSceneItemId }) => ({
    id: sceneItemId,
    sceneNodeType: 'item' as const,
    sourceId,
    obsSceneItemId,
  }));

  const sources: Record<string, unknown> = {};
  itemIds.forEach(({ sourceId }) => {
    sources[sourceId] = { sourceId };
  });

  const obsScene = makeObsScene(obsItemIds.map((id) => ({ id })));

  setup({
    injectee: {
      ScenesService: {
        state: {
          scenes: {
            [sceneId]: { id: sceneId, nodes },
          },
        },
        getScene: jest.fn(),
      },
      SourcesService: {
        state: { sources },
        getSource: (sourceId: string) => ({ sourceId }),
      },
      SelectionService: {},
      VideoSettingsService: { contexts: { horizontal: videoContext } },
      VideoService: {},
    },
  });

  const { Scene } = require('./scene') as { Scene: new (id: string) => any };
  const scene = new Scene(sceneId);
  jest.spyOn(scene, 'getObsScene').mockReturnValue(obsScene);

  const Sentry = require('@sentry/vue');

  return { scene, obsScene, Sentry };
}

describe('Scene.reconcileNodeOrderWithObs (via moveNodes)', () => {
  test('整列済みの場合はmoveItemしない', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 },
      ],
      obsItemIds: [2, 1],
    });

    expect(() => scene.moveNodes(['item1'], '', 'item2')).not.toThrow();
    expect(obsScene.moveItem).not.toHaveBeenCalled();
  });

  test('必要な移動だけ行い、後続のindexは移動後の順序で判断する', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 },
        { sceneItemId: 'item3', sourceId: 'source3', obsSceneItemId: 3 },
      ],
      obsItemIds: [1, 2, 3],
    });
    scene.moveNodes(['item1'], '', 'item2');
    expect(obsScene.moveItem.mock.calls).toEqual([[2, 0], [2, 1]]);
    expect(obsScene.getItems().map((item: { id: number }) => item.id)).toEqual([3, 2, 1]);
  });

  test('対応するOBS側アイテムが見つからないアイテムはスキップし、他のアイテムは処理を継続する', () => {
    const { scene, obsScene, Sentry } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 999 }, // OBS側に存在しない
      ],
      obsItemIds: [1],
    });

    expect(() => scene.moveNodes(['item1'], '', 'item2')).not.toThrow();
    // item1は整列済み、item2は存在しないため移動しない
    expect(obsScene.moveItem).not.toHaveBeenCalled();
    // スキップしたことがSentryに報告される
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'OBS scene item not found for obsSceneItemId, skipping moveItem',
    );
  });

  test('対応するOBS側アイテムが1件も見つからない場合でもクラッシュしない', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
      ],
      obsItemIds: [],
    });

    expect(() => scene.moveNodes(['item1'])).not.toThrow();
    expect(obsScene.moveItem).not.toHaveBeenCalled();
  });

  test('OBS側のアイテム数がstate側より少ないと、対応アイテムが見つかっても移動先indexが範囲外ならスキップする (N-AIR-APP-GGY)', () => {
    const { scene, obsScene, Sentry } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 }, // OBS側に存在しない
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 }, // OBS側に存在するがindex(1)が範囲外(length=1)
      ],
      obsItemIds: [2],
    });

    expect(() => scene.moveNodes(['item1'], '', 'item2')).not.toThrow();
    expect(obsScene.moveItem).not.toHaveBeenCalled();
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'OBS scene item not found for obsSceneItemId, skipping moveItem',
    );
    expect(Sentry.captureMessage).toHaveBeenCalledWith(
      'Target index out of range for OBS scene items, skipping moveItem',
    );
  });
});

describe('Scene.removeItem', () => {
  test('OBS側とstateから削除し、OSN専用の getItems() による再取得はしない', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 },
      ],
      obsItemIds: [2, 1],
    });
    const obsSceneItem = { remove: jest.fn() };
    jest.spyOn(scene, 'getItem').mockReturnValue({
      getModel: () => ({ sceneItemId: 'item1' }),
      isSelected: () => false,
      getObsSceneItem: () => obsSceneItem,
    });
    scene.scenesService.itemRemoved = { next: jest.fn() };

    scene.removeItem('item1');

    expect(obsSceneItem.remove).toHaveBeenCalledTimes(1);
    expect(obsScene.getItems).not.toHaveBeenCalled();
    expect(scene.state.nodes.map((node: { id: string }) => node.id)).toEqual(['item2']);
    expect(scene.scenesService.itemRemoved.next).toHaveBeenCalledWith({ sceneItemId: 'item1' });
  });
});
