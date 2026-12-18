import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.argv.find(argument => argument.startsWith('--port='))?.slice(7));
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(process.env.CHROMEDRIVER_TEST_PIDS!, JSON.stringify([process.pid, child.pid]));
createServer((_, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ value: { ready: true } }));
}).listen(port, '127.0.0.1');
