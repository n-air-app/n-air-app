import { IPlatformAuth } from 'services/platforms';

// 開発テスト用
export function isFakeMode(): boolean {
  return !!process.env.DEV_SERVER || !!process.env.NAIR_FAKE_PROGRAM;
}

export type FakeScheduleKind = 'none' | 'current' | 'reserved' | 'both' | 'countdown';

/** countdown の既定の開始までの秒数。カウントダウン表示の範囲(30分)内で、見た目の調整中に遷移しない長さ */
const DEFAULT_FAKE_COUNTDOWN_SECONDS = 29 * 60 + 50;

/**
 * フェイクモードで初期画面に表示する番組概要のパターン
 * NAIR_FAKE_SCHEDULE=current|reserved|both|countdown|countdown:<秒>|none (未指定は none)
 * countdown は最初の取得から一定秒数後(既定 29:50、`countdown:10` のように秒数を指定可)に開始する
 * 予約番組で、開始時刻を過ぎると放送中に切り替わる
 */
export function fakeScheduleKind(): FakeScheduleKind {
  const v = process.env.NAIR_FAKE_SCHEDULE;
  if (v === 'current' || v === 'reserved' || v === 'both') return v;
  if (v === 'countdown' || v?.startsWith('countdown:')) return 'countdown';
  return 'none';
}

/** NAIR_FAKE_SCHEDULE=countdown:<秒> の秒数。未指定・不正値は既定値 */
export function fakeCountdownSeconds(): number {
  const n = Number.parseInt(process.env.NAIR_FAKE_SCHEDULE?.split(':')[1] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FAKE_COUNTDOWN_SECONDS;
}

let fakeCountdownBeginAt: number | null = null;

/** フェイクモードの番組概要。NAIR_FAKE_SCHEDULE で表示パターンを選ぶ */
export function fakeScheduleSummary(now = Math.floor(Date.now() / 1000)) {
  const kind = fakeScheduleKind();
  if (kind === 'countdown') {
    // 最初の取得時刻を基準に固定し、再取得したときに開始済みへ切り替わるようにする
    fakeCountdownBeginAt ??= now + fakeCountdownSeconds();
    const beginAt = fakeCountdownBeginAt;
    const started = now >= beginAt;
    const item = (status: 'onAir' | 'reserved') => ({
      nicoliveProgramId: 'lvDEBUG3',
      status,
      title: 'DEBUGカウントダウン番組',
      onAirBeginAt: beginAt,
      onAirEndAt: beginAt + 60 * 60,
    });
    return {
      current: started ? item('onAir') : null,
      reserved: started ? null : item('reserved'),
    };
  }
  return {
    current: kind === 'current' || kind === 'both'
      ? {
        nicoliveProgramId: 'lvDEBUG1',
        status: 'onAir' as const,
        title: 'DEBUG放送中の番組',
        onAirBeginAt: now - 30 * 60,
        onAirEndAt: now + 30 * 60,
      }
      : null,
    reserved: kind === 'reserved' || kind === 'both'
      ? {
        nicoliveProgramId: 'lvDEBUG2',
        status: 'reserved' as const,
        title: 'DEBUG予約番組',
        onAirBeginAt: now + 24 * 60 * 60,
        onAirEndAt: now + 25 * 60 * 60,
      }
      : null,
  };
}

export const FakeModeConfig = {
  dummyComment: true,
};

export const FakeUserAuth: IPlatformAuth = {
  apiToken: 'fake',
  platform: {
    type: 'niconico',
    username: 'fake',
    token: 'fake',
    id: '2',
    userIcon: 'https://secure-dcdn.cdn.nimg.jp/nicoaccount/usericon/defaults/blank.jpg',
  },
};
