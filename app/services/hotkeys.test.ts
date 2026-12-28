import * as FakeTimers from '@sinonjs/fake-timers';

const getSceneItem = jest.fn();
const makeSceneActive = jest.fn();

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/core/service-helper', () => ({ ServiceHelper: () => (target: unknown) => target }));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/key-listener', () => ({ KeyListenerService: {} }));
jest.mock('services/scenes', () => ({
  ScenesService: { instance: () => ({ getSceneItem, makeSceneActive }) },
}));
jest.mock('services/sources', () => ({ SourcesService: {} }));
jest.mock('services/streaming', () => ({ StreamingService: {} }));
jest.mock('services/transitions', () => ({ TransitionsService: {} }));
jest.mock('./customization', () => ({ CustomizationService: {} }));
jest.mock('./nicolive-program/nicolive-program', () => ({ NicoliveProgramService: {} }));

let clock: FakeTimers.Clock;

beforeEach(() => {
  jest.clearAllMocks();
  clock = FakeTimers.install();
});

afterEach(() => {
  clock.uninstall();
});

const createHotkey = (model: { actionName: string; sceneItemId?: string; sceneId?: string }) => {
  const { Hotkey } = require('./hotkeys');
  return new Hotkey({ bindings: [], ...model });
};

const createSceneItem = (visible: boolean) => ({
  video: true,
  visible,
  source: { name: 'source' },
  setVisibility: jest.fn(),
});

test('シーンアイテムがあれば表示を切り替える', () => {
  const sceneItem = createSceneItem(false);
  getSceneItem.mockReturnValue(sceneItem);
  const hotkey = createHotkey({ actionName: 'TOGGLE_SOURCE_VISIBILITY_SHOW', sceneItemId: 'item' });

  hotkey.action.downHandler();
  clock.runAll();

  expect(sceneItem.setVisibility).toHaveBeenCalledWith(true);
});

test.each([
  'TOGGLE_SOURCE_VISIBILITY_SHOW',
  'TOGGLE_SOURCE_VISIBILITY_HIDE',
  'PUSH_TO_SOURCE_SHOW',
  'PUSH_TO_SOURCE_HIDE',
])('登録後にシーンアイテムが削除されていたら何もしない: %s', (actionName) => {
  getSceneItem.mockReturnValue(createSceneItem(true));
  const hotkey = createHotkey({ actionName, sceneItemId: 'item' });
  getSceneItem.mockReturnValue(null);

  expect(() => {
    hotkey.action.downHandler();
    hotkey.action.upHandler?.();
    clock.runAll();
  }).not.toThrow();
});

test('シーンアイテム以外のホットキーは対象の確認をせずに実行する', () => {
  const hotkey = createHotkey({ actionName: 'SWITCH_TO_SCENE', sceneId: 'scene' });

  hotkey.action.downHandler();
  clock.runAll();

  expect(makeSceneActive).toHaveBeenCalledWith('scene');
  expect(getSceneItem).not.toHaveBeenCalled();
});
