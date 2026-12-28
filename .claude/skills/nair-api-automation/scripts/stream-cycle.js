// usage: node stream-cycle.js <回数> --pattern <正規表現> [--channel unstable|stable] [--until-persist]
//
//   配信の開始/停止を繰り返し、各サイクルで OBS ログのうち --pattern に一致する行を数える。
//   - startMatch:  開始後10秒間に増えた行数
//   - afterStop:   停止後5秒間に増えた行数
//   - stillMatch:  さらに3秒間に増えた行数（停止後も続いているかの判定用）
//   --until-persist: stillMatch が閾値を超えた（停止後も出続けている）時点で、配信オフのまま終了する。
//   --threshold <n>: 上の閾値（既定 20）
//   --channel: 読む OBS ログのユーザーデータ（既定 unstable）
//   - disconnected: そのサイクル中にサーバー側から切断された回数（OBS ログの "Disconnected from"）
//   切断があったサイクルでは、配信がサーバーに受け付けられていない（番組が終わっている等）可能性が高いので、
//   その時点で終了する。切断そのものを調べるときは --ignore-disconnect で続ける。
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
let pattern;
try {
  pattern = new RegExp(patternSource, 'g');
} catch (e) {
  console.error(`--pattern が正規表現として不正です: ${e.message}`);
  process.exit(1);
}
const channel = opt('--channel') || 'unstable';
const untilPersist = argv.includes('--until-persist');
const threshold = Number(opt('--threshold')) || 20;
const ignoreDisconnect = argv.includes('--ignore-disconnect');

if (!process.env.APPDATA) {
  console.error('APPDATA が未設定です（このスクリプトは Windows 前提です）');
  process.exit(1);
}
const userData = channel === 'stable' ? 'n-air-app' : 'n-air-app-unstable';
const dir = path.join(process.env.APPDATA, userData, 'Logs', 'obs-backend');
if (!fs.existsSync(dir)) {
  console.error(`OBS ログのディレクトリがありません: ${dir}`);
  console.error('--channel が実行中のアプリと合っているか、アプリを一度起動したかを確認してください。');
  process.exit(1);
}
const log = () => path.join(dir, fs.readdirSync(dir).sort().pop());
const count = () => {
  const text = fs.readFileSync(log(), 'utf8');
  return {
    match: (text.match(pattern) || []).length,
    disconnected: (text.match(/Disconnected from/g) || []).length,
  };
};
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

try {
  st();
} catch {
  console.error(
    'TCP API に接続できません。アプリが起動しているか、TCP API が有効か（NAIR_ENABLE_TCP_API=1）を確認してください',
  );
  process.exit(1);
}

(async () => {
  for (let i = 1; i <= N; i++) {
    if (st() === 'live') {
      rpc('stopStreaming');
      await waitFor('offline');
    }
    await sleep(8000);
    const c0 = count();
    rpc('startStreaming');
    const ok = await waitFor('live');
    if (!ok) {
      // 配信していないときに stopStreaming を呼ぶと、古いアプリでは配信の開始になる
      console.log(
        `NOT_LIVE: cycle${i} で配信が始まりませんでした（status=${st()}）。` +
          '番組があるか、アプリにダイアログが出ていないか確認してください',
      );
      process.exit(4);
    }
    await sleep(10000);
    const c1 = count();
    rpc('stopStreaming');
    await waitFor('offline');
    await sleep(5000);
    const c2 = count();
    await sleep(3000);
    const c3 = count();
    const disconnected = c3.disconnected - c0.disconnected;
    console.log(
      `cycle${i} live=${ok} startMatch=${c1.match - c0.match} afterStop=${c2.match - c1.match}` +
        ` stillMatch=${c3.match - c2.match} disconnected=${disconnected}`,
    );
    if (disconnected > 0 && !ignoreDisconnect) {
      console.log(
        'DISCONNECTED: サーバー側から切断されました。番組が終わっていないか確認してください' +
          '（続けるなら --ignore-disconnect）',
      );
      process.exit(3);
    }
    if (untilPersist && c3.match - c2.match > threshold) {
      console.log('PERSISTING (offline, matches continuing)');
      return;
    }
  }
  if (untilPersist) console.log('not reached');
})();
