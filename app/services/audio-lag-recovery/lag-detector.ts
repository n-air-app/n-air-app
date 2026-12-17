/**
 * TODO(#1579): OSN 専用の暫定回避策 (issue #1609)。公式 OBS ベースのブリッジ (#1579) を取り込むときは、
 * services/audio-lag-recovery ディレクトリごと削除し、app-services.ts の登録も消すこと。
 * 関連箇所は `TODO(#1579)` で検索できる。
 * #1579 のブランチではこのディレクトリを削除済み。n-air_development を取り込んだときに
 * このファイルが変更/削除の競合になったら、変更を取り込まずに削除のほうを選ぶこと
 * (#1579 では原因が解消しているので、この回避策は要らない)。
 *
 * OBS ログの「audio is lagging」警告を読み取り、同じソースで出続けているかを判定する。
 * ログの読み取りやソースの操作はせず、テストしやすいように純粋な処理だけを置く。
 */

export type TLagLine = {
  /** OBS 上のソース名。N Air ではソースの sourceId と同じ */
  sourceName: string;
  /** 警告に出ている遅れ幅 (ms) */
  overByMs: number;
  /** 行頭の OBS 起動からの経過時間 (ms)。読み取れなければ undefined */
  elapsedMs?: number;
};

export type TLagTrigger = {
  sourceName: string;
  /** 判定の窓の中で最大の遅れ幅 (ms) */
  overByMs: number;
  /** 判定の窓の中の警告の行数 */
  count: number;
  elapsedMs: number;
};

const LAG_LINE_RE = /Source (\S+) audio is lagging \(over by ([\d.]+) ms\)/;
const ELAPSED_RE = /^\[(\d+):(\d+):(\d+):(\d+)\.(\d+)/;

/** 行頭の `[000:HH:MM:SS.mmm...]` を ms に変換する */
export function parseElapsedMs(line: string): number | undefined {
  const m = ELAPSED_RE.exec(line);
  if (!m) return undefined;
  const [days, hours, minutes, seconds, millis] = m.slice(1, 6).map(Number);
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

export function parseLagLine(line: string): TLagLine | null {
  const m = LAG_LINE_RE.exec(line);
  if (!m) return null;
  const overByMs = Number(m[2]);
  if (!Number.isFinite(overByMs)) return null;
  return { sourceName: m[1], overByMs, elapsedMs: parseElapsedMs(line) };
}

/** 追記された文字列を行に分ける。末尾の改行で終わっていない部分は次回に持ち越す */
export class LineSplitter {
  private rest = '';

  push(chunk: string): string[] {
    const lines = (this.rest + chunk).split(/\r?\n/);
    this.rest = lines.pop() ?? '';
    return lines;
  }

  reset() {
    this.rest = '';
  }
}

export type TLagDetectorOptions = {
  /** 判定に使う窓の長さ (ms) */
  windowMs: number;
  /** 窓の中にこの行数以上あれば、出続けていると判定する */
  threshold: number;
  /** 判定した後、同じソースを再び判定するまでの待ち時間 (ms) */
  cooldownMs: number;
};

/**
 * 警告は出続けている間、音声の処理単位 (48kHz で約21ms) ごとに1行出る。
 * 起動直後などに数回だけ出て止まるものは、戻す必要がないので判定しない。
 */
export const DEFAULT_LAG_DETECTOR_OPTIONS: TLagDetectorOptions = {
  windowMs: 1500,
  threshold: 20,
  cooldownMs: 3000,
};

export class LagDetector {
  private recent = new Map<string, { elapsedMs: number; overByMs: number }[]>();
  private cooldownUntil = new Map<string, number>();

  constructor(private readonly options: TLagDetectorOptions = DEFAULT_LAG_DETECTOR_OPTIONS) {}

  /**
   * 警告を1行記録する。出続けていると判定したら、その情報を返す。
   * @param elapsedMs 警告の時刻 (ms)。ログの経過時間か、なければ読み取った時刻を渡す
   */
  record(sourceName: string, overByMs: number, elapsedMs: number): TLagTrigger | null {
    const cooldownUntil = this.cooldownUntil.get(sourceName);
    if (cooldownUntil !== undefined && elapsedMs < cooldownUntil) return null;

    const windowStart = elapsedMs - this.options.windowMs;
    const entries = (this.recent.get(sourceName) ?? []).filter((e) => e.elapsedMs > windowStart);
    entries.push({ elapsedMs, overByMs });

    if (entries.length < this.options.threshold) {
      this.recent.set(sourceName, entries);
      return null;
    }

    this.recent.delete(sourceName);
    this.cooldownUntil.set(sourceName, elapsedMs + this.options.cooldownMs);
    return {
      sourceName,
      overByMs: Math.max(...entries.map((e) => e.overByMs)),
      count: entries.length,
      elapsedMs,
    };
  }

  reset() {
    this.recent.clear();
    this.cooldownUntil.clear();
  }
}

/** 警告の遅れ幅に足す余裕 (ms)。音声の処理単位 (48kHz で約21ms) より少し大きくする */
export const MARGIN_MS = 30;
/** 1つのソースで上げる同期オフセットの合計の上限 (ms)。これを超えるなら上げずに諦める */
export const MAX_TOTAL_BUMP_MS = 1000;

export type TRecoveryPlan = {
  /** 今回上げる量 (ms) */
  addMs: number;
  /** 今回上げた後の、保存値からの上げ幅の合計 (ms) */
  totalBumpMs: number;
  /** OBS 側に設定する同期オフセット (ms)。諦めるときは null */
  nextObsMs: number | null;
};

/**
 * 同期オフセットをどれだけ上げるかを決める。
 * 上げ幅の合計は、OBS 側の値と保存値 (AudioService の state) の差から求める。
 * ユーザーが音声遅延を変えると OBS 側の値も保存値に揃うので、それまでに上げた分は数えない
 * (上げた量を別に覚えておくと、消えた分まで数えて早く諦めてしまう)。
 * @param obsMs OBS 側の今の同期オフセット (ms)
 * @param savedMs 保存されている同期オフセット (ms)
 * @param overByMs 警告の遅れ幅 (ms)
 */
export function planRecovery(obsMs: number, savedMs: number, overByMs: number): TRecoveryPlan {
  const addMs = Math.ceil(overByMs) + MARGIN_MS;
  const totalBumpMs = Math.max(0, obsMs - savedMs) + addMs;
  return {
    addMs,
    totalBumpMs,
    nextObsMs: totalBumpMs > MAX_TOTAL_BUMP_MS ? null : obsMs + addMs,
  };
}
