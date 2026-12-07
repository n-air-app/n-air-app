// usage: node stream-cycle.js <回数> --pattern <正規表現> [--channel unstable|stable] [--until-persist]
//
//   配信の開始/停止を繰り返し、各サイクルで OBS ログのうち --pattern に一致する行を数える。
//   - startMatch:  開始後10秒間に増えた行数
//   - afterStop:   停止後5秒間に増えた行数
//   - stillMatch:  さらに3秒間に増えた行数（停止後も続いているかの判定用）
//   --until-persist: stillMatch が閾値を超えた（停止後も出続けている）時点で、配信オフのまま終了する。
//   --threshold <n>: 上の閾値（既定 20）
//   --channel: 読む OBS ログのユーザーデータ（既定 unstable）
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const N = Number(argv.find((a) => /^\d+$/.test(a))) || 5;
const patternSource = opt('--pattern');
if (!patternSource) {
  console.error('--pattern <正規表現> は必須です');
  process.exit(1);
}
const pattern = new RegExp(patternSource, 'g');
const channel = opt('--channel') || 'unstable';
const untilPersist = argv.includes('--until-persist');
const threshold = Number(opt('--threshold')) || 20;

if (!process.env.APPDATA) {
  console.error('APPDATA が未設定です（このスクリプトは Windows 前提です）');
  process.exit(1);
}
const userData = channel === 'stable' ? 'n-air-app' : 'n-air-app-unstable';
const dir = path.join(process.env.APPDATA, userData, 'node-obs', 'logs');
if (!fs.existsSync(dir)) {
  console.error(`OBS ログのディレクトリがありません: ${dir}`);
  console.error('--channel が実行中のアプリと合っているか、アプリを一度起動したかを確認してください。');
  process.exit(1);
}
const log = () => path.join(dir, fs.readdirSync(dir).sort().pop());
const cnt = () => (fs.readFileSync(log(), 'utf8').match(pattern) || []).length;
const rpc = (m) =>
  execFileSync('node', [path.join(__dirname, 'rpc.js'), 'StreamingService', m], {
    encoding: 'utf8',
  });
const st = () => (rpc('getModel').match(/"streamingStatus":"(\w+)"/) || [])[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (s, t = 60000) => {
  const e = Date.now() + t;
  while (Date.now() < e) {
    if (st() === s) return true;
    await sleep(1000);
  }
  return false;
};

(async () => {
  for (let i = 1; i <= N; i++) {
    if (st() === 'live') {
      rpc('stopStreaming');
      await waitFor('offline');
    }
    await sleep(8000);
    const c0 = cnt();
    rpc('startStreaming');
    const ok = await waitFor('live');
    await sleep(10000);
    const c1 = cnt();
    rpc('stopStreaming');
    await waitFor('offline');
    await sleep(5000);
    const c2 = cnt();
    await sleep(3000);
    const c3 = cnt();
    console.log(
      `cycle${i} live=${ok} startMatch=${c1 - c0} afterStop=${c2 - c1} stillMatch=${c3 - c2}`,
    );
    if (untilPersist && c3 - c2 > threshold) {
      console.log('PERSISTING (offline, matches continuing)');
      return;
    }
  }
  if (untilPersist) console.log('not reached');
})();
