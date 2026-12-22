import {
  NicoliveFailure,
  openErrorDialogFromFailure,
} from 'services/nicolive-program/NicoliveFailure';

jest.mock('components/nicolive-area/CommentViewer.vue', () => ({}));
jest.mock('components/nicolive-area/NicoliveSnackbar.vue', () => ({}));
jest.mock('components/nicolive-area/ProgramInfo.vue', () => ({}));
jest.mock('components/nicolive-area/ProgramStatistics.vue', () => ({}));
jest.mock('components/nicolive-area/ToolBar.vue', () => ({}));
jest.mock('components/studio/PerformanceMetrics.vue', () => ({}));
jest.mock('services/customization', () => ({}));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/snackbar', () => ({ SnackbarService: { instance: jest.fn() } }));
jest.mock('services/nicolive-program/NicoliveFailure', () => ({
  NicoliveFailure: class {
    constructor(
      public type: string,
      public method: string,
      public reason: string,
    ) {}
  },
  openErrorDialogFromFailure: jest.fn().mockResolvedValue(undefined),
}));

const programService = {
  state: { status: 'onAir' },
  fetchProgram: jest.fn(),
  createProgram: jest.fn(),
  releaseProgram: jest.fn(),
  fetchScheduleSummary: jest.fn(),
  correctedNowMs: jest.fn(),
};
jest.mock('services/nicolive-program/nicolive-program', () => ({
  NicoliveProgramService: { instance: () => programService },
}));

const {
  default: NicoliveArea,
  COUNTDOWN_REFRESH_RETRY_SECONDS,
  COUNTDOWN_VISIBLE_SECONDS,
} = require('./NicoliveArea.vue.ts');

function prepareProgram(context: { isFetching: boolean }): Promise<void> {
  return NicoliveArea.methods.prepareProgram.call(context);
}

function noSuitableProgram(): NicoliveFailure {
  return new NicoliveFailure('logic', 'fetchProgram', 'no_suitable_program');
}

describe('NicoliveArea.prepareProgram', () => {
  let context: { isFetching: boolean };

  beforeEach(() => {
    jest.clearAllMocks();
    context = { isFetching: false };
    programService.state.status = 'onAir';
    programService.fetchProgram.mockReset().mockResolvedValue(undefined);
    programService.createProgram.mockReset().mockResolvedValue(undefined);
    programService.releaseProgram.mockReset();
  });

  test('既存番組を取得できた場合は新規作成しない', async () => {
    await prepareProgram(context);

    expect(programService.fetchProgram).toHaveBeenCalledTimes(1);
    expect(programService.createProgram).not.toHaveBeenCalled();
    expect(programService.releaseProgram).not.toHaveBeenCalled();
    expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
    expect(context.isFetching).toBe(false);
  });

  test('番組IDを指定した場合はそのIDで取得する', async () => {
    await NicoliveArea.methods.prepareProgram.call(context, 'lv123');

    expect(programService.fetchProgram).toHaveBeenCalledWith('lv123');
    expect(programService.createProgram).not.toHaveBeenCalled();
  });

  test('ID指定の番組が見つからない場合は新規作成せず概要を再取得する', async () => {
    programService.fetchProgram.mockRejectedValue(noSuitableProgram());
    const refreshSummary = jest.fn().mockResolvedValue(undefined);
    const ctx: any = { isFetching: false, refreshSummary };

    await NicoliveArea.methods.prepareProgram.call(ctx, 'lv123');

    expect(programService.createProgram).not.toHaveBeenCalled();
    expect(refreshSummary).toHaveBeenCalledTimes(1);
    expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
    expect(ctx.isFetching).toBe(false);
  });

  test('ID指定の番組が終了済みだった場合は新規作成せず概要を再取得する', async () => {
    programService.state.status = 'end';
    const refreshSummary = jest.fn().mockResolvedValue(undefined);
    const ctx: any = { isFetching: false, refreshSummary };

    await NicoliveArea.methods.prepareProgram.call(ctx, 'lv123');

    expect(programService.releaseProgram).toHaveBeenCalledTimes(1);
    expect(programService.createProgram).not.toHaveBeenCalled();
    expect(refreshSummary).toHaveBeenCalledTimes(1);
  });

  test('対象番組がない場合はエラーを表示せず新規作成する', async () => {
    programService.fetchProgram.mockRejectedValue(noSuitableProgram());

    await prepareProgram(context);

    expect(programService.createProgram).toHaveBeenCalledTimes(1);
    expect(programService.releaseProgram).not.toHaveBeenCalled();
    expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
    expect(context.isFetching).toBe(false);
  });

  test('終了済み番組を取得した場合は番組情報を解放してから新規作成する', async () => {
    programService.state.status = 'end';
    programService.createProgram.mockImplementation(async () => {
      expect(programService.releaseProgram).toHaveBeenCalledTimes(1);
    });

    await prepareProgram(context);

    expect(programService.createProgram).toHaveBeenCalledTimes(1);
    expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
    expect(context.isFetching).toBe(false);
  });

  test.each(['network_error', 'http_error', 'logic'] as const)(
    '番組取得が %s で失敗した場合はエラーを表示し新規作成しない',
    async (type) => {
      const failure = new NicoliveFailure(type, 'fetchProgram', 'failed');
      programService.fetchProgram.mockRejectedValue(failure);

      await prepareProgram(context);

      expect(openErrorDialogFromFailure).toHaveBeenCalledTimes(1);
      expect(openErrorDialogFromFailure).toHaveBeenCalledWith(failure);
      expect(programService.createProgram).not.toHaveBeenCalled();
      expect(context.isFetching).toBe(false);
    },
  );

  test('指定した番組の取得エラーは再取得できるようにする', async () => {
    const failure = new NicoliveFailure('network_error', 'fetchProgram', 'failed');
    programService.fetchProgram.mockRejectedValue(failure);
    const ctx = {
      isFetching: false,
      hasProgram: false,
      hasCurrentProgram: true,
      summary: { current: { nicoliveProgramId: 'lv123' }, reserved: null },
      showProgramFetchError: jest.fn(),
      prepareProgram: jest.fn(),
    };

    await NicoliveArea.methods.prepareProgram.call(ctx, 'lv123');

    expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
    expect(ctx.showProgramFetchError).toHaveBeenCalledWith(expect.any(Function));
    ctx.showProgramFetchError.mock.calls[0][0]();
    expect(ctx.prepareProgram).toHaveBeenCalledWith('lv123');
  });

  test.each(['network_error', 'http_error', 'logic'] as const)(
    '番組作成が %s で失敗した場合もエラーを表示する',
    async (type) => {
      const failure = new NicoliveFailure(type, 'createProgram', 'failed');
      programService.fetchProgram.mockRejectedValue(noSuitableProgram());
      programService.createProgram.mockRejectedValue(failure);

      await prepareProgram(context);

      expect(programService.createProgram).toHaveBeenCalledTimes(1);
      expect(openErrorDialogFromFailure).toHaveBeenCalledTimes(1);
      expect(openErrorDialogFromFailure).toHaveBeenCalledWith(failure);
      expect(context.isFetching).toBe(false);
    },
  );

  test.each(['fetchProgram', 'createProgram'] as const)(
    '%s の予期しないエラーはログに記録し処理中状態を解除する',
    async (method) => {
      const error = new Error('unexpected');
      if (method === 'createProgram') {
        programService.fetchProgram.mockRejectedValue(noSuitableProgram());
      }
      programService[method].mockRejectedValue(error);
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await prepareProgram(context);

        expect(consoleError).toHaveBeenCalledWith(error);
        expect(openErrorDialogFromFailure).not.toHaveBeenCalled();
        expect(context.isFetching).toBe(false);
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  test('処理中は重複実行を拒否し完了後に状態を解除する', async () => {
    let finishFetch!: () => void;
    programService.fetchProgram.mockImplementation(() => new Promise<void>((resolve) => {
      finishFetch = resolve;
    }));

    const pending = prepareProgram(context);
    expect(context.isFetching).toBe(true);
    await expect(prepareProgram(context)).rejects.toThrow('prepareProgram is running');
    expect(programService.fetchProgram).toHaveBeenCalledTimes(1);
    expect(context.isFetching).toBe(true);

    finishFetch();
    await pending;
    expect(context.isFetching).toBe(false);
  });
});

describe('NicoliveArea.createNewProgram', () => {
  test('既存番組を取得せず新規作成する', async () => {
    const context = { isFetching: false };
    programService.fetchProgram.mockReset();
    programService.createProgram.mockReset().mockResolvedValue(undefined);

    await NicoliveArea.methods.createNewProgram.call(context);

    expect(programService.createProgram).toHaveBeenCalledTimes(1);
    expect(programService.fetchProgram).not.toHaveBeenCalled();
    expect(context.isFetching).toBe(false);
  });
});

describe('NicoliveArea.createNewProgram (放送中の番組がある場合)', () => {
  test('新規作成しない', async () => {
    const context = { isFetching: false, hasCurrentProgram: true };
    programService.createProgram.mockReset();

    await NicoliveArea.methods.createNewProgram.call(context);

    expect(programService.createProgram).not.toHaveBeenCalled();
  });
});

describe('NicoliveArea.createNewProgram (概要取得中)', () => {
  test('新規作成しない', async () => {
    const context = { isFetching: false, isLoadingSummary: true, hasCurrentProgram: false };
    programService.createProgram.mockReset();

    await NicoliveArea.methods.createNewProgram.call(context);

    expect(programService.createProgram).not.toHaveBeenCalled();
  });
});

describe('NicoliveArea.refreshSummary', () => {
  const summary = { current: null, reserved: null };

  test('概要を取得して保持する', async () => {
    programService.fetchScheduleSummary.mockReset().mockResolvedValue(summary);
    const context: any = { isLoadingSummary: false, isFetching: false, hasProgram: false };

    await NicoliveArea.methods.refreshSummary.call(context);

    expect(context.summary).toBe(summary);
    expect(context.isLoadingSummary).toBe(false);
  });

  test('番組を保持している間は取得しない', async () => {
    programService.fetchScheduleSummary.mockReset();
    const context: any = { isLoadingSummary: false, isFetching: false, hasProgram: true };

    await NicoliveArea.methods.refreshSummary.call(context);

    expect(programService.fetchScheduleSummary).not.toHaveBeenCalled();
  });

  test('失敗してもダイアログは出さずエラー表示にする', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    programService.fetchScheduleSummary.mockReset().mockRejectedValue(new Error('x'));
    const context = {
      isLoadingSummary: false,
      isFetching: false,
      hasProgram: false,
      showProgramFetchError: jest.fn(),
      refreshSummary: jest.fn(),
    };

    await NicoliveArea.methods.refreshSummary.call(context);

    expect(context.showProgramFetchError).toHaveBeenCalledWith(expect.any(Function));
    context.showProgramFetchError.mock.calls[0][0]();
    expect(context.refreshSummary).toHaveBeenCalledTimes(1);
    expect(context.isLoadingSummary).toBe(false);
  });
});

describe('NicoliveArea パネルを開いたとき', () => {
  test.each([
    [true, false, 1],
    [true, true, 0],
    [false, false, 0],
  ])('opened=%s, hasProgram=%s なら概要を %i 回再取得する', (opened, hasProgram, times) => {
    const context = { hasProgram, refreshSummary: jest.fn() };

    NicoliveArea.watch.opened.call(context, opened);

    expect(context.refreshSummary).toHaveBeenCalledTimes(times);
  });
});

describe('NicoliveArea 予約番組のカウントダウン', () => {
  const BEGIN = 10_000;
  const reservedSummary = {
    current: null,
    reserved: { nicoliveProgramId: 'lv1', status: 'reserved', onAirBeginAt: BEGIN, onAirEndAt: BEGIN + 3600 },
  };
  const computed = NicoliveArea.computed;

  test.each([
    [false, false, true],
    [false, true, false],
    [true, false, false],
    [true, true, false],
  ])('放送中=%s、予約番組の開始間近=%s のとき番組作成ボタンを表示するか: %s',
    (hasCurrentProgram, isCountdownVisible, visible) => {
      expect(computed.showCreateProgram.call({ hasCurrentProgram, isCountdownVisible })).toBe(visible);
    },
  );

  function setNow(sec: number) {
    programService.correctedNowMs.mockReturnValue(sec * 1000);
  }

  test('残り時間を mm:ss で表示し、開始時刻を過ぎたら 00:00 で止まる', () => {
    const ctx: any = { summary: reservedSummary, nowSec: BEGIN - (29 * 60 + 59) };
    ctx.reservedRemainingSeconds = computed.reservedRemainingSeconds.call(ctx);
    expect(computed.reservedCountdown.call(ctx)).toBe('29:59');

    ctx.nowSec = BEGIN + 100;
    ctx.reservedRemainingSeconds = computed.reservedRemainingSeconds.call(ctx);
    expect(ctx.reservedRemainingSeconds).toBe(0);
    expect(computed.reservedCountdown.call(ctx)).toBe('00:00');
  });

  test('予約番組がなければ残り秒数は null、表示は空', () => {
    const ctx: any = { summary: { current: null, reserved: null }, nowSec: 0 };
    ctx.reservedRemainingSeconds = computed.reservedRemainingSeconds.call(ctx);
    expect(ctx.reservedRemainingSeconds).toBeNull();
    expect(computed.reservedCountdown.call(ctx)).toBe('');
  });

  test.each([
    [COUNTDOWN_VISIBLE_SECONDS + 1, false],
    [COUNTDOWN_VISIBLE_SECONDS, true],
    [1, true],
    [0, true],
  ])('開始まで %i 秒のとき isCountdownVisible は %s', (remaining, expected) => {
    const ctx: any = { reservedRemainingSeconds: remaining };
    expect(computed.isCountdownVisible.call(ctx)).toBe(expected);
  });

  test('予約番組がなければカウントダウンは表示しない', () => {
    expect(computed.isCountdownVisible.call({ reservedRemainingSeconds: null })).toBe(false);
  });

  test.each([
    [false, { current: null, reserved: reservedSummary.reserved }, true],
    [true, { current: null, reserved: reservedSummary.reserved }, false],
    [false, { current: null, reserved: null }, false],
    [false, null, false],
  ])('hasProgram=%s のとき isCountdownActive は条件どおり', (hasProgram, summary, expected) => {
    expect(computed.isCountdownActive.call({ hasProgram, summary })).toBe(expected);
  });

  describe('tickCountdown', () => {
    function makeCtx(extra: object = {}): any {
      return {
        summary: reservedSummary,
        nowSec: 0,
        lastExpiredRefreshSec: 0,
        currentSeconds: NicoliveArea.methods.currentSeconds,
        refreshSummary: jest.fn(),
        ...extra,
      };
    }
    const tick = (ctx: any) => NicoliveArea.methods.tickCountdown.call(ctx);

    test('開始前は現在時刻を更新するだけで再取得しない', () => {
      setNow(BEGIN - 1);
      const ctx = makeCtx();
      tick(ctx);
      expect(ctx.nowSec).toBe(BEGIN - 1);
      expect(ctx.refreshSummary).not.toHaveBeenCalled();
    });

    test('開始時刻に達したら概要を再取得する', () => {
      setNow(BEGIN);
      const ctx = makeCtx();
      tick(ctx);
      expect(ctx.refreshSummary).toHaveBeenCalledTimes(1);
    });

    test('同じ予約番組が返り続けても再試行間隔を空けて再取得する', () => {
      const ctx = makeCtx();
      setNow(BEGIN);
      tick(ctx);
      for (let t = BEGIN + 1; t < BEGIN + COUNTDOWN_REFRESH_RETRY_SECONDS; t++) {
        setNow(t);
        tick(ctx);
      }
      expect(ctx.refreshSummary).toHaveBeenCalledTimes(1);

      setNow(BEGIN + COUNTDOWN_REFRESH_RETRY_SECONDS);
      tick(ctx);
      expect(ctx.refreshSummary).toHaveBeenCalledTimes(2);
    });

    test('予約番組がなければ何もしない', () => {
      setNow(BEGIN + 100);
      const ctx = makeCtx({ summary: { current: null, reserved: null } });
      tick(ctx);
      expect(ctx.refreshSummary).not.toHaveBeenCalled();
    });

    test('サーバー時刻補正済みの時刻を使う', () => {
      setNow(BEGIN - 5);
      const ctx = makeCtx();
      tick(ctx);
      expect(programService.correctedNowMs).toHaveBeenCalled();
      expect(ctx.nowSec).toBe(BEGIN - 5);
    });
  });

  describe('タイマー', () => {
    const FakeTimers = require('@sinonjs/fake-timers');
    let clock: any;

    beforeEach(() => {
      clock = FakeTimers.install();
    });
    afterEach(() => {
      clock.uninstall();
    });

    test('開始すると毎秒 tickCountdown が呼ばれ、停止すると呼ばれなくなる', () => {
      setNow(BEGIN - 10);
      const ctx: any = {
        nowSec: 0,
        lastExpiredRefreshSec: 99,
        countdownTimer: null,
        currentSeconds: NicoliveArea.methods.currentSeconds,
        stopCountdown: NicoliveArea.methods.stopCountdown,
        tickCountdown: jest.fn(),
      };

      NicoliveArea.methods.startCountdown.call(ctx);
      expect(ctx.nowSec).toBe(BEGIN - 10);
      expect(ctx.lastExpiredRefreshSec).toBe(0);

      clock.tick(3000);
      expect(ctx.tickCountdown).toHaveBeenCalledTimes(3);

      NicoliveArea.methods.stopCountdown.call(ctx);
      expect(ctx.countdownTimer).toBeNull();
      clock.tick(3000);
      expect(ctx.tickCountdown).toHaveBeenCalledTimes(3);
    });

    test('開始し直してもタイマーが二重にならない', () => {
      setNow(BEGIN);
      const ctx: any = {
        nowSec: 0,
        lastExpiredRefreshSec: 0,
        countdownTimer: null,
        currentSeconds: NicoliveArea.methods.currentSeconds,
        stopCountdown: NicoliveArea.methods.stopCountdown,
        tickCountdown: jest.fn(),
      };

      NicoliveArea.methods.startCountdown.call(ctx);
      NicoliveArea.methods.startCountdown.call(ctx);
      clock.tick(2000);
      expect(ctx.tickCountdown).toHaveBeenCalledTimes(2);
    });
  });
});
