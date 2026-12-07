// usage: node stream-cycle.js [回数=5] [--until-lag]
//   配信の開始/停止を繰り返し、各サイクルの nair-rtvc-source "audio is lagging" 警告数を出す。
//   --until-lag: 停止後も警告が続く状態になった時点で（配信オフのまま）終了する。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = path.join(process.env.APPDATA, 'n-air-app-unstable', 'node-obs', 'logs');
const log = () => path.join(dir, fs.readdirSync(dir).sort().pop());
const cnt = () =>
  (fs.readFileSync(log(), 'utf8').match(/nair-rtvc-source.*audio is lagging/g) || []).length;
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
  const N = Number(process.argv.find((a) => /^\d+$/.test(a))) || 5;
  const untilLag = process.argv.includes('--until-lag');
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
      `cycle${i} live=${ok} startLag=${c1 - c0} afterStop=${c2 - c1} stillLagging=${c3 - c2}`,
    );
    if (untilLag && c3 - c2 > 20) {
      console.log('STATE REACHED (offline, lag continuing)');
      return;
    }
  }
  if (untilLag) console.log('not reached');
})();
