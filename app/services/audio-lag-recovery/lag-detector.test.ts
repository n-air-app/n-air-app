// TODO(#1579): OSN 専用の暫定回避策のテスト。services/audio-lag-recovery ディレクトリごと削除する
// #1579 のブランチではこのディレクトリを削除済み。n-air_development を取り込んだときに
// このファイルが変更/削除の競合になったら、変更を取り込まずに削除のほうを選ぶこと
import {
  LagDetector,
  LineSplitter,
  MARGIN_MS,
  MAX_TOTAL_BUMP_MS,
  parseElapsedMs,
  parseLagLine,
  planRecovery,
} from './lag-detector';

const LAG_LINE =
  '[000:06:09:27.179.841.900][27304][Warning] Source wasapi_input_capture_f9894222-5dd2-4cc1-9d49-01ca70ebf6fb audio is lagging (over by 0.39 ms) at max audio buffering. Restarting source audio.';

describe('parseElapsedMs', () => {
  test('行頭の経過時間を ms に変換する', () => {
    expect(parseElapsedMs(LAG_LINE)).toBe(((6 * 60 + 9) * 60 + 27) * 1000 + 179);
  });

  test('日の桁も足す', () => {
    expect(parseElapsedMs('[001:00:00:01.002.000.000][1][Info] x')).toBe(24 * 3600 * 1000 + 1002);
  });

  test('形式が違えば undefined', () => {
    expect(parseElapsedMs('no timestamp')).toBeUndefined();
  });
});

describe('parseLagLine', () => {
  test('ソース名・遅れ幅・経過時間を取り出す', () => {
    expect(parseLagLine(LAG_LINE)).toEqual({
      sourceName: 'wasapi_input_capture_f9894222-5dd2-4cc1-9d49-01ca70ebf6fb',
      overByMs: 0.39,
      elapsedMs: ((6 * 60 + 9) * 60 + 27) * 1000 + 179,
    });
  });

  test('ほかの行は null', () => {
    expect(parseLagLine('[000:00:00:01.000.000.000][1][Info] audio settings reset:')).toBeNull();
  });
});

describe('LineSplitter', () => {
  test('改行で終わっていない部分は次回に持ち越す', () => {
    const splitter = new LineSplitter();
    expect(splitter.push('a\nb')).toEqual(['a']);
    expect(splitter.push('c\r\nd\n')).toEqual(['bc', 'd']);
    expect(splitter.push('')).toEqual([]);
  });

  test('reset で持ち越しを捨てる', () => {
    const splitter = new LineSplitter();
    splitter.push('partial');
    splitter.reset();
    expect(splitter.push('x\n')).toEqual(['x']);
  });
});

describe('LagDetector', () => {
  const options = { windowMs: 1500, threshold: 20, cooldownMs: 3000 };
  const TICK_MS = 21.33;

  function feed(detector: LagDetector, source: string, count: number, startMs: number, overByMs = 1.77) {
    const triggers = [];
    for (let i = 0; i < count; i++) {
      const t = detector.record(source, overByMs, startMs + i * TICK_MS);
      if (t) triggers.push(t);
    }
    return triggers;
  }

  test('約21msごとに出続ければ判定する', () => {
    const detector = new LagDetector(options);
    const triggers = feed(detector, 'mic', 20, 0);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]).toMatchObject({ sourceName: 'mic', count: 20, overByMs: 1.77 });
  });

  test('起動直後に数回だけ出て止まるものは判定しない', () => {
    const detector = new LagDetector(options);
    expect(feed(detector, 'desktop', 4, 0)).toHaveLength(0);
    // 間が空いてから再び数回出ても、窓の外なので足し合わせない
    expect(feed(detector, 'desktop', 4, 10000)).toHaveLength(0);
  });

  test('窓の中で最大の遅れ幅を返す', () => {
    const detector = new LagDetector(options);
    feed(detector, 'mic', 10, 0, 2.0);
    const triggers = feed(detector, 'mic', 10, 10 * TICK_MS, 12.5);
    expect(triggers[0].overByMs).toBe(12.5);
  });

  test('判定後は待ち時間のあいだ同じソースを判定しない', () => {
    const detector = new LagDetector(options);
    expect(feed(detector, 'mic', 20, 0)).toHaveLength(1);
    // 待ち時間 (3秒) のあいだに出た分は数えない
    expect(feed(detector, 'mic', 100, 20 * TICK_MS)).toHaveLength(0);
    // 待ち時間が過ぎてもまだ出続けていれば、もう一度判定する
    expect(feed(detector, 'mic', 20, 3500)).toHaveLength(1);
  });

  test('ソースごとに別々に数える', () => {
    const detector = new LagDetector(options);
    const triggers = [];
    for (let i = 0; i < 20; i++) {
      const a = detector.record('a', 1, i * TICK_MS);
      const b = i < 10 ? detector.record('b', 1, i * TICK_MS) : null;
      if (a) triggers.push(a);
      if (b) triggers.push(b);
    }
    expect(triggers.map((t) => t.sourceName)).toEqual(['a']);
  });
});

describe('planRecovery', () => {
  test('遅れ幅を切り上げて余裕を足した分だけ上げる', () => {
    expect(planRecovery(0, 0, 0.39)).toEqual({
      addMs: 1 + MARGIN_MS,
      totalBumpMs: 1 + MARGIN_MS,
      nextObsMs: 1 + MARGIN_MS,
    });
  });

  test('保存値に上乗せする', () => {
    expect(planRecovery(100, 100, 10)).toEqual({
      addMs: 10 + MARGIN_MS,
      totalBumpMs: 10 + MARGIN_MS,
      nextObsMs: 100 + 10 + MARGIN_MS,
    });
  });

  test('前に上げた分 (OBS 側と保存値の差) も合計に数える', () => {
    expect(planRecovery(140, 100, 10).totalBumpMs).toBe(40 + 10 + MARGIN_MS);
  });

  test('ユーザーが音声遅延を変えて OBS 側が保存値に揃うと、前に上げた分は数えない', () => {
    // 900ms 上げたあと、ユーザーが音声遅延を 200ms に変えた
    expect(planRecovery(200, 200, 10)).toEqual({
      addMs: 10 + MARGIN_MS,
      totalBumpMs: 10 + MARGIN_MS,
      nextObsMs: 200 + 10 + MARGIN_MS,
    });
  });

  test('合計が上限を超えるなら諦める', () => {
    const plan = planRecovery(MAX_TOTAL_BUMP_MS - MARGIN_MS, 0, 1);
    expect(plan.totalBumpMs).toBe(MAX_TOTAL_BUMP_MS + 1);
    expect(plan.nextObsMs).toBeNull();
  });

  test('合計がちょうど上限なら上げる', () => {
    expect(planRecovery(MAX_TOTAL_BUMP_MS - MARGIN_MS - 1, 0, 1).nextObsMs).toBe(MAX_TOTAL_BUMP_MS);
  });

  test('OBS 側が保存値より小さくても、上げ幅の合計は負にしない', () => {
    expect(planRecovery(0, 100, 10).totalBumpMs).toBe(10 + MARGIN_MS);
  });
});
