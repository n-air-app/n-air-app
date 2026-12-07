// usage: node rpc.js <Resource> <method> [JSON引数 ...]
//   N Air の TCP API (127.0.0.1:28194) に JSON-RPC リクエストを1つ送り、レスポンス1行を表示する。
//   環境変数 RPC_PIPE を設定すると、TCP の代わりに名前付きパイプ (\\.\pipe\n-air-app) を使う。
const net = require('net');

const [resource, method, ...rawArgs] = process.argv.slice(2);
const args = rawArgs.map((x) => JSON.parse(x));

const socket = process.env.RPC_PIPE
  ? net.connect('\\\\.\\pipe\\n-air-app')
  : net.connect(28194, '127.0.0.1');

socket.on('connect', () => {
  socket.write(
    JSON.stringify({ id: '1', jsonrpc: '2.0', method, params: { args, resource } }) + '\n',
  );
});

let buf = '';
socket.on('data', (d) => {
  buf += d;
  if (buf.includes('\n')) {
    console.log(buf.split('\n')[0]);
    socket.end();
    process.exit(0);
  }
});
socket.on('error', (e) => {
  console.error('ERR', e.code);
  process.exit(1);
});
setTimeout(() => {
  console.error('timeout');
  process.exit(2);
}, 15000);
