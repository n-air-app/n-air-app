import * as FakeTimers from '@sinonjs/fake-timers';
import { createSetupFunction } from 'util/test-setup';

import type { ILoudness, LoudnessService, LoudnessStatus } from './loudness';

const mockCallEx = jest.fn();
const mockClose = jest.fn();

jest.mock('services/substream/NamedPipeClient', () => ({
  NamedPipeClient: jest.fn().mockImplementation(() => ({
    callEx: (...args: unknown[]) => mockCallEx(...args),
    close: () => mockClose(),
  })),
}));

const mockCaptureException = jest.fn();
const mockCaptureMessage = jest.fn();
const mockScope = {
  setFingerprint: jest.fn(),
  setTags: jest.fn(),
  setExtras: jest.fn(),
  setLevel: jest.fn(),
};
jest.mock('@sentry/vue', () => ({
  withScope: (cb: (scope: typeof mockScope) => void) => cb(mockScope),
  captureException: (...args: unknown[]) => mockCaptureException(...args),
  captureMessage: (...args: unknown[]) => mockCaptureMessage(...args),
}));

const mockCollectPluginDiagnostics = jest.fn();
jest.mock('./loudness-diagnostics', () => ({
  collectPluginDiagnostics: () => mockCollectPluginDiagnostics(),
}));

jest.mock('services/settings', () => ({}));
jest.mock('services/obs-ipc-health', () => ({}));

type OutputState = { Mode?: string; TrackIndex?: number | string };

function makeSetup(output: OutputState) {
  return createSetupFunction({
    state: {
      LoudnessService: { targetLufs: -15 },
    },
    injectee: {
      SettingsService: { state: { Output: output } },
      ObsIpcHealthService: { isLost: false },
    },
  });
}

let clock: FakeTimers.Clock;

beforeEach(() => {
  jest.doMock('services/core/stateful-service');
  jest.doMock('services/core/injector');
  clock = FakeTimers.install();
  mockCallEx.mockReset();
  mockClose.mockReset();
  mockCaptureException.mockReset();
  mockCaptureMessage.mockReset();
  Object.values(mockScope).forEach((fn) => fn.mockReset());
  mockCollectPluginDiagnostics.mockReset();
  mockCollectPluginDiagnostics.mockReturnValue({
    dll: { exists: true, size: 1234 },
    vcRuntime: { 'VCRUNTIME140.dll': true, 'VCRUNTIME140_1.dll': true, 'MSVCP140.dll': true },
    obsLog: {
      filename: 'log.txt',
      lines: [],
      pluginLoaded: true,
      moduleNotLoaded: false,
      loadError: null,
      pipeCreateFailed: false,
      clientConnected: 0,
    },
  });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  clock.uninstall();
  jest.resetModules();
  jest.restoreAllMocks();
});

function getService(output: OutputState = { Mode: 'Simple' }): LoudnessService {
  makeSetup(output)();
  const { LoudnessService } = require('./loudness');
  return LoudnessService.instance() as LoudnessService;
}

// プラグインの振る舞いを模した callEx。fn ごとに応答を返す
function fakePlugin(get: () => Partial<ILoudness> & { error?: string } = () => ({})) {
  let nextId = 1;
  mockCallEx.mockImplementation(async (fn: string) => {
    switch (fn) {
      case 'destroyAll':
      case 'destroy':
        return { result: 'OK' };
      case 'create':
        return { meterId: nextId++ };
      case 'get':
        return get();
      default:
        return { error: `unknown function: ${fn}` };
    }
  });
}

// [fn, arg] の組。3番目の引数 (タイムアウト) は除く
function callsOf(fn: string) {
  return mockCallEx.mock.calls.filter(([name]) => name === fn).map(([name, arg]) => [name, arg]);
}

async function flush() {
  // lifecycle の Promise チェーンを進める
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('getStreamingTrack', () => {
  test.each<[OutputState, number]>([
    [{ Mode: 'Simple', TrackIndex: 3 }, 0],
    [{ Mode: 'Advanced', TrackIndex: 1 }, 0],
    [{ Mode: 'Advanced', TrackIndex: 3 }, 2],
    [{ Mode: 'Advanced', TrackIndex: '2' }, 1],
    [{ Mode: 'Advanced' }, 0],
    [{ Mode: 'Advanced', TrackIndex: 0 }, 0],
    [{}, 0],
  ])('%j => %d', (output, expected) => {
    expect(getService(output).getStreamingTrack()).toBe(expected);
  });
});

describe('showPanel', () => {
  test('既存の設定に表示状態がない場合は表示し、状態を切り替える', () => {
    const service = getService();
    expect(service.showPanel).toBe(true);
    service.setShowPanel(false);
    expect(service.showPanel).toBe(false);
    service.setShowPanel(true);
    expect(service.showPanel).toBe(true);
  });
});

describe('enable / disable', () => {
  test('enable で配信トラックのメーターを作り、定期的に値を取得する', async () => {
    fakePlugin(() => ({ momentary: -20, shortTerm: -18.5, integrated: -19, range: 3 }));
    const service = getService({ Mode: 'Advanced', TrackIndex: 2 });
    const values: ILoudness[] = [];
    service.loudness.subscribe((v) => values.push(v));
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();

    expect(callsOf('destroyAll')).toHaveLength(1);
    expect(callsOf('create')).toEqual([['create', { type: 'track', track: 1 }]]);
    expect(statuses.at(-1)).toBe('running');

    await clock.tickAsync(200);
    await flush();

    expect(callsOf('get')).toEqual([['get', { meterId: 1 }]]);
    expect(values.at(-1)).toEqual({ momentary: -20, shortTerm: -18.5, integrated: -19, range: 3 });

    await clock.tickAsync(200);
    await flush();
    expect(callsOf('get')).toHaveLength(2);
  });

  test('未確定の値は null のまま渡す', async () => {
    fakePlugin(() => ({ momentary: -30, shortTerm: null, integrated: null, range: null }));
    const service = getService();
    const values: ILoudness[] = [];
    service.loudness.subscribe((v) => values.push(v));

    service.enable();
    await flush();
    await clock.tickAsync(200);
    await flush();

    expect(values.at(-1)).toEqual({ momentary: -30, shortTerm: null, integrated: null, range: null });
  });

  test('enable を繰り返しても計測は作り直さず続ける (パネルの作り直し)', async () => {
    fakePlugin();
    const service = getService();

    service.enable();
    await flush();
    service.enable();
    await flush();
    expect(callsOf('create')).toHaveLength(1);
    expect(callsOf('destroyAll')).toHaveLength(1);
  });

  test('disable で止め、止まった後はポーリングしない', async () => {
    fakePlugin();
    const service = getService();
    service.enable();
    await flush();

    service.disable();
    await flush();
    expect(callsOf('destroy')).toEqual([['destroy', { meterId: 1 }]]);
    expect(mockClose).toHaveBeenCalled();

    const getCount = callsOf('get').length;
    await clock.tickAsync(1000);
    await flush();
    expect(callsOf('get')).toHaveLength(getCount);
  });

  test('パネルを非表示に設定すると止める', async () => {
    fakePlugin();
    const service = getService();
    service.enable();
    await flush();

    service.setShowPanel(false);
    await flush();
    expect(callsOf('destroy')).toEqual([['destroy', { meterId: 1 }]]);
  });

  test('disable の直後に enable したら止めずに続け、止まった後の enable では再開する', async () => {
    fakePlugin();
    const service = getService();

    service.enable();
    await flush();
    service.disable();
    service.enable();
    await flush();
    expect(callsOf('destroy')).toHaveLength(0);
    expect(callsOf('create')).toHaveLength(1);

    service.disable();
    await flush();
    service.enable();
    await flush();
    expect(callsOf('create')).toHaveLength(2);
    await clock.tickAsync(200);
    await flush();
    expect(callsOf('get').at(-1)).toEqual(['get', { meterId: 2 }]);
  });

  test('配信トラックが変わったらメーターを作り直す', async () => {
    fakePlugin();
    const service = getService({ Mode: 'Simple' });

    service.enable();
    await flush();
    expect(callsOf('create')).toEqual([['create', { type: 'track', track: 0 }]]);

    // createSetupFunction は injectee をコピーするので、サービスが参照している方を書き換える
    const output = (service as any).settingsService.state.Output as OutputState;
    output.Mode = 'Advanced';
    output.TrackIndex = 3;
    await clock.tickAsync(200);
    await flush();

    expect(callsOf('destroy')).toEqual([['destroy', { meterId: 1 }]]);
    expect(callsOf('create').at(-1)).toEqual(['create', { type: 'track', track: 2 }]);
    expect(callsOf('get').at(-1)).toEqual(['get', { meterId: 2 }]);
  });
});

describe('offTarget', () => {
  test('配信音声が目標から外れると true、無音 (未確定) の間は保ち、適正になると false', async () => {
    let shortTerm: number | null = -30;
    fakePlugin(() => ({ momentary: -30, shortTerm }));
    const service = getService();
    const values: boolean[] = [];
    service.offTarget.subscribe((v) => values.push(v));

    service.enable();
    await flush();
    await clock.tickAsync(200);
    await flush();
    expect(values.at(-1)).toBe(true);

    shortTerm = null;
    await clock.tickAsync(200);
    await flush();
    expect(values.at(-1)).toBe(true);

    shortTerm = -15;
    await clock.tickAsync(200);
    await flush();
    expect(values).toEqual([false, true, false]);
  });

  test('大きすぎるときも true', async () => {
    fakePlugin(() => ({ momentary: -5, shortTerm: -5 }));
    const service = getService();
    const values: boolean[] = [];
    service.offTarget.subscribe((v) => values.push(v));

    service.enable();
    await flush();
    await clock.tickAsync(200);
    await flush();
    expect(values.at(-1)).toBe(true);
  });
});

describe('プラグインが使えないとき', () => {
  function enoent() {
    return Object.assign(new Error('connect ENOENT \\\\.\\pipe\\NAirLoudness'), { code: 'ENOENT' });
  }

  // 時間を進めて、接続し直し (start) を待つ
  async function advance(ms: number) {
    await clock.tickAsync(ms);
    await flush();
  }

  test('タイムアウトを長めにして呼ぶ', async () => {
    fakePlugin();
    const service = getService();
    service.enable();
    await flush();
    expect(mockCallEx.mock.calls[0]).toEqual(['destroyAll', {}, 5000]);
  });

  test('1回失敗しても使えないとは表示せず、接続し直して計測を始める', async () => {
    fakePlugin(() => ({ momentary: -20, shortTerm: -18 }));
    mockCallEx.mockRejectedValueOnce(enoent());
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    expect(statuses).not.toContain('unavailable');
    expect(mockClose).toHaveBeenCalled();
    expect(callsOf('create')).toHaveLength(0);

    await advance(1000);
    expect(callsOf('create')).toHaveLength(1);
    expect(statuses.at(-1)).toBe('running');

    await advance(200);
    expect(callsOf('get')).toHaveLength(1);
    expect(statuses).not.toContain('unavailable');
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockCaptureMessage).not.toHaveBeenCalled();
  });

  test('3回続けて失敗したら unavailable にして、調査用の情報を付けて Sentry に1回だけ送る', async () => {
    mockCallEx.mockRejectedValue(enoent());
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    await advance(1000);
    expect(statuses).not.toContain('unavailable');
    expect(callsOf('destroyAll')).toHaveLength(2);

    await advance(2000);
    expect(callsOf('destroyAll')).toHaveLength(3);
    expect(statuses.at(-1)).toBe('unavailable');
    expect(mockCaptureException).toHaveBeenCalledTimes(1);

    const error = mockCaptureException.mock.calls[0][0] as Error;
    expect(error.message).toBe('nair-loudness destroyAll: connect ENOENT \\\\.\\pipe\\NAirLoudness');
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(['nair-loudness-unavailable', 'ENOENT']);
    expect(mockScope.setTags).toHaveBeenCalledWith(
      expect.objectContaining({
        'loudness.kind': 'ENOENT',
        'loudness.fn': 'destroyAll',
        'loudness.dllExists': 'true',
        'loudness.pluginLoaded': 'true',
      }),
    );
    expect(mockScope.setExtras).toHaveBeenCalledWith(
      expect.objectContaining({ failures: 3, sinceFirstFailureMs: 3000, sinceFirstEnabledMs: 3000 }),
    );

    // その後も接続し直し続けるが、重複して送らない。再度 enable しても送らない
    await advance(5000);
    expect(callsOf('destroyAll')).toHaveLength(4);
    service.disable();
    service.enable();
    await flush();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toBe('unavailable');
  });

  test('obs64 との接続が切れた後は、unavailable にするが Sentry には送らない', async () => {
    mockCallEx.mockRejectedValue(enoent());
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    // createSetupFunction は injectee をコピーするので、サービスが参照している方を書き換える
    (service as any).obsIpcHealthService.isLost = true;
    await advance(1000);
    await advance(2000);
    expect(statuses.at(-1)).toBe('unavailable');
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  test('間隔を広げながら接続し直し、30秒より広げない', async () => {
    mockCallEx.mockRejectedValue(enoent());
    const service = getService();
    service.enable();
    await flush();

    const expected = [1000, 2000, 5000, 10000, 30000, 30000];
    for (const [i, delay] of expected.entries()) {
      await advance(delay - 1);
      expect(callsOf('destroyAll')).toHaveLength(i + 1);
      await advance(1);
      expect(callsOf('destroyAll')).toHaveLength(i + 2);
    }
  });

  test('タイムアウトは timeout として分ける', async () => {
    mockCallEx.mockRejectedValue(new Error('Request timed out'));
    const service = getService();
    service.enable();
    await flush();
    await advance(1000);
    await advance(2000);

    expect(mockScope.setFingerprint).toHaveBeenCalledWith(['nair-loudness-unavailable', 'timeout']);
  });

  test('使えないと送った後に直ったら、そのことも1回だけ送る', async () => {
    let failing = true;
    fakePlugin(() => ({ momentary: -20 }));
    const plugin = mockCallEx.getMockImplementation()!;
    mockCallEx.mockImplementation(async (fn: string, arg: unknown) => {
      if (failing) throw enoent();
      return plugin(fn, arg);
    });
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    await advance(1000);
    await advance(2000);
    expect(statuses.at(-1)).toBe('unavailable');

    failing = false;
    await advance(5000);
    expect(statuses.at(-1)).toBe('running');
    await advance(200);
    expect(mockCaptureMessage).toHaveBeenCalledWith('nair-loudness recovered after being unavailable');
    // 最初の失敗から、接続し直し (1s + 2s + 5s) と最初のポーリング (200ms) まで
    expect(mockScope.setExtras).toHaveBeenLastCalledWith({ failures: 3, sinceFirstFailureMs: 8200 });

    // もう一度使えなくなって直っても送らない
    failing = true;
    await advance(200);
    await advance(1000);
    await advance(2000);
    failing = false;
    await advance(5000);
    await advance(200);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureMessage).toHaveBeenCalledTimes(1);
  });

  test('ポーリング中にエラーが返ったらメーターを作り直す', async () => {
    let getError = true;
    fakePlugin(() => (getError ? { error: 'meter not found' } : { momentary: -20 }));
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    await advance(200);
    expect(callsOf('get')).toHaveLength(1);
    expect(mockClose).toHaveBeenCalled();

    // 失敗の後は次の接続し直しまでポーリングしない
    await advance(999);
    expect(callsOf('get')).toHaveLength(1);

    getError = false;
    await advance(1);
    expect(callsOf('create')).toHaveLength(2);
    await advance(200);
    expect(callsOf('get').at(-1)).toEqual(['get', { meterId: 2 }]);
    expect(statuses).not.toContain('unavailable');
  });

  test('メーターは作れても値を取れないのが続いたら、使えないと表示する', async () => {
    fakePlugin(() => ({ error: 'meter not found' }));
    const service = getService();
    const statuses: LoudnessStatus[] = [];
    service.status.subscribe((s) => statuses.push(s));

    service.enable();
    await flush();
    await advance(200);
    await advance(1000);
    await advance(200);
    await advance(2000);
    await advance(200);

    expect(statuses.at(-1)).toBe('unavailable');
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(['nair-loudness-unavailable', 'error-response']);
    expect((mockCaptureException.mock.calls[0][0] as Error).message).toBe('nair-loudness get: meter not found');
  });

  test('接続し直しを待っている間に disable したら、接続し直さない', async () => {
    mockCallEx.mockRejectedValue(enoent());
    const service = getService();
    service.enable();
    await flush();

    service.disable();
    await flush();
    await advance(60000);
    expect(callsOf('destroyAll')).toHaveLength(1);
  });
});

describe('targetLufs', () => {
  test('初期値は -15', () => {
    expect(getService().targetLufs).toBe(-15);
  });

  test('有限値だけ受け付ける', () => {
    const service = getService();
    service.setTargetLufs(-14);
    expect(service.targetLufs).toBe(-14);
    service.setTargetLufs(NaN);
    expect(service.targetLufs).toBe(-14);
  });
});

describe('ゲイン', () => {
  type Filter = { name: string; type: string; visible: boolean; settings: { db?: number } };

  function getGainService(filters: Filter[]) {
    const sourceFilters = {
      getFilters: jest.fn(() => filters),
      updateSettings: jest.fn((_id: string, name: string, settings: { db: number }) => {
        filters.find((f) => f.name === name)!.settings = settings;
      }),
      setVisibility: jest.fn((_id: string, name: string, visible: boolean) => {
        filters.find((f) => f.name === name)!.visible = visible;
      }),
      suggestName: jest.fn((_id: string, name: string) => name),
      add: jest.fn((_id: string, type: string, name: string, settings: { db: number }) => {
        filters.push({ name, type, visible: true, settings });
      }),
      setOrder: jest.fn(),
    };
    makeSetup({ Mode: 'Simple' })({ injectee: { SourceFiltersService: sourceFilters } });
    const { LoudnessService } = require('./loudness');
    const service = LoudnessService.instance() as LoudnessService;
    // createSetupFunction は injectee をコピーするので、サービスが参照している方を返す
    return { service, sourceFilters: (service as any).sourceFiltersService as typeof sourceFilters };
  }

  test('ゲインフィルタがなければ 0', () => {
    const { service } = getGainService([]);
    expect(service.getGain('mic')).toBe(0);
  });

  test('先頭のゲインフィルタの値を返し、無効なら 0', () => {
    const filters = [
      { name: 'ノイズ抑制', type: 'noise_suppress_filter', visible: true, settings: {} },
      { name: 'ゲイン', type: 'gain_filter', visible: true, settings: { db: 8 } },
      { name: 'ゲイン 2', type: 'gain_filter', visible: true, settings: { db: 3 } },
    ];
    const { service } = getGainService(filters);
    expect(service.getGain('mic')).toBe(8);
    filters[1].visible = false;
    expect(service.getGain('mic')).toBe(0);
  });

  test('ゲインフィルタがなければ先頭に追加して上げる', () => {
    const filters: Filter[] = [{ name: 'ノイズ抑制', type: 'noise_suppress_filter', visible: true, settings: {} }];
    const { service, sourceFilters } = getGainService(filters);

    expect(service.gainUp('mic')).toBe(6);
    expect(sourceFilters.add).toHaveBeenCalledWith('mic', 'gain_filter', 'filters.gain', { db: 6 });
    expect(sourceFilters.setOrder).toHaveBeenCalledWith('mic', 'filters.gain', -1);
  });

  test('押すたびに次の段階へ上げ、上限では何もしない', () => {
    const { service, sourceFilters } = getGainService([]);

    expect(service.gainUp('mic')).toBe(6);
    expect(service.gainUp('mic')).toBe(12);
    expect(service.gainUp('mic')).toBe(20);
    expect(service.gainUp('mic')).toBeNull();
    expect(service.getGain('mic')).toBe(20);
    expect(sourceFilters.add).toHaveBeenCalledTimes(1);
  });

  test('既存のゲインフィルタは重複して追加せず、無効なら有効にする', () => {
    const filters = [{ name: '自分のゲイン', type: 'gain_filter', visible: false, settings: { db: -3 } }];
    const { service, sourceFilters } = getGainService(filters);

    expect(service.gainUp('mic')).toBe(6);
    expect(sourceFilters.add).not.toHaveBeenCalled();
    expect(sourceFilters.updateSettings).toHaveBeenCalledWith('mic', '自分のゲイン', { db: 6 });
    expect(filters[0].visible).toBe(true);
  });

  test('押すたびに前の段階へ下げ、下限では何もしない', () => {
    const filters = [{ name: 'ゲイン', type: 'gain_filter', visible: true, settings: { db: 6 } }];
    const { service } = getGainService(filters);

    expect(service.gainDown('mic')).toBe(0);
    expect(service.gainDown('mic')).toBe(-6);
    expect(service.gainDown('mic')).toBe(-12);
    expect(service.gainDown('mic')).toBe(-18);
    expect(service.gainDown('mic')).toBeNull();
    expect(service.getGain('mic')).toBe(-18);
  });

  test('ゲインフィルタがなければ下げるときも先頭に追加する', () => {
    const { service, sourceFilters } = getGainService([]);
    expect(service.gainDown('mic')).toBe(-6);
    expect(sourceFilters.add).toHaveBeenCalledWith('mic', 'gain_filter', 'filters.gain', { db: -6 });
  });

  test('オフ (0) にしてもゲインフィルタは削除せず 0 dB に戻す', () => {
    const filters = [{ name: 'ゲイン', type: 'gain_filter', visible: true, settings: { db: 12 } }];
    const { service, sourceFilters } = getGainService(filters);

    service.setGain('mic', 0);
    expect(filters).toHaveLength(1);
    expect(filters[0].settings).toEqual({ db: 0 });
    expect(sourceFilters.add).not.toHaveBeenCalled();
  });

  test('ゲインフィルタがないときにオフにしても追加しない', () => {
    const { service, sourceFilters } = getGainService([]);
    service.setGain('mic', 0);
    expect(sourceFilters.add).not.toHaveBeenCalled();
  });
});
