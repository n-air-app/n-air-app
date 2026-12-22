// @ts-check
// e2e テストのファイルを、実測の所要時間をもとにシャードへ振り分け、
// 指定したシャードで実行するファイルの一覧を標準出力に1行1件で出す。
//
// node --test の --test-shard はファイルの並び順で機械的に分けるだけなので、
// 重いファイルが同じシャードに集まり、そのシャードが CI 全体の所要時間を決めていた。
//
// 使い方: node scripts/e2e-shard-files.js <shard> <total>
//   (pnpm run compile-tests で test-dist/ を作ったあとに実行する)

const fs = require('fs');
const path = require('path');

// ファイルごとの所要時間(秒)。CI の e2e tests のログで、ファイル内の最後のテストが
// 終わった時刻の差から見積もった値(アプリの起動時間を含む)。
// 大きくずれてきたら更新する。ここにないファイルも DEFAULT_SECONDS として振り分けるので、
// 更新を忘れてもテストが実行されなくなることはない。
const SECONDS = {
  'e2e/sources': 95,
  'e2e/scenes': 66,
  'e2e/filters': 49,
  'e2e/mixer': 44,
  'e2e/rtvc': 28,
  'api/streaming': 26,
  'e2e/startup': 23,
  'api/clipboard': 21,
  'api/folders': 20,
  'api/scenes': 20,
  'api/audio': 19,
  'e2e/hotkeys': 19,
  'e2e/onboarding': 19,
  'e2e/popper': 18,
  'e2e/dropdown': 16,
  'api/selection': 14,
  'api/sources': 13,
  'e2e/scene-collections': 12,
  'e2e/streaming': 11,
  'e2e/transitions': 0,
};
const DEFAULT_SECONDS = 20;

const TEST_DIRS = ['e2e', 'api'];
const TEST_ROOT = path.join(__dirname, '..', 'test-dist', 'test');

function main() {
  const shard = Number(process.argv[2]);
  const total = Number(process.argv[3]);
  if (!Number.isInteger(total) || total < 1 || !Number.isInteger(shard) || shard < 1 || shard > total) {
    throw new Error('usage: node scripts/e2e-shard-files.js <shard> <total> (1 <= shard <= total)');
  }

  const files = TEST_DIRS.flatMap(dir =>
    fs
      .readdirSync(path.join(TEST_ROOT, dir))
      .filter(name => name.endsWith('.js'))
      .map(name => `${dir}/${name.slice(0, -'.js'.length)}`),
  );
  if (files.length === 0) {
    throw new Error(`no test files found under ${TEST_ROOT}`);
  }

  const unknown = files.filter(file => !(file in SECONDS));
  for (const file of unknown) {
    // 標準出力はファイル一覧なので、警告は標準エラーに出す(Actions は標準エラーの ::warning:: も拾う)
    console.error(
      `::warning::${file} の所要時間が scripts/e2e-shard-files.js にないため、${DEFAULT_SECONDS}秒として振り分けました`,
    );
  }
  const secondsOf = (/** @type {string} */ file) => SECONDS[file] ?? DEFAULT_SECONDS;

  // 重い順に、その時点で合計がいちばん小さいシャードへ入れる(LPT)。
  // 並び順を完全に決めておき、どのシャードのジョブで実行しても同じ割り当てになるようにする。
  const sorted = [...files].sort((a, b) => secondsOf(b) - secondsOf(a) || (a < b ? -1 : 1));
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: /** @type {string[]} */ ([]) }));
  for (const file of sorted) {
    const target = shards.reduce((min, s) => (s.seconds < min.seconds ? s : min));
    target.files.push(file);
    target.seconds += secondsOf(file);
  }

  // 割り当ての全体像も、ファイル一覧と混ざらないよう標準エラーに出す
  shards.forEach((s, i) => {
    console.error(`shard ${i + 1}/${total}: ~${s.seconds}s ${s.files.join(', ')}`);
  });

  const mine = shards[shard - 1].files;
  if (mine.length === 0) {
    // 空のまま node --test に渡すと全ファイルを探して実行してしまうので止める
    throw new Error(`shard ${shard}/${total} has no test files; reduce the number of shards`);
  }
  for (const file of mine) {
    console.log(`test-dist/test/${file}.js`);
  }
}

main();
