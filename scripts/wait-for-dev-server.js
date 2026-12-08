// pnpm dev で webpack dev server の listen を待ってから Electron を起動するための待ち合わせ。
// dev server はコンパイル完了後に listen を始めるため、待たずに Electron を起動すると
// loadURL が ERR_CONNECTION_REFUSED になり、アプリの初期化が進まない。
//
// 使い方: node scripts/wait-for-dev-server.js <URL> [タイムアウト秒(既定 300)]
const net = require('node:net');

const url = new URL(process.argv[2] ?? '');
const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
const timeoutMs = (Number(process.argv[3]) || 300) * 1000;
const retryMs = 250;
const startedAt = Date.now();

console.log(`[wait-for-dev-server] waiting for ${url.hostname}:${port} ...`);

function tryConnect() {
  const socket = net.connect({ host: url.hostname, port });
  socket.once('connect', () => {
    socket.destroy();
    console.log(`[wait-for-dev-server] ready (${Date.now() - startedAt} ms)`);
    process.exit(0);
  });
  socket.once('error', () => {
    socket.destroy();
    if (Date.now() - startedAt > timeoutMs) {
      console.error(`[wait-for-dev-server] timed out after ${timeoutMs / 1000}s`);
      process.exit(1);
    }
    setTimeout(tryConnect, retryMs);
  });
}

tryConnect();
