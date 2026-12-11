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

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

function makeObsScene(items: { id: number }[]) {
  return {
    getItems: jest.fn(() => [...items]),
    moveItem: jest.fn(),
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
  test('全アイテムに対応するOBS側アイテムがある場合、すべてmoveItemされる', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 },
      ],
      obsItemIds: [2, 1],
    });

    expect(() => scene.moveNodes(['item1'], '', 'item2')).not.toThrow();
    expect(obsScene.moveItem).toHaveBeenCalledTimes(2);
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
    // item1のみmoveItemが呼ばれる (item2はスキップ)
    expect(obsScene.moveItem).toHaveBeenCalledTimes(1);
    expect(obsScene.moveItem).toHaveBeenCalledWith(0, 0);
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

// TODO(#1579): OSN 専用の暫定回避策 (issue #1613) のテスト。scene-items-cache-workaround.ts とあわせて削除する
describe('Scene.removeItem', () => {
  test('OBS側のアイテムを削除した直後に getItems() を呼び、obs-studio-node のキャッシュを取り直す (#1613)', () => {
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
    expect(obsScene.getItems).toHaveBeenCalledTimes(1);
    expect(obsScene.getItems.mock.invocationCallOrder[0]).toBeGreaterThan(
      obsSceneItem.remove.mock.invocationCallOrder[0],
    );
    expect(scene.state.nodes.map((node: { id: string }) => node.id)).toEqual(['item2']);
  });

  test('キャッシュの取り直しに失敗しても、state からの削除は続ける', () => {
    const { scene, obsScene } = prepare({
      itemIds: [
        { sceneItemId: 'item1', sourceId: 'source1', obsSceneItemId: 1 },
        { sceneItemId: 'item2', sourceId: 'source2', obsSceneItemId: 2 },
      ],
      obsItemIds: [2, 1],
    });
    jest.spyOn(scene, 'getItem').mockReturnValue({
      getModel: () => ({ sceneItemId: 'item1' }),
      isSelected: () => false,
      getObsSceneItem: () => ({ remove: jest.fn() }),
    });
    scene.scenesService.itemRemoved = { next: jest.fn() };
    obsScene.getItems.mockImplementation(() => {
      throw new Error('Failed to make IPC call, verify IPC status.');
    });
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation();

    expect(() => scene.removeItem('item1')).not.toThrow();

    expect(scene.state.nodes.map((node: { id: string }) => node.id)).toEqual(['item2']);
    expect(scene.scenesService.itemRemoved.next).toHaveBeenCalledTimes(1);
    expect(consoleWarn).toHaveBeenCalled();
    consoleWarn.mockRestore();
  });
});
