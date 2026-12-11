/** @jest-environment jsdom */
import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/core/service-helper', () => ({ ServiceHelper: () => () => {} }));
jest.mock('../../../obs-api', () => require('obs/compatibility-values'));

const setup = createSetupFunction();

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

function prepare() {
  setup();
  const { SceneItem } = require('./scene-item');
  const writes: [string, unknown][] = [];
  const nativeItem = {};
  for (const name of ['position', 'scale', 'crop', 'rotation', 'visible', 'scaleFilter',
    'blendingMode', 'blendingMethod', 'video']) {
    Object.defineProperty(nativeItem, name, { set: (value) => writes.push([name, value]) });
  }
  const model = { id: 'item' };
  const context = {
    state: {
      transform: {
        position: { x: 0, y: 0 }, scale: { x: 1, y: 1 },
        crop: { top: 0, right: 0, bottom: 0, left: 0 }, rotation: 0,
      },
      locked: false, visible: true, scaleFilter: 0, blendingMode: 0, blendingMethod: 0,
    },
    sceneItemId: 'item',
    getObsSceneItem: jest.fn(() => nativeItem),
    selectionService: { isSelected: jest.fn(() => true), deselect: jest.fn() },
    UPDATE: jest.fn(),
    getModel: jest.fn(() => model),
    scenesService: { itemUpdated: { next: jest.fn() } },
  };
  return { apply: (patch: unknown) => SceneItem.prototype.setSettings.call(context, patch), context, writes, model };
}

test('複合設定は一度だけitemを取得し、setter順序と正規化・通知を維持する', () => {
  const { apply, context, writes, model } = prepare();
  const output = { id: 'video' };
  apply({
    transform: {
      position: { x: 2, y: 3 }, scale: { x: 2, y: 2 },
      crop: { top: 1.4, right: 2.6, bottom: 3.4, left: 4.6 }, rotation: -90,
    },
    locked: true, visible: false, scaleFilter: 1, blendingMode: 1, blendingMethod: 1, output,
  });
  expect(context.getObsSceneItem).toHaveBeenCalledTimes(1);
  expect(writes).toEqual([
    ['position', { x: 2, y: 3 }], ['scale', { x: 2, y: 2 }],
    ['crop', { top: 1, right: 3, bottom: 3, left: 5 }], ['rotation', 270],
    ['visible', false], ['scaleFilter', 1], ['blendingMode', 1], ['blendingMethod', 1],
    ['video', output],
  ]);
  expect(context.selectionService.deselect).toHaveBeenCalledWith('item');
  expect(context.UPDATE).toHaveBeenCalledWith(expect.objectContaining({
    sceneItemId: 'item', transform: expect.objectContaining({ rotation: 270 }),
  }));
  expect(context.scenesService.itemUpdated.next).toHaveBeenCalledWith(model);
});

test('変更なしでも存在確認と通知を維持しsetterは呼ばない', () => {
  const { apply, context, writes, model } = prepare();
  apply({ visible: true });
  expect(context.getObsSceneItem).toHaveBeenCalledTimes(1);
  expect(writes).toEqual([]);
  expect(context.UPDATE).toHaveBeenCalledWith({ sceneItemId: 'item' });
  expect(context.scenesService.itemUpdated.next).toHaveBeenCalledWith(model);
});
