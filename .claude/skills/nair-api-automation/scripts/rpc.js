// usage: node rpc.js <Resource> <method> [JSON引数 ...]
//   N Air の TCP API (127.0.0.1:28194) に JSON-RPC リクエストを1つ送り、レスポンス1行を表示する。
//   環境変数 RPC_PIPE を設定すると、TCP の代わりに名前付きパイプ (\\.\pipe\n-air-app) を使う。
const net = require('net');

const usage = () => {
  console.error('usage: node rpc.js <Resource> <method> [JSON引数 ...]');
  console.error('  例: node rpc.js StreamingService getModel');
  console.error('  例: node rpc.js SourcesService createSource \'"name"\' \'"type"\'');
  process.exit(1);
};

const [resource, method, ...rawArgs] = process.argv.slice(2);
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

socket.on('connect', () => {
  socket.write(
    JSON.stringify({ id: '1', jsonrpc: '2.0', method, params: { args, resource } }) + '\n',
  );
});

const timer = setTimeout(() => {
  console.error('timeout');
  process.exit(2);
}, 15000);

// レスポンスを受け取ったら、接続を閉じ終わるまで待ってから終了する。
// end() の直後に process.exit() すると FIN を送る前にソケットが破棄され、
// アプリ側で ECONNRESET が uncaught error として出る。
let buf = '';
let done = false;
socket.on('data', (d) => {
  if (done) return;
  buf += d;
  if (buf.includes('\n')) {
    done = true;
    console.log(buf.split('\n')[0]);
    socket.end();
  }
});
socket.on('close', () => {
  clearTimeout(timer);
  process.exit(done ? 0 : 1);
});
socket.on('error', (e) => {
  if (done) return; // レスポンス受信後の切断時のエラーは無視する
  console.error('ERR', e.code);
  process.exit(1);
});
