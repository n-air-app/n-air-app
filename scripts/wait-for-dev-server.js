// pnpm dev で webpack dev server の listen を待ってから Electron を起動するための待ち合わせ。
// dev server はコンパイル完了後に listen を始めるため、待たずに Electron を起動すると
// loadURL が ERR_CONNECTION_REFUSED になり、アプリの初期化が進まない。
//
// 使い方: node scripts/wait-for-dev-server.js <URL> [タイムアウト秒(既定 300)]
const net = require('node:net');

let url;
try {
  url = new URL(process.argv[2]);
} catch {
  console.error('usage: node scripts/wait-for-dev-server.js <URL> [timeout seconds]');
  process.exit(1);
}

const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
const timeoutMs = (Number(process.argv[3]) || 300) * 1000;
const retryMs = 250;
// 接続が OS のタイムアウトまで固まる場合(ファイアウォール等)に備え、1回の接続試行にも上限を設ける
const attemptTimeoutMs = 3000;
const startedAt = Date.now();

console.log(`[wait-for-dev-server] waiting for ${url.hostname}:${port} ...`);

function retryOrExit() {
  if (Date.now() - startedAt > timeoutMs) {
    console.error(`[wait-for-dev-server] timed out after ${timeoutMs / 1000}s`);
    process.exit(1);
  }
  setTimeout(tryConnect, retryMs);
}

function tryConnect() {
  const socket = net.connect({ host: url.hostname, port });
  socket.setTimeout(attemptTimeoutMs);
  socket.once('connect', () => {
    socket.destroy();
    console.log(`[wait-for-dev-server] ready (${Date.now() - startedAt} ms)`);
    process.exit(0);
  });
  // destroy() の後に error / timeout が重複して来ても、リトライは1回だけにする
  let settled = false;
  const fail = () => {
    if (settled) return;
    settled = true;
    socket.destroy();
    retryOrExit();
  };
  socket.once('error', fail);
  socket.once('timeout', fail);
}

tryConnect();
