/**
 * AudioService: sourceUpdated 購読時の reroute_audio 判定のテスト
 *
 * 従来は getPropertiesFormData() の全プロパティ走査で reroute_audio を探していたが、
 * settings の直接読みに変更した(#1380)。挙動が変わりうる箇所（nvoice-character の
 * blacklist 差異、reroute_audio が undefined のケース）を中心に検証する。
 */
import FakeTimers from '@sinonjs/fake-timers';
import { Subject } from 'rxjs';
import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/core/service-initialization-observer', () => ({
  InitAfter: () => () => {},
}));
jest.mock('services/core/service-helper', () => ({
  ServiceHelper: () => () => {},
}));

jest.mock('services/i18n', () => ({ $t: (key: string) => key }));

jest.mock('services/sources', () => {
  const actual = jest.requireActual('services/sources/sources-api');
  return {
    isNoAudioPropertiesManagerType: actual.isNoAudioPropertiesManagerType,
  };
});

jest.mock('../../../obs-api', () => ({
  InputFactory: { create: jest.fn() },
  FaderFactory: { create: jest.fn() },
  VolmeterFactory: { create: jest.fn() },
  EFaderType: { IEC: 1 },
  EPropertyType: { List: 6 },
  NodeObs: {
    RegisterVolmeterCallback: jest.fn(),
  },
  ESourceFlags: { ForceMono: 1 },
}));

function makeSourcesServiceMock() {
  return {
    sourceAdded: new Subject<any>(),
    sourceUpdated: new Subject<any>(),
    sourceRemoved: new Subject<any>(),
    getSource: jest.fn(),
  };
}

function makeObsInput(settings: Dictionary<any> = {}) {
  return { settings };
}

const setup = createSetupFunction({
  injectee: {
    ScenesService: { sceneSwitched: { subscribe: jest.fn() } },
    WindowsService: {},
  },
});

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
});

describe('AudioService.getDevices', () => {
  function prepareDevices() {
    setup({ injectee: { SourcesService: makeSourcesServiceMock() } });
    const obs = require('../../../obs-api');
    const instance = require('./audio').AudioService.instance();
    return { obs, instance };
  }

  test('生成に失敗した入力を省略して出力デバイスを取得する', () => {
    const { obs, instance } = prepareDevices();
    const release = jest.fn();
    obs.InputFactory.create.mockReturnValueOnce(null).mockReturnValueOnce({
      properties: { get: () => ({ type: obs.EPropertyType.List, details: { items: [
        { value: 'speaker', name: 'Speaker' },
      ] } }) },
      release,
    });
    expect(instance.getDevices()).toEqual([{ id: 'speaker', description: 'Speaker', type: 'output' }]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  test('プロパティが無い場合も一時入力を解放する', () => {
    const { obs, instance } = prepareDevices();
    const release = jest.fn();
    obs.InputFactory.create.mockReturnValue({ properties: undefined, release });
    expect(instance.getDevices()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(2);
  });

  test('プロパティ取得の例外時も一時入力を解放する', () => {
    const { obs, instance } = prepareDevices();
    const release = jest.fn();
    obs.InputFactory.create.mockReturnValue({
      properties: { get: () => { throw new Error('property failure'); } }, release,
    });
    expect(() => instance.getDevices()).toThrow('property failure');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('AudioService.setFader', () => {
  test.each(['deflection', 'mul'] as const)('%s に指定した 0 をフェーダーに反映する', (field) => {
    const sourcesService = makeSourcesServiceMock();
    sourcesService.getSource.mockReturnValue({ sourceId: 'src1' });
    setup({ injectee: { SourcesService: sourcesService } });

    const instance = require('./audio').AudioService.instance();
    instance.state = { audioSources: { src1: { sourceId: 'src1', muted: false } } };
    const fader = { db: -6, deflection: 0.5, mul: 0.5 };
    instance.sourceData = { src1: { fader } };
    const updateSpy = jest.spyOn(instance, 'UPDATE_AUDIO_SOURCE');

    instance.setFader('src1', { [field]: 0 });

    const expected = { db: -6, deflection: 0.5, mul: 0.5, [field]: 0 };
    expect(fader).toEqual(expected);
    expect(updateSpy).toHaveBeenCalledWith('src1', { fader: expected });
  });
});

describe('AudioService の音声リソース管理', () => {
  function prepareAudioSource() {
    const sourcesService = makeSourcesServiceMock();
    const input = { ...makeObsInput(), syncOffset: { sec: 0, nsec: 0 } };
    const source = { sourceId: 'src1', audio: true, getObsInput: () => input };
    sourcesService.getSource.mockReturnValue(source);
    setup({ injectee: { SourcesService: sourcesService } });
    const instance = require('./audio').AudioService.instance();
    instance.state = { audioSources: {} };
    const obs = require('../../../obs-api');
    const volmeter = { attach: jest.fn(), detach: jest.fn(), destroy: jest.fn() };
    const fader = { attach: jest.fn(), detach: jest.fn(), destroy: jest.fn() };
    obs.VolmeterFactory.create.mockReturnValue(volmeter);
    obs.FaderFactory.create.mockReturnValue(fader);
    instance.init();
    return { instance, sourcesService, source, volmeter, fader };
  }

  test('ソース削除でメーターとフェーダーを一度だけ破棄し、購読を完了する', () => {
    const { instance, sourcesService, source, volmeter, fader } = prepareAudioSource();
    sourcesService.sourceAdded.next(source);
    const complete = jest.fn();
    instance.sourceData.src1.stream.subscribe({ complete });

    sourcesService.sourceRemoved.next(source);
    sourcesService.sourceRemoved.next(source);

    expect(volmeter.destroy).toHaveBeenCalledTimes(1);
    expect(fader.destroy).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(instance.sourceData.src1).toBeUndefined();
    expect(instance.state.audioSources.src1).toBeUndefined();
  });

  test('メーターの破棄に失敗してもフェーダーの破棄と購読の完了を続ける', () => {
    const { instance, sourcesService, source, volmeter, fader } = prepareAudioSource();
    sourcesService.sourceAdded.next(source);
    const complete = jest.fn();
    instance.sourceData.src1.stream.subscribe({ complete });
    volmeter.destroy.mockImplementation(() => { throw new Error('destroy failure'); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      sourcesService.sourceRemoved.next(source);
      expect(fader.destroy).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test.each(['volmeter', 'fader'] as const)('%s の attach 失敗で作成済みリソースを破棄する', (resource) => {
    const { instance, source, volmeter, fader } = prepareAudioSource();
    const failure = new Error('attach failure');
    (resource === 'volmeter' ? volmeter : fader).attach.mockImplementationOnce(() => { throw failure; });

    expect(() => instance.createAudioSource(source)).toThrow(failure);
    expect(volmeter.destroy).toHaveBeenCalledTimes(1);
    expect(fader.destroy).toHaveBeenCalledTimes(resource === 'fader' ? 1 : 0);
    expect(instance.sourceData.src1).toBeUndefined();
  });
});

describe('AudioService.msToTimeSpec / timeSpecToMs', () => {
  function load() {
    return require('./audio').AudioService;
  }

  test.each([
    [0, { sec: 0, nsec: 0 }],
    [50, { sec: 0, nsec: 50000000 }],
    [1500, { sec: 1, nsec: 500000000 }],
    [-50, { sec: -1, nsec: 950000000 }],
    [-1000, { sec: -1, nsec: 0 }],
    [-1500, { sec: -2, nsec: 500000000 }],
  ])('msToTimeSpec(%i) は nsec が 0 以上の timespec を返す', (ms, expected) => {
    expect(load().msToTimeSpec(ms)).toEqual(expected);
  });

  test('msToTimeSpec は小数のミリ秒を切り捨てる', () => {
    const AudioService = load();
    expect(AudioService.msToTimeSpec(1.9)).toEqual({ sec: 0, nsec: 1000000 });
    expect(AudioService.msToTimeSpec(-0.5)).toEqual({ sec: -1, nsec: 999000000 });
  });

  test.each([
    [{ sec: 0, nsec: 0 }, 0],
    [{ sec: 0, nsec: 50000000 }, 50],
    [{ sec: 1, nsec: 500000000 }, 1500],
    // POSIX 形式 (nsec >= 0)
    [{ sec: -1, nsec: 950000000 }, -50],
    [{ sec: -2, nsec: 500000000 }, -1500],
    // C++ の / と % の形式 (sec と nsec が同符号)
    [{ sec: 0, nsec: -50000000 }, -50],
    [{ sec: -1, nsec: 0 }, -1000],
    [{ sec: -1, nsec: -500000000 }, -1500],
  ])('timeSpecToMs(%j) は %i ms を返す', (timeSpec, expected) => {
    expect(load().timeSpecToMs(timeSpec)).toBe(expected);
  });

  test.each([0, 50, 1500, -50, -1000, -1500, 123456, -123456])(
    '%i ms は往復しても元に戻る',
    ms => {
      const AudioService = load();
      expect(AudioService.timeSpecToMs(AudioService.msToTimeSpec(ms))).toBe(ms);
    },
  );
});

describe('AudioService: sourceUpdated での reroute_audio 判定', () => {
  function setupInstance() {
    const sourcesService = makeSourcesServiceMock();
    setup({ injectee: { SourcesService: sourcesService } });

    const { AudioService } = require('./audio');
    const instance = AudioService.instance();
    instance.state = { audioSources: { src1: { sourceId: 'src1' } } };
    // AudioSource の生成には AudioService/SourcesService への @Inject が必要で
    // このテストの主眼(reroute_audio 判定)には無関係なため、getSource をスタブして回避する
    instance.getSource = jest.fn().mockReturnValue(undefined);
    instance.getDevices = jest.fn().mockReturnValue([]);
    instance.init();

    const updateSpy = jest.spyOn(instance, 'UPDATE_AUDIO_SOURCE' as any);
    const changedSpy = jest.spyOn(instance.audioSourcesChanged, 'next');

    return { instance, sourcesService, updateSpy, changedSpy };
  }

  test('音声更新の診断目的でデバイスを列挙しない', () => {
    const clock = FakeTimers.install();
    try {
      const { instance } = setupInstance();
      instance.audioSourceUpdated.next({ sourceId: 'src1' });
      clock.tick(1001);
      expect(instance.getDevices).not.toHaveBeenCalled();
      expect(require('../../../obs-api').InputFactory.create).not.toHaveBeenCalled();
    } finally {
      clock.uninstall();
    }
  });

  test('getPropertiesFormData を呼ばずに settings.reroute_audio から isControlledViaObs を設定する', () => {
    const { sourcesService, updateSpy, changedSpy } = setupInstance();

    const getPropertiesFormData = jest.fn();
    sourcesService.getSource.mockReturnValue({
      getObsInput: () => makeObsInput({ reroute_audio: true }),
      getPropertiesFormData,
    });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(getPropertiesFormData).not.toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith('src1', { isControlledViaObs: true });
    expect(changedSpy).toHaveBeenCalled();
  });

  test('reroute_audio が false でも isControlledViaObs が設定される', () => {
    const { sourcesService, updateSpy } = setupInstance();

    sourcesService.getSource.mockReturnValue({
      getObsInput: () => makeObsInput({ reroute_audio: false }),
    });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(updateSpy).toHaveBeenCalledWith('src1', { isControlledViaObs: false });
  });

  test('reroute_audio が undefined（プロパティ自体を持たないソース）ならスキップする', () => {
    const { sourcesService, updateSpy, changedSpy } = setupInstance();

    sourcesService.getSource.mockReturnValue({
      getObsInput: () => makeObsInput({}),
    });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(changedSpy).not.toHaveBeenCalled();
  });

  test('reroute_audio が null でもスキップする（generateAudioSourceData の == null 判定と揃える）', () => {
    const { sourcesService, updateSpy, changedSpy } = setupInstance();

    sourcesService.getSource.mockReturnValue({
      getObsInput: () => makeObsInput({ reroute_audio: null }),
    });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(changedSpy).not.toHaveBeenCalled();
  });

  test('propertiesManagerType が nvoice-character の場合はスキップする（blacklist差異の維持）', () => {
    const { sourcesService, updateSpy } = setupInstance();

    sourcesService.getSource.mockReturnValue({
      getObsInput: () => makeObsInput({ reroute_audio: true }),
    });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'nvoice-character',
    });

    expect(updateSpy).not.toHaveBeenCalled();
    expect(sourcesService.getSource).not.toHaveBeenCalled();
  });
});

describe('AudioService: sourceUpdated での muted の同期', () => {
  function setupInstance() {
    const sourcesService = makeSourcesServiceMock();
    setup({ injectee: { SourcesService: sourcesService } });

    const { AudioService } = require('./audio');
    // instance() の時点で init() が走り購読されるので、ここで init() は呼ばない(購読が二重になる)
    const instance = AudioService.instance();
    instance.getDevices = jest.fn().mockReturnValue([]);
    instance.state = { audioSources: { src1: { sourceId: 'src1', muted: false } } };
    instance.getSource = jest.fn().mockReturnValue({ sourceId: 'src1' });
    sourcesService.getSource.mockReturnValue({ getObsInput: () => makeObsInput({}) });

    const updateSpy = jest.spyOn(instance, 'UPDATE_AUDIO_SOURCE' as any);
    const muteChangedSpy = jest.spyOn(instance.muteChanged, 'next');

    return { instance, sourcesService, updateSpy, muteChangedSpy };
  }

  test('ミュートの変更を AudioService の state に反映する', () => {
    const { instance, sourcesService, muteChangedSpy } = setupInstance();
    const updated: any[] = [];
    instance.audioSourceUpdated.subscribe((s: any) => updated.push({ ...s }));

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: true,
      muted: true,
      propertiesManagerType: 'default',
    });

    expect(instance.state.audioSources.src1.muted).toBe(true);
    // audioSourceUpdated の購読者にも更新後の値が届く
    expect(updated).toEqual([{ sourceId: 'src1', muted: true }]);
    expect(muteChangedSpy).toHaveBeenCalledTimes(1);
    expect(muteChangedSpy).toHaveBeenCalledWith({ sourceId: 'src1', muted: true });
  });

  test('muted が変わらない更新では state を書き換えない', () => {
    const { sourcesService, updateSpy } = setupInstance();

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: true,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(updateSpy).not.toHaveBeenCalled();
  });
});

describe('AudioService: 音声ソース削除時の volmeter / fader の後始末 (#1596)', () => {
  function setupInstance() {
    const sourcesService = makeSourcesServiceMock();
    setup({ injectee: { SourcesService: sourcesService } });

    const { AudioService } = require('./audio');
    const instance = AudioService.instance();
    instance.getSource = jest.fn().mockReturnValue(undefined);
    instance.getDevices = jest.fn().mockReturnValue([]);
    instance.init();
    jest.spyOn(instance, 'REMOVE_AUDIO_SOURCE' as any).mockImplementation(() => {});

    const calls: string[] = [];
    const volmeter = {
      detach: jest.fn(() => calls.push('volmeter.detach')),
      destroy: jest.fn(() => calls.push('volmeter.destroy')),
    };
    const fader = {
      detach: jest.fn(() => calls.push('fader.detach')),
      destroy: jest.fn(() => calls.push('fader.destroy')),
    };
    instance.sourceData = { src1: { volmeter, fader, stream: new Subject() } };

    return { instance, sourcesService, volmeter, fader, calls };
  }

  test('ソース削除で volmeter と fader を detach してから destroy し、sourceData から消す', () => {
    const { instance, sourcesService, volmeter, fader, calls } = setupInstance();

    sourcesService.sourceRemoved.next({ sourceId: 'src1', audio: true });

    expect(volmeter.detach).toHaveBeenCalledTimes(1);
    expect(volmeter.destroy).toHaveBeenCalledTimes(1);
    expect(fader.detach).toHaveBeenCalledTimes(1);
    expect(fader.destroy).toHaveBeenCalledTimes(1);
    expect(calls.indexOf('volmeter.detach')).toBeLessThan(calls.indexOf('volmeter.destroy'));
    expect(calls.indexOf('fader.detach')).toBeLessThan(calls.indexOf('fader.destroy'));
    expect(instance.sourceData.src1).toBeUndefined();
  });

  test('音声が使えなくなる更新(audio: false)でも後始末する', () => {
    const { instance, sourcesService, volmeter, fader } = setupInstance();
    instance.getSource = jest.fn().mockReturnValue({ sourceId: 'src1' });

    sourcesService.sourceUpdated.next({
      sourceId: 'src1',
      audio: false,
      muted: false,
      propertiesManagerType: 'default',
    });

    expect(volmeter.destroy).toHaveBeenCalledTimes(1);
    expect(fader.destroy).toHaveBeenCalledTimes(1);
  });

  test('detach が例外を投げても destroy まで進み、削除処理を続ける', () => {
    const { instance, sourcesService, volmeter, fader } = setupInstance();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    volmeter.detach.mockImplementation(() => {
      throw new Error('source already destroyed');
    });

    expect(() => sourcesService.sourceRemoved.next({ sourceId: 'src1', audio: true })).not.toThrow();

    expect(volmeter.destroy).toHaveBeenCalledTimes(1);
    expect(fader.detach).toHaveBeenCalledTimes(1);
    expect(fader.destroy).toHaveBeenCalledTimes(1);
    expect(instance.sourceData.src1).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('sourceData にないソースの削除では何もしない', () => {
    const { sourcesService, volmeter, fader } = setupInstance();

    sourcesService.sourceRemoved.next({ sourceId: 'other', audio: true });

    expect(volmeter.destroy).not.toHaveBeenCalled();
    expect(fader.destroy).not.toHaveBeenCalled();
  });
});
