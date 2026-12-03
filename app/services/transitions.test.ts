import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/scenes', () => ({}));
jest.mock('services/scene-collections', () => ({}));
jest.mock('services/windows', () => ({}));
jest.mock('services/sources/properties-managers/default-manager', () => ({ DefaultManager: jest.fn() }));
jest.mock('../../obs-api', () => ({
  TransitionFactory: { create: jest.fn() },
  Global: { getOutputSource: jest.fn(), setOutputSource: jest.fn() },
  ESceneDupType: { Copy: 1 },
}));

const setup = createSetupFunction({
  injectee: {
    SceneCollectionsService: { collectionWillSwitch: { subscribe: jest.fn() } },
    ScenesService: {},
    WindowsService: {},
  },
});

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

function prepare() {
  setup();
  const { TransitionsService, ETransitionType } = require('./transitions');
  const instance = TransitionsService.instance();
  instance.state = { transitions: [], connections: [], defaultTransitionId: null, studioMode: false };
  const obs = require('../../obs-api');
  const { DefaultManager } = require('services/sources/properties-managers/default-manager');
  return { instance, obs, DefaultManager, ETransitionType };
}

test('生成失敗したトランジションを登録しない', () => {
  const { instance, obs, ETransitionType, DefaultManager } = prepare();
  obs.TransitionFactory.create.mockReturnValue(null);
  expect(() => instance.createTransition(ETransitionType.Cut, 'Test', { id: 'test' })).toThrow('Failed to create OBS transition');
  expect(instance.state.transitions).toEqual([]);
  expect(instance.state.defaultTransitionId).toBeNull();
  expect(instance.obsTransitions).toEqual({});
  expect(DefaultManager).not.toHaveBeenCalled();
});

test('生成後のマネージャー初期化失敗では参照を解放する', () => {
  const { instance, obs, DefaultManager, ETransitionType } = prepare();
  const release = jest.fn();
  obs.TransitionFactory.create.mockReturnValue({ release });
  DefaultManager.mockImplementation(() => { throw new Error('manager failure'); });
  expect(() => instance.createTransition(ETransitionType.Cut, 'Test')).toThrow('manager failure');
  expect(release).toHaveBeenCalledTimes(1);
  expect(instance.state.transitions).toEqual([]);
});

test('種類変更は元のマネージャーとOBS参照を破棄してから同じIDで生成する', () => {
  const { instance, obs, DefaultManager, ETransitionType } = prepare();
  const operations: string[] = [];
  const replacement = { release: jest.fn() };
  const replacementManager = {};
  instance.state.transitions = [{ id: 'test', type: ETransitionType.Cut }];
  instance.obsTransitions.test = { release: () => operations.push('release') };
  instance.propertiesManagers.test = { destroy: () => operations.push('destroy') };
  obs.TransitionFactory.create.mockImplementation(() => {
    operations.push('create');
    return replacement;
  });
  DefaultManager.mockImplementation(() => {
    operations.push('manager');
    return replacementManager;
  });
  instance.changeTransitionType('test', ETransitionType.Fade);
  expect(operations).toEqual(['destroy', 'release', 'create', 'manager']);
  expect(obs.TransitionFactory.create).toHaveBeenCalledWith(ETransitionType.Fade, 'test');
  expect(instance.obsTransitions.test).toBe(replacement);
  expect(instance.propertiesManagers.test).toBe(replacementManager);
  expect(instance.state.transitions[0].type).toBe(ETransitionType.Fade);
});

test('種類変更の生成失敗は旧参照の破棄後に検出し状態の種類を変更しない', () => {
  const { instance, obs, ETransitionType } = prepare();
  const old = { release: jest.fn() };
  const manager = { destroy: jest.fn() };
  instance.state.transitions = [{ id: 'test', type: ETransitionType.Cut }];
  instance.obsTransitions.test = old;
  instance.propertiesManagers.test = manager;
  obs.TransitionFactory.create.mockReturnValue(null);
  expect(() => instance.changeTransitionType('test', ETransitionType.Fade)).toThrow('Failed to create OBS transition');
  expect(instance.obsTransitions.test).toBe(old);
  expect(old.release).toHaveBeenCalledTimes(1);
  expect(manager.destroy).toHaveBeenCalledTimes(1);
  expect(instance.state.transitions[0].type).toBe(ETransitionType.Cut);
});

test('初回切替の例外時も一時cutトランジションを解放する', () => {
  const { instance, obs } = prepare();
  instance.ensureTransition = jest.fn();
  instance.scenesService.getScene = () => ({ getObsScene: () => ({}) });
  instance.getConnectedTransition = () => ({ id: 'test', duration: 300 });
  instance.obsTransitions.test = { start: () => { throw new Error('start failure'); } };
  const release = jest.fn();
  obs.TransitionFactory.create.mockReturnValue({ set: jest.fn(), release });
  expect(() => instance.transition('', 'scene')).toThrow('start failure');
  expect(release).toHaveBeenCalledTimes(1);
});

test('studio用cut生成失敗時はstudioモードに入らない', () => {
  const { instance, obs } = prepare();
  instance.scenesService.activeScene = {};
  const changed = jest.spyOn(instance.studioModeChanged, 'next');
  obs.TransitionFactory.create.mockReturnValue(null);
  expect(() => instance.enableStudioMode()).toThrow('Failed to create studio mode transition');
  expect(instance.state.studioMode).toBe(false);
  expect(changed).not.toHaveBeenCalled();
});

test('studio開始時のシーン取得失敗ではcutを解放する', () => {
  const { instance, obs } = prepare();
  const release = jest.fn();
  obs.TransitionFactory.create.mockReturnValue({ release });
  instance.scenesService.activeScene = { getObsScene: () => { throw new Error('scene failure'); } };
  expect(() => instance.enableStudioMode()).toThrow('scene failure');
  expect(release).toHaveBeenCalledTimes(1);
  expect(instance.studioModeTransition).toBeNull();
  expect(instance.state.studioMode).toBe(false);
});

test('active sourceが無い場合は複製やロックを開始しない', () => {
  const { instance, obs } = prepare();
  const duplicate = jest.fn();
  instance.state.studioMode = true;
  instance.state.defaultTransitionId = 'test';
  instance.state.transitions = [{ id: 'test', duration: 300 }];
  instance.scenesService.activeScene = { getObsScene: () => ({ duplicate }) };
  obs.Global.getOutputSource.mockReturnValue({ getActiveSource: () => undefined });
  expect(() => instance.executeStudioModeTransition()).toThrow('No active source');
  expect(duplicate).not.toHaveBeenCalled();
  expect(instance.studioModeLocked).toBe(false);
});

test('コレクション破棄では未登録の出力cutを先に空にする', () => {
  const { instance, obs } = prepare();
  const operations: string[] = [];
  obs.Global.getOutputSource.mockReturnValue({ clear: () => operations.push('output clear') });
  obs.Global.setOutputSource.mockImplementation(() => operations.push('detach'));
  instance.obsTransitions.saved = { clear: () => operations.push('saved clear') };
  instance.studioModeTransition = {
    clear: () => operations.push('studio clear'),
    release: () => operations.push('studio release'),
  };
  instance.sceneDuplicate = { release: () => operations.push('scene release') };
  instance.state.transitions = [{ id: 'saved' }];
  instance.deleteTransition = () => operations.push('delete');
  instance.deleteAllTransitions();
  expect(operations).toEqual([
    'output clear', 'saved clear', 'studio clear', 'detach',
    'studio release', 'scene release', 'delete',
  ]);
  expect(obs.Global.setOutputSource).toHaveBeenCalledWith(0, null);
});
