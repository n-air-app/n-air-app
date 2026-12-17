// usage: node rpc.js <Resource> <method> [JSON引数 ...] [--listen <秒>] [--timeout <秒>]
//   N Air の TCP API (127.0.0.1:28194) に JSON-RPC リクエストを1つ送り、結果を表示する。
//   - 通常の戻り値: レスポンス1行を表示する。
//   - Promise を返すメソッド（受付が SUBSCRIPTION / PROMISE）: 結果のイベントを待って、その1行を表示する。
//     失敗（isRejected）なら終了コード 4。
//   - Observable を返すメソッド（受付が SUBSCRIPTION / STREAM）: 受付の1行を表示する。
//     --listen <秒> を付けると、その秒数のあいだ届いたイベントを1行ずつ表示してから購読を解除する。
//   --timeout <秒>: 応答（Promise の結果を含む）を待つ上限（既定 15）。
//   環境変数 RPC_PIPE を設定すると、TCP の代わりに名前付きパイプ (\\.\pipe\n-air-app) を使う。
const net = require('net');

const usage = () => {
  console.error(
    'usage: node rpc.js <Resource> <method> [JSON引数 ...] [--listen <秒>] [--timeout <秒>]',
  );
  console.error('  例: node rpc.js StreamingService getModel');
  console.error('  例: node rpc.js SourcesService createSource \'"name"\' \'"type"\'');
  console.error('  例: node rpc.js \'AudioSource["<sourceId>"]\' getVolmeterStream --listen 5');
  process.exit(1);
};

// --listen / --timeout を取り除いた残りを位置引数にする
const argv = process.argv.slice(2);
const takeOption = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const value = Number(argv[i + 1]);
  if (!(value > 0)) {
    console.error(`${name} には正の秒数を指定してください`);
    usage();
  }
  argv.splice(i, 2);
  return value;
};
const listenSec = takeOption('--listen');
const timeoutSec = takeOption('--timeout') ?? 15;

const [resource, method, ...rawArgs] = argv;
if (!resource || !method) usage();

let args;
try {
  args = rawArgs.map((x) => JSON.parse(x));
} catch (e) {
  console.error(`引数が JSON として解釈できません: ${e.message}`);
  console.error('文字列は引用符付き（例: \'"name"\'）で渡してください。');
  usage();
}

const socket = process.env.RPC_PIPE
  ? net.connect('\\\\.\\pipe\\n-air-app')
  : net.connect(28194, '127.0.0.1');

const send = (id, m, res, a = []) =>
  socket.write(
    JSON.stringify({ id, jsonrpc: '2.0', method: m, params: { args: a, resource: res } }) + '\n',
  );

socket.on('connect', () => send('1', method, resource, args));

let exitCode = 1; // 正常に結果を表示できたら 0 にする
let finished = false;
let listenTimer = null;

// 結果を表示し終えたら、接続を閉じ終わるまで待ってから終了する。
// end() の直後に process.exit() すると FIN を送る前にソケットが破棄され、
// アプリ側で ECONNRESET が uncaught error として出る。
let timer = null;
const finish = (code) => {
  if (finished) return;
  finished = true;
  exitCode = code;
  clearTimeout(timer);
  socket.end();
  // 相手が接続を閉じないときの保険。通常は close イベントで先に終了する
  setTimeout(() => process.exit(exitCode), 3000).unref();
};

timer = setTimeout(() => {
  console.error('timeout');
  finish(2);
}, timeoutSec * 1000);

let waitingPromiseId = null;
let streamId = null;

const onMessage = (msg) => {
  if (msg.id === '1') {
    console.log(JSON.stringify(msg));
    const r = msg.result;
    if (msg.error) return finish(1);
    if (r && r._type === 'SUBSCRIPTION' && r.emitter === 'PROMISE') {
      waitingPromiseId = r.resourceId; // 結果のイベントを待つ
      return;
    }
    if (r && r._type === 'SUBSCRIPTION' && r.emitter === 'STREAM') {
      if (!listenSec) {
        console.error('（購読の受付です。イベントを受け取るには --listen <秒> を付けてください）');
        return finish(0);
      }
      streamId = r.resourceId;
      clearTimeout(timer);
      listenTimer = setTimeout(() => {
        send('2', 'unsubscribe', streamId); // 購読を解除してから閉じる
        finish(0);
      }, listenSec * 1000);
      return;
    }
    return finish(0);
  }

  const r = msg.result;
  if (!r || r._type !== 'EVENT') return;
  if (r.emitter === 'PROMISE' && r.resourceId === waitingPromiseId) {
    console.log(JSON.stringify(msg));
    return finish(r.isRejected ? 4 : 0);
  }
  if (r.emitter === 'STREAM' && r.resourceId === streamId && !finished) {
    console.log(JSON.stringify(msg));
  }
};

let buf = '';
socket.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    onMessage(msg);
  }
});
socket.on('close', () => {
  clearTimeout(timer);
  if (listenTimer) clearTimeout(listenTimer);
  process.exit(finished ? exitCode : 1);
});
socket.on('error', (e) => {
  if (finished) return; // 結果を表示した後の切断時のエラーは無視する
  console.error('ERR', e.code);
  process.exit(1);
});
