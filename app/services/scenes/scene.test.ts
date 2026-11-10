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

jest.mock('../../../obs-api', () => ({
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
    setup();
    const { Scene } = require('./scene');
    const obs = require('../../../obs-api');
    obs.addItems.mockReturnValue([null, { id: 42, position: { x: 1, y: 2 } }]);
    const added = jest.fn();
    const attributes = jest.fn();
    const context = {
      id: 'scene',
      sourcesService: { getSource: (id: string) => ({ sourceId: id }) },
      getObsScene: () => ({}),
      ADD_SOURCE_TO_SCENE: added,
      getItem: () => ({ loadItemAttributes: attributes }),
      createFolder: jest.fn(),
      getSelection: () => ({ moveTo: jest.fn() }),
    };
    Scene.prototype.addSources.call(context, [
      { sceneNodeType: 'item', id: 'failed', sourceId: 'source1' },
      { sceneNodeType: 'item', id: 'success', sourceId: 'source2' },
    ]);
    expect(added).toHaveBeenCalledTimes(1);
    expect(added).toHaveBeenCalledWith('success', 'source2', 42, 'horizontal', { x: 1, y: 2 });
    expect(attributes).toHaveBeenCalledWith(expect.objectContaining({ id: 'success' }));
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
}: {
  itemIds: { sceneItemId: string; sourceId: string; obsSceneItemId: number }[];
  obsItemIds: number[];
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
      },
      SelectionService: {},
      VideoSettingsService: {},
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
