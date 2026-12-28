import * as FakeTimers from '@sinonjs/fake-timers';
import { jest_fn } from 'util/jest_fn';
import { createSetupFunction } from 'util/test-setup';

import { MAX_PROGRAM_DURATION_SECONDS } from './nicolive-constants';
import type {
  INicoliveProgramState,
  NicoliveProgramService as NicoliveProgramServiceType,
  Schedule,
} from './nicolive-program';
import { calcServerClockOffsetSec, type NicoliveClient } from './NicoliveClient';
import { ProgramInfo } from './ResponseTypes';

const rooms: ProgramInfo['data']['rooms'] = [{ viewUri: 'https://example.com/lv1' }];

const schedules: Dictionary<Schedule> = {
  ch: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'ch1',
    status: 'onAir',
    testBeginAt: 0,
    onAirBeginAt: 100,
    onAirEndAt: 150,
  },
  onAir: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'co1',
    status: 'onAir',
    testBeginAt: 0,
    onAirBeginAt: 100,
    onAirEndAt: 150,
  },
  test: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'co1',
    status: 'test',
    testBeginAt: 0,
    onAirBeginAt: 100,
    onAirEndAt: 150,
  },
  end: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'co1',
    status: 'end',
    testBeginAt: 0,
    onAirBeginAt: 100,
    onAirEndAt: 150,
  },
  reserved1: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'co1',
    status: 'reserved',
    testBeginAt: 0,
    onAirBeginAt: 150,
    onAirEndAt: 200,
  },
  reserved2: {
    nicoliveProgramId: 'lv1',
    socialGroupId: 'co1',
    status: 'reserved',
    testBeginAt: 0,
    onAirBeginAt: 250,
    onAirEndAt: 300,
  },
};

const programs: Dictionary<Partial<ProgramInfo['data']>> = {
  test: {
    status: schedules.test.status,
    title: '番組タイトル',
    description: '番組詳細情報',
    beginAt: schedules.test.onAirBeginAt,
    endAt: schedules.test.onAirEndAt,
    vposBaseAt: schedules.test.onAirBeginAt,
    isMemberOnly: true,
    rooms,
  },
  onAir: {
    status: schedules.onAir.status,
    title: '番組タイトル',
    description: '番組詳細情報',
    beginAt: schedules.onAir.onAirBeginAt,
    endAt: schedules.onAir.onAirEndAt,
    vposBaseAt: schedules.onAir.onAirBeginAt,
    isMemberOnly: true,
    rooms,
  },
};

// fetchProgramPassword でパスワードが設定されていない番組のエラー値
const PROGRAM_PASSWORD_NOT_SET = {
  meta: { status: 404, errorCode: 'NOT_PASSWORD_PROGRAM' },
} as const;

const setup = createSetupFunction({
  state: {
    NicoliveProgramService: {
      programID: 'lv1',
    },
  },
  injectee: {
    NicoliveProgramStateService: {
      updated: {
        subscribe() {},
      },
      state: {
        onecommeRelation: { use: false },
      },
    },
    UserService: {
      userLoginState: {
        subscribe() {},
      },
      isLoggedIn: () => true,
    },
    CustomizationService: {
      settingsChanged: {
        subscribe() {},
      },
      state: {},
    },
  },
});

jest.mock('services/user', () => ({ UserService: {} }));
jest.mock('services/nicolive-program/state', () => ({ NicoliveProgramStateService: {} }));
jest.mock('services/i18n', () => ({
  $t: (x: any) => x,
}));
jest.mock('util/menus/Menu', () => ({}));
jest.mock('@electron/remote', () => ({
  BrowserWindow: jest.fn().mockName('BrowserWindow'),
}));

beforeEach(() => {
  jest.doMock('services/core/stateful-service');
  jest.doMock('services/core/injector');
});

afterEach(() => {
  jest.resetModules();
});

function setupInstance(options: { mockSetState: boolean } = { mockSetState: false }) {
  const NicoliveProgramService = require('./nicolive-program')
    .NicoliveProgramService as typeof NicoliveProgramServiceType;
  const instance = NicoliveProgramService.instance() as NicoliveProgramServiceType;
  const setState = jest.fn().mockName('setState');
  if (options.mockSetState) {
    (instance as any).setState = setState; // private method
  }

  return { NicoliveProgramService, instance, setState };
}

test('get instance', () => {
  setup();
  const { NicoliveProgramService } = setupInstance();
  expect(NicoliveProgramService.instance()).toBeInstanceOf(NicoliveProgramService);
});

test('isProgramExtendable', () => {
  setup();
  const { NicoliveProgramService } = setupInstance();
  const { isProgramExtendable } = NicoliveProgramService;
  const initialState = NicoliveProgramService.initialState;

  const SAFE_TIME = MAX_PROGRAM_DURATION_SECONDS - 30 * 60;
  expect(
    isProgramExtendable({ ...initialState, status: 'reserved', startTime: 0, endTime: SAFE_TIME }),
  ).toBe(false);
  expect(
    isProgramExtendable({ ...initialState, status: 'test', startTime: 0, endTime: SAFE_TIME }),
  ).toBe(false);
  expect(
    isProgramExtendable({ ...initialState, status: 'onAir', startTime: 0, endTime: SAFE_TIME }),
  ).toBe(true);
  expect(
    isProgramExtendable({ ...initialState, status: 'end', startTime: 0, endTime: SAFE_TIME }),
  ).toBe(false);
  expect(
    isProgramExtendable({
      ...initialState,
      status: 'onAir',
      startTime: 0,
      endTime: MAX_PROGRAM_DURATION_SECONDS,
    }),
  ).toBe(false);
});

test('findSuitableProgram', () => {
  setup();
  const { NicoliveProgramService } = setupInstance();
  const { findSuitableProgram } = NicoliveProgramService;

  const { ch, reserved1, reserved2, test, onAir, end } = schedules;

  expect(findSuitableProgram([])).toBeNull();
  expect(findSuitableProgram([ch])).toBeNull();
  expect(findSuitableProgram([end])).toBeNull();
  expect(findSuitableProgram([ch, test])).toBe(test);
  expect(findSuitableProgram([ch, onAir])).toBe(onAir);
  expect(findSuitableProgram([ch, reserved1])).toBe(reserved1);
  expect(findSuitableProgram([ch, reserved1, test])).toBe(test);
  expect(findSuitableProgram([ch, reserved1, onAir])).toBe(onAir);
  expect(findSuitableProgram([reserved1, reserved2])).toBe(reserved1);
  expect(findSuitableProgram([reserved2, reserved1])).toBe(reserved1);
  expect(findSuitableProgram([reserved2])).toBe(reserved2);
});

test.each([
  ['CREATED', 2],
  ['RESERVED', 0],
  ['OTHER', 0],
])('createProgram with %s', async (result: string, fetchProgramCalled: number) => {
  setup();
  const { instance } = setupInstance();

  let resolved!: (value: string) => void;
  const promise = new Promise<string>((r) => {
    resolved = r;
  });
  instance.client.createProgram = jest
    .fn()
    .mockName('client.createProgram')
    .mockResolvedValue(promise);
  instance.fetchProgram = jest.fn().mockName('fetchProgram');

  // 二重に呼べることを確認
  const firstCall = instance.createProgram();
  const secondCall = instance.createProgram();
  resolved(result);
  await expect(firstCall).resolves.toBe(result);
  await expect(secondCall).resolves.toBe(result);
  expect(instance.client.createProgram).toHaveBeenCalledTimes(2);
  expect(instance.fetchProgram).toHaveBeenCalledTimes(fetchProgramCalled);
});

test.each([
  ['EDITED', 1],
  ['OTHER', 0],
])('editProgram with %s', async (result: string, refreshProgramCalled: number) => {
  setup();
  const { instance } = setupInstance();

  instance.client.editProgram = jest.fn().mockName('editProgram').mockResolvedValue(result);
  instance.refreshProgram = jest.fn().mockName('refreshProgram');

  await expect(instance.editProgram()).resolves.toBe(result);
  expect(instance.client.editProgram).toHaveBeenCalledTimes(1);
  expect(instance.refreshProgram).toHaveBeenCalledTimes(refreshProgramCalled);
});

test('fetchProgramで結果が空ならエラー', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.fetchProgramSchedules = jest
    .fn()
    .mockName('fetchProgramSchedules')
    .mockResolvedValue({ ok: true, value: [] });

  await expect(instance.fetchProgram()).rejects.toMatchInlineSnapshot(`
NicoliveFailure {
  "additionalMessage": "",
  "errorCode": "",
  "failureKind": undefined,
  "method": "fetchProgram",
  "reason": "no_suitable_program",
  "route": undefined,
  "type": "logic",
}
`);
  expect(instance.client.fetchProgramSchedules).toHaveBeenCalledTimes(1);
  expect(setState).toHaveBeenCalledTimes(3);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isFetching": true,
        },
      ],
      [
        {
          "status": "end",
        },
      ],
      [
        {
          "isFetching": false,
        },
      ],
    ]
  `);
});

describe('fetchScheduleSummary', () => {
  const sched = (id: string, status: string, begin = 100) => ({
    nicoliveProgramId: id,
    testBeginAt: begin - 10,
    onAirBeginAt: begin,
    onAirEndAt: begin + 1000,
    socialGroupId: 'co1',
    status,
  });

  function prepare(schedules: any[], infoStatus: Record<string, string>) {
    setup();
    const { instance } = setupInstance({ mockSetState: true });
    instance.client.fetchProgramSchedules = jest.fn().mockResolvedValue({ ok: true, value: schedules });
    instance.client.fetchProgram = jest.fn().mockImplementation(async (id: string) => ({
      ok: true,
      value: { title: `title-${id}`, status: infoStatus[id] },
    }));
    return instance;
  }

  test('放送中と直近の予約番組を返す', async () => {
    const instance = prepare(
      [sched('lv1', 'onAir'), sched('lv3', 'reserved', 300), sched('lv2', 'reserved', 200)],
      { lv1: 'onAir', lv2: 'reserved', lv3: 'reserved' },
    );

    const result = await instance.fetchScheduleSummary();

    expect(result.current?.nicoliveProgramId).toBe('lv1');
    expect(result.current?.title).toBe('title-lv1');
    expect(result.reserved?.nicoliveProgramId).toBe('lv2');
  });

  test('番組表が放送中でも番組情報が終了済みなら除外する', async () => {
    const instance = prepare([sched('lv1', 'onAir')], { lv1: 'end' });

    const result = await instance.fetchScheduleSummary();

    expect(result).toEqual({ current: null, reserved: null });
  });

  test('番組表が test でも番組情報が reserved なら予約番組として返す', async () => {
    const instance = prepare([sched('lv1', 'test', 1000)], { lv1: 'reserved' });

    const result = await instance.fetchScheduleSummary();

    expect(result.current).toBeNull();
    expect(result.reserved?.nicoliveProgramId).toBe('lv1');
    expect(result.reserved?.status).toBe('reserved');
  });

  test('番組表が test で番組情報も test なら現在の番組として返す', async () => {
    const instance = prepare([sched('lv1', 'test', 1000)], { lv1: 'test' });

    const result = await instance.fetchScheduleSummary();

    expect(result.current?.nicoliveProgramId).toBe('lv1');
    expect(result.reserved).toBeNull();
  });

  test('番組表が reserved でも番組情報が test なら現在の番組として返し、後続の予約番組も探す', async () => {
    const instance = prepare(
      [sched('lv1', 'reserved', 100), sched('lv2', 'reserved', 200)],
      { lv1: 'test', lv2: 'reserved' },
    );

    const result = await instance.fetchScheduleSummary();

    expect(result.current?.nicoliveProgramId).toBe('lv1');
    expect(result.reserved?.nicoliveProgramId).toBe('lv2');
  });

  test('テスト期間の予約番組と、より遅い予約番組なら早い方を予約として返す', async () => {
    const instance = prepare(
      [sched('lv1', 'test', 100), sched('lv2', 'reserved', 200)],
      { lv1: 'reserved', lv2: 'reserved' },
    );

    const result = await instance.fetchScheduleSummary();

    expect(result.current).toBeNull();
    expect(result.reserved?.nicoliveProgramId).toBe('lv1');
  });

  const notFound = { ok: false, value: { meta: { status: 404 } }, diag: { httpStatus: 404 } };

  test('番組情報が404(削除済み)の予約番組は除外し、次の予約番組を返す', async () => {
    const instance = prepare(
      [sched('lv1', 'reserved', 100), sched('lv2', 'reserved', 200)],
      { lv2: 'reserved' },
    );
    (instance.client.fetchProgram as jest.Mock).mockImplementation(async (id: string) =>
      id === 'lv1' ? notFound : { ok: true, value: { title: `title-${id}`, status: 'reserved' } },
    );

    const result = await instance.fetchScheduleSummary();

    expect(result.reserved?.nicoliveProgramId).toBe('lv2');
  });

  test('削除済みの予約番組しかなければ予約なしになる', async () => {
    const instance = prepare([sched('lv1', 'reserved')], {});
    (instance.client.fetchProgram as jest.Mock).mockResolvedValue(notFound);

    const result = await instance.fetchScheduleSummary();

    expect(result).toEqual({ current: null, reserved: null });
  });

  test.each([
    ['5xx', { ok: false, value: { meta: { status: 503 } }, diag: { httpStatus: 503 } }],
    ['通信失敗', { ok: false, value: new Error('network'), diag: { failureKind: 'network_error' } }],
  ])('番組情報の取得が%sで失敗しても番組表の情報で表示する', async (_name, failure) => {
    const instance = prepare([sched('lv1', 'reserved')], {});
    (instance.client.fetchProgram as jest.Mock).mockResolvedValue(failure);

    const result = await instance.fetchScheduleSummary();

    expect(result.reserved?.nicoliveProgramId).toBe('lv1');
    expect(result.reserved?.title).toBeUndefined();
  });

  test('番組表レスポンスの Date からサーバー時刻補正を反映する', async () => {
    const SERVER_NOW = 1_000_000;
    const OFFSET = 5; // clientが5秒進んでいる
    jest.spyOn(Date, 'now').mockReturnValue(SERVER_NOW + OFFSET * 1000);
    const instance = prepare([], {});
    (instance.client.fetchProgramSchedules as jest.Mock).mockResolvedValue({
      ok: true,
      value: [],
      serverDateMs: SERVER_NOW,
    });

    await instance.fetchScheduleSummary();

    expect((instance as any).setState).toHaveBeenCalledWith({ serverClockOffsetSec: OFFSET });
  });

  test('番組表レスポンスに Date がなければサーバー時刻補正を変更しない', async () => {
    const instance = prepare([], {});

    await instance.fetchScheduleSummary();

    expect((instance as any).setState).not.toHaveBeenCalled();
  });
});

test('fetchProgram:testのときはshowPlaceholderをtrueにする', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.fetchProgramSchedules = jest
    .fn()
    .mockResolvedValue({ ok: true, value: [schedules.test] });
  instance.client.fetchProgram = jest
    .fn()
    .mockName('fetchProgram')
    .mockResolvedValue({ ok: true, value: programs.test });
  instance.client.fetchProgramPassword = jest
    .fn()
    .mockName('fetchProgramPassword')
    .mockResolvedValue({
      ok: false,
      value: PROGRAM_PASSWORD_NOT_SET,
    });

  await expect(instance.fetchProgram()).resolves.toBeUndefined();
  expect(instance.client.fetchProgramSchedules).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isFetching": true,
        },
      ],
      [
        {
          "description": "番組詳細情報",
          "endTime": 150,
          "isMemberOnly": true,
          "programID": "lv1",
          "serverClockOffsetSec": 0,
          "startTime": 100,
          "status": "test",
          "title": "番組タイトル",
          "viewUri": "https://example.com/lv1",
          "vposBaseTime": 100,
        },
      ],
      [
        {
          "showPlaceholder": true,
        },
      ],
      [
        {
          "isFetching": false,
        },
      ],
    ]
  `);
});

test('fetchProgram:成功', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.fetchProgramSchedules = jest
    .fn()
    .mockResolvedValue({ ok: true, value: [schedules.onAir] });
  instance.client.fetchProgram = jest
    .fn()
    .mockName('fetchProgram')
    .mockResolvedValue({ ok: true, value: programs.onAir });
  instance.client.fetchProgramPassword = jest
    .fn()
    .mockName('fetchProgramPassword')
    .mockResolvedValue({
      ok: true,
      value: { password: 'password' },
    });

  // TODO: StatefulServiceのモックをVue非依存にする

  await expect(instance.fetchProgram()).resolves.toBeUndefined();
  expect(instance.client.fetchProgramSchedules).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isFetching": true,
        },
      ],
      [
        {
          "description": "番組詳細情報",
          "endTime": 150,
          "isMemberOnly": true,
          "password": "password",
          "programID": "lv1",
          "serverClockOffsetSec": 0,
          "startTime": 100,
          "status": "onAir",
          "title": "番組タイトル",
          "viewUri": "https://example.com/lv1",
          "vposBaseTime": 100,
        },
      ],
      [
        {
          "isFetching": false,
        },
      ],
    ]
  `);
});

test('fetchProgramで番組があったが取りに行ったらエラー', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });
  const value = { meta: { status: 404 } };

  instance.client.fetchProgramSchedules = jest
    .fn()
    .mockResolvedValue({ ok: true, value: [schedules.onAir] });
  instance.client.fetchProgram = jest.fn().mockName('fetchProgram').mockResolvedValue({
    ok: false,
    value,
  });

  await expect(instance.fetchProgram()).rejects.toMatchInlineSnapshot(`
NicoliveFailure {
  "additionalMessage": "",
  "errorCode": "",
  "failureKind": undefined,
  "method": "fetchProgram",
  "reason": "404",
  "route": undefined,
  "type": "http_error",
}
`);
  expect(instance.client.fetchProgramSchedules).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(setState).toHaveBeenCalledTimes(2);
});

test('fetchProgramでコミュ情報がエラーでも番組があったら先に進む', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.fetchProgramSchedules = jest
    .fn()
    .mockResolvedValue({ ok: true, value: [schedules.onAir] });
  instance.client.fetchProgram = jest.fn().mockName('fetchProgram').mockResolvedValue({
    ok: true,
    value: programs.onAir,
  });
  instance.client.fetchProgramPassword = jest
    .fn()
    .mockName('fetchProgramPassword')
    .mockResolvedValue({
      ok: false,
      value: PROGRAM_PASSWORD_NOT_SET,
    });

  await expect(instance.fetchProgram()).resolves.toBeUndefined();
  expect(instance.client.fetchProgramSchedules).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isFetching": true,
        },
      ],
      [
        {
          "description": "番組詳細情報",
          "endTime": 150,
          "isMemberOnly": true,
          "programID": "lv1",
          "serverClockOffsetSec": 0,
          "startTime": 100,
          "status": "onAir",
          "title": "番組タイトル",
          "viewUri": "https://example.com/lv1",
          "vposBaseTime": 100,
        },
      ],
      [
        {
          "isFetching": false,
        },
      ],
    ]
  `);
});

test('refreshProgram:成功', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.fetchProgram = jest
    .fn()
    .mockName('fetchProgram')
    .mockResolvedValue({ ok: true, value: programs.onAir });

  await expect(instance.refreshProgram()).resolves.toBeUndefined();
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledWith('lv1');
  expect(setState).toHaveBeenCalledTimes(1);
  expect(setState.mock.calls[0]).toMatchInlineSnapshot(`
    [
      {
        "description": "番組詳細情報",
        "endTime": 150,
        "isMemberOnly": true,
        "serverClockOffsetSec": 0,
        "startTime": 100,
        "status": "onAir",
        "title": "番組タイトル",
        "viewUri": "https://example.com/lv1",
      },
    ]
  `);
});

test('refreshProgram: viewUri が同じでも setState は1回のみ（viewUri リセットトリックなし）', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  // 初期状態として status と viewUri を設定（配信中で接続済みの状態）
  (instance as any).state = {
    ...(instance as any).state,
    status: 'onAir',
    viewUri: 'https://example.com/lv1',
  };

  instance.client.fetchProgram = jest
    .fn()
    .mockName('fetchProgram')
    .mockResolvedValue({ ok: true, value: programs.onAir });

  await expect(instance.refreshProgram()).resolves.toBeUndefined();
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  // viewUri リセットトリックが削除されたため、viewUri が同じでも setState は1回のみ
  expect(setState).toHaveBeenCalledTimes(1);
  expect(setState.mock.calls[0][0]).not.toHaveProperty('viewUri', '');
});

test('refreshProgram:失敗', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });
  const value = { meta: { status: 500 } };

  instance.client.fetchProgram = jest
    .fn()
    .mockName('fetchProgram')
    .mockResolvedValue({ ok: false, value });

  await expect(instance.refreshProgram()).rejects.toMatchInlineSnapshot(`
NicoliveFailure {
  "additionalMessage": "",
  "errorCode": "",
  "failureKind": undefined,
  "method": "fetchProgram",
  "reason": "500",
  "route": undefined,
  "type": "http_error",
}
`);
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.fetchProgram).toHaveBeenCalledWith('lv1');
  expect(setState).not.toHaveBeenCalled();
});

test('endProgram:成功', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.endProgram = jest
    .fn()
    .mockName('endProgram')
    .mockResolvedValue({ ok: true, value: { end_time: 125 } });

  await expect(instance.endProgram()).resolves.toBeUndefined();
  expect(instance.client.endProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.endProgram).toHaveBeenCalledWith('lv1');
  expect(setState).toHaveBeenCalledTimes(3);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isEnding": true,
        },
      ],
      [
        {
          "endTime": 125,
          "status": "end",
        },
      ],
      [
        {
          "isEnding": false,
        },
      ],
    ]
  `);
});

test('endProgram:失敗', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  const value = { meta: { status: 500 } };
  instance.client.endProgram = jest
    .fn()
    .mockName('endProgram')
    .mockResolvedValue({ ok: false, value });

  await expect(instance.endProgram()).rejects.toMatchInlineSnapshot(`
NicoliveFailure {
  "additionalMessage": "",
  "errorCode": "",
  "failureKind": undefined,
  "method": "endProgram",
  "reason": "500",
  "route": undefined,
  "type": "http_error",
}
`);
  expect(instance.client.endProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.endProgram).toHaveBeenCalledWith('lv1');
  expect(setState).toHaveBeenCalledTimes(2);
});

test('releaseProgram: programInitialStateでsetStateを呼ぶ', () => {
  setup();
  const { NicoliveProgramService, instance, setState } = setupInstance({ mockSetState: true });

  instance.releaseProgram();

  expect(setState).toHaveBeenCalledTimes(1);
  expect(setState).toHaveBeenCalledWith(NicoliveProgramService.programInitialState);
});

test('extendProgram:成功', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  instance.client.extendProgram = jest
    .fn()
    .mockResolvedValue({ ok: true, value: { end_time: 125 } });

  await expect(instance.extendProgram()).resolves.toBeUndefined();
  expect(instance.client.extendProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.extendProgram).toHaveBeenCalledWith('lv1');
  expect(setState).toHaveBeenCalledTimes(3);
  expect(setState.mock.calls).toMatchInlineSnapshot(`
    [
      [
        {
          "isExtending": true,
        },
      ],
      [
        {
          "endTime": 125,
        },
      ],
      [
        {
          "isExtending": false,
        },
      ],
    ]
  `);
});

test('extendProgram:失敗', async () => {
  setup();
  const { instance, setState } = setupInstance({ mockSetState: true });

  const value = { meta: { status: 500 } };
  instance.client.extendProgram = jest
    .fn()
    .mockName('extendProgram')
    .mockResolvedValue({ ok: false, value });

  await expect(instance.extendProgram()).rejects.toMatchInlineSnapshot(`
NicoliveFailure {
  "additionalMessage": "",
  "errorCode": "",
  "failureKind": undefined,
  "method": "extendProgram",
  "reason": "500",
  "route": undefined,
  "type": "http_error",
}
`);
  expect(instance.client.extendProgram).toHaveBeenCalledTimes(1);
  expect(instance.client.extendProgram).toHaveBeenCalledWith('lv1');
  expect(setState).toHaveBeenCalledTimes(2);
});

describe('refreshProgramStatusTimer', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('終了予定時刻より前の再取得では404でも放送中のままにする', async () => {
    setup({ state: { NicoliveProgramService: { status: 'onAir', startTime: 100, endTime: 150 } } });
    const { instance } = setupInstance();
    jest.spyOn(instance, 'correctedNowMs').mockReturnValue(149_000);
    instance.client.fetchProgram = jest.fn().mockResolvedValue({
      ok: false, value: { meta: { status: 404 } }, diag: { httpStatus: 404 },
    });

    await expect(instance.refreshProgram()).rejects.toMatchObject({ reason: '404' });
    expect(instance.state.status).toBe('onAir');
  });

  test.each([
    { name: '終了通知後の404なら終了予定時刻より前でも終了扱いにする', httpStatus: 404, update: {}, expected: 'end' },
    { name: '終了通知後なら一時的なサーバーエラーでも終了扱いにする', httpStatus: 503, update: {}, expected: 'end' },
    { name: '終了通知後でも応答前に切り替えた別番組は終了扱いにしない', httpStatus: 404, update: { programID: 'lv2' }, expected: 'onAir' },
  ])('$name', async ({ httpStatus, update, expected }) => {
    setup({ state: { NicoliveProgramService: { status: 'onAir', startTime: 100, endTime: 150 } } });
    const { instance } = setupInstance();
    jest.spyOn(instance, 'correctedNowMs').mockReturnValue(120_000);
    instance.client.fetchProgram = jest.fn().mockImplementation(async () => {
      instance.state = { ...instance.state, ...update };
      return { ok: false, value: { meta: { status: httpStatus } }, diag: { httpStatus } };
    });

    await expect(instance.refreshProgram({ endedNotified: true })).rejects.toMatchObject({
      reason: String(httpStatus),
    });
    expect(instance.state.status).toBe(expected);
  });

  test.each([
    { name: '終了予定時刻に404なら番組を終了扱いにする', httpStatus: 404, update: {}, expected: 'end' },
    { name: '一時的なサーバーエラーでは終了扱いにしない', httpStatus: 503, update: {}, expected: 'onAir' },
    { name: '応答前に延長した番組は終了扱いにしない', httpStatus: 404, update: { endTime: 180 }, expected: 'onAir' },
    { name: '応答前に切り替えた別番組は終了扱いにしない', httpStatus: 404, update: { programID: 'lv2' }, expected: 'onAir' },
  ])('$name', async ({ httpStatus, update, expected }) => {
    const clock = FakeTimers.install({ now: 149_000 });
    try {
      setup({ state: { NicoliveProgramService: { status: 'onAir', startTime: 100, endTime: 150 } } });
      const { instance, NicoliveProgramService } = setupInstance();
      instance.client.fetchProgram = jest.fn().mockImplementation(async () => {
        instance.state = { ...instance.state, ...update };
        return { ok: false, value: { meta: { status: httpStatus } }, diag: { httpStatus } };
      });

      instance.refreshProgramStatusTimer(NicoliveProgramService.initialState, instance.state);
      await clock.tickAsync((1 + NicoliveProgramService.TIMER_PADDING_SECONDS) * 1000);

      expect(instance.client.fetchProgram).toHaveBeenCalledWith('lv1');
      expect(instance.state.status).toBe(expected);
    } finally {
      clock.uninstall();
    }
  });

  const suites: {
    name: string;
    prev: Partial<INicoliveProgramState> | null;
    next: Partial<INicoliveProgramState> | null;
    result: 'REFRESH' | 'STOP' | 'NOOP';
  }[] = [
    {
      name: '初期状態から予約状態の番組を開くとタイマーを更新する',
      prev: null,
      next: { status: 'reserved', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: '初期状態からテスト状態の番組を開くとタイマーを更新する',
      prev: null,
      next: { status: 'test', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: '初期状態から放送中状態の番組を開くとタイマーを更新する',
      prev: null,
      next: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: '初期状態から終了状態の番組を開くとタイマーは止まったまま',
      prev: null,
      next: { status: 'end', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'NOOP',
    },
    {
      name: '終了状態から予約状態になったらタイマーを更新する',
      prev: { status: 'end', programID: 'lv0', startTime: 20, endTime: 30 },
      next: { status: 'reserved', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: '予約状態なら毎回タイマーを更新する(30分前境界超え対策)',
      prev: { status: 'reserved', programID: 'lv1', startTime: 30 * 60 - 1, endTime: 300 },
      next: { status: 'reserved', programID: 'lv1', startTime: 30 * 60 - 1, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: '予約状態から放送中状態になったらタイマーを更新する',
      prev: { status: 'reserved', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: 'テスト状態から放送中状態になったらタイマーを更新する',
      prev: { status: 'test', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'REFRESH',
    },
    {
      name: 'テスト状態から終了状態になったらタイマーを止める',
      prev: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'end', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'STOP',
    },
    {
      name: '放送中に終了時間が変わったらタイマーを更新する',
      prev: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 350 },
      result: 'REFRESH',
    },
    {
      name: '何も変わらなければ何もしない',
      prev: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      result: 'NOOP',
    },
    // 以下、N Air外部で状態を操作した場合に壊れないことを保証したい
    {
      name: '予約状態から別番組の予約状態になったらタイマーを更新する',
      prev: { status: 'reserved', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'reserved', programID: 'lv2', startTime: 500, endTime: 600 },
      result: 'REFRESH',
    },
    {
      name: 'テスト状態から別番組のテスト状態になったらタイマーを更新する',
      prev: { status: 'test', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'test', programID: 'lv2', startTime: 500, endTime: 600 },
      result: 'REFRESH',
    },
    {
      name: '放送中状態から別番組の放送中状態になったらタイマーを更新する',
      prev: { status: 'onAir', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'onAir', programID: 'lv2', startTime: 500, endTime: 600 },
      result: 'REFRESH',
    },
    {
      name: '終了状態から別番組の終了状態になってもタイマーは止まったまま',
      prev: { status: 'end', programID: 'lv1', startTime: 200, endTime: 300 },
      next: { status: 'end', programID: 'lv2', startTime: 500, endTime: 600 },
      result: 'NOOP',
    },
  ];

  for (const suite of suites) {
    test(suite.name, () => {
      setup();
      const { instance } = setupInstance();

      jest.spyOn(window, 'setTimeout').mockImplementation(jest.fn().mockName('setTimeout'));
      jest.spyOn(window, 'clearTimeout').mockImplementation(jest.fn().mockName('clearTimeout'));
      jest.spyOn(Date, 'now').mockImplementation(jest.fn().mockName('now').mockReturnValue(50));

      const state = instance.state;

      instance.refreshProgramStatusTimer({ ...state, ...suite.prev }, { ...state, ...suite.next });
      switch (suite.result) {
        case 'REFRESH':
          expect(window.clearTimeout).toHaveBeenCalledTimes(1);
          expect(window.clearTimeout).toHaveBeenCalledWith(0);
          expect(window.setTimeout).toHaveBeenCalledTimes(1);
          expect(window.setTimeout).toHaveBeenCalledWith(expect.anything(), expect.anything());
          break;
        case 'STOP':
          expect(window.clearTimeout).toHaveBeenCalledTimes(1);
          expect(window.clearTimeout).toHaveBeenCalledWith(0);
          expect(window.setTimeout).not.toHaveBeenCalled();
          break;
        case 'NOOP':
          break;
      }
    });
  }
});

describe('refreshAutoExtensionTimer', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const suites: {
    name: string;
    prev: Partial<INicoliveProgramState> | null;
    next: Partial<INicoliveProgramState> | null;
    now: number;
    result: 'IMMEDIATE' | 'WAIT' | 'NOOP' | 'CLEAR';
  }[] = [
    {
      name: '初期値から遷移して延長が有効なとき放送中番組を取得して終了5分前を切っていると即延長する',
      prev: null,
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: 25 * 60,
      result: 'IMMEDIATE',
    },
    {
      name: '初期値から遷移して延長が無効なとき放送中番組を取得して終了5分前を切っていても何もしない',
      prev: null,
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: false,
      },
      now: 25 * 60,
      result: 'NOOP',
    },
    {
      name: '初期値から遷移して延長が有効なとき放送中番組を取得して終了5分前より前ならタイマーをセットする',
      prev: null,
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: 24 * 60,
      result: 'WAIT',
    },
    {
      name: '初期値から遷移して延長が無効なとき放送中番組を取得して終了5分前より前で何もしない',
      prev: null,
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: false,
      },
      now: 24 * 60,
      result: 'NOOP',
    },
    {
      name: '初期値から遷移して延長が有効なとき放送中番組でないなら何もしない',
      prev: null,
      next: {
        status: 'test',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: -30 * 60,
      result: 'NOOP',
    },
    {
      name: '初期値から遷移して延長が無効なとき放送中番組でないなら何もしない',
      prev: null,
      next: {
        status: 'test',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: false,
      },
      now: -30 * 60,
      result: 'NOOP',
    },
    {
      name: '延長完了したらタイマーをセットする',
      prev: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 60 * 60,
        autoExtensionEnabled: true,
      },
      now: 25 * 60,
      result: 'WAIT',
    },
    {
      name: '終了時刻が変わって延長上限に当たったらタイマーをクリアする',
      prev: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 330 * 60,
        autoExtensionEnabled: true,
      },
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 360 * 60,
        autoExtensionEnabled: true,
      },
      now: 325 * 60,
      result: 'CLEAR',
    },
    {
      name: '放送開始したらタイマーをセットする',
      prev: {
        status: 'test',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: 0,
      result: 'WAIT',
    },
    {
      name: '放送終了したらタイマーをクリアする',
      prev: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      next: {
        status: 'end',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: 30 * 60,
      result: 'CLEAR',
    },
    {
      name: '自動延長を有効にしたらタイマーをセットする',
      prev: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: false,
      },
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      now: 24 * 60,
      result: 'WAIT',
    },
    {
      name: '自動延長を切ったらタイマーをクリアする',
      prev: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: true,
      },
      next: {
        status: 'onAir',
        programID: 'lv1',
        startTime: 0,
        endTime: 30 * 60,
        autoExtensionEnabled: false,
      },
      now: 24 * 60,
      result: 'CLEAR',
    },
  ];

  for (const suite of suites) {
    test(suite.name, () => {
      setup();
      const { instance } = setupInstance();

      jest.spyOn(window, 'setTimeout').mockImplementation(jest.fn().mockName('setTimeout'));
      jest.spyOn(window, 'clearTimeout').mockImplementation(jest.fn().mockName('clearTimeout'));
      jest.spyOn(Date, 'now').mockImplementation(
        jest
          .fn()
          .mockName('now')
          .mockReturnValue(suite.now * 1000),
      );

      instance.client.extendProgram = jest
        .fn()
        .mockName('extendProgram')
        .mockResolvedValue({ ok: true, value: { end_time: suite.next?.endTime ?? 0 } });
      const state = instance.state;

      instance.refreshAutoExtensionTimer({ ...state, ...suite.prev }, { ...state, ...suite.next });
      switch (suite.result) {
        case 'IMMEDIATE':
          expect(window.clearTimeout).toHaveBeenCalledTimes(1);
          expect(window.clearTimeout).toHaveBeenCalledWith(0);
          expect(window.setTimeout).not.toHaveBeenCalled();
          expect(instance.client.extendProgram).toHaveBeenCalledTimes(1);
          expect(instance.client.extendProgram).toHaveBeenCalledWith('lv1');
          break;
        case 'WAIT':
          expect(window.clearTimeout).toHaveBeenCalledTimes(1);
          expect(window.clearTimeout).toHaveBeenCalledWith(0);
          expect(window.setTimeout).toHaveBeenCalledTimes(1);
          expect(window.setTimeout).toHaveBeenCalledWith(expect.anything(), expect.anything());
          expect(instance.client.extendProgram).not.toHaveBeenCalled();
          break;
        case 'NOOP':
          expect(window.clearTimeout).not.toHaveBeenCalled();
          expect(window.setTimeout).not.toHaveBeenCalled();
          expect(instance.client.extendProgram).not.toHaveBeenCalled();
          break;
        case 'CLEAR':
          expect(window.clearTimeout).toHaveBeenCalledTimes(1);
          expect(window.clearTimeout).toHaveBeenCalledWith(0);
      }
    });
  }
});

test('serverClockOffsetSec に基づいて correctedNowMs が計算される', async () => {
  setup();
  const { instance } = setupInstance();

  const SERVER_NOW = 0;
  const OFFSET = 5; // clientが5秒進んでいる
  const CLIENT_NOW = SERVER_NOW + OFFSET * 1000;
  jest.spyOn(Date, 'now').mockImplementation(jest.fn().mockName('now').mockReturnValue(CLIENT_NOW));
  jest.spyOn(window, 'setTimeout').mockImplementation(jest.fn().mockName('setTimeout'));
  jest.spyOn(window, 'clearTimeout').mockImplementation(jest.fn().mockName('clearTimeout'));

  instance.client.fetchProgram = jest_fn<NicoliveClient['fetchProgram']>().mockResolvedValue({
    ok: true,
    value: {
      status: 'end',
      rooms: [],
    } as unknown as ProgramInfo['data'],
    serverDateMs: SERVER_NOW,
  });
  expect(calcServerClockOffsetSec({ serverDateMs: SERVER_NOW }, CLIENT_NOW)).toBe(OFFSET);

  await instance.refreshProgram();
  expect(instance.client.fetchProgram).toHaveBeenCalledTimes(1);

  expect(instance.state.serverClockOffsetSec).toBe(OFFSET);
  expect(instance.correctedNowMs(CLIENT_NOW)).toBe(SERVER_NOW);
});
