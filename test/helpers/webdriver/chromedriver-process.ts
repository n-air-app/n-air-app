import { ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const killTree = require('tree-kill');

export class ChromedriverProcess {
  private process?: ChildProcess;
  private stopping?: Promise<void>;
  private failure?: Error;
  port = 0;

  constructor(
    private executable = path.join(path.dirname(require.resolve('electron-chromedriver/chromedriver')), 'bin', 'chromedriver.exe'),
    private args: string[] = [],
  ) { }

  async start(environment: NodeJS.ProcessEnv) {
    if (this.process || this.stopping) throw new Error('ChromeDriver is already running or stopping');
    this.failure = undefined;
    const server = createServer();
    this.port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          server.close();
          reject(new Error('Could not allocate ChromeDriver port'));
          return;
        }
        server.close(error => error ? reject(error) : resolve(address.port));
      });
    });

    const child = this.process = spawn(this.executable, [...this.args, `--port=${this.port}`], {
      env: environment,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    child.once('error', error => { this.failure = error; });
    child.once('exit', (code, signal) => {
      this.failure = new Error(`ChromeDriver exited before readiness (code=${code}, signal=${signal})`);
    });

    try {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (this.failure) throw this.failure;
        try {
          const response = await fetch(`http://127.0.0.1:${this.port}/status`, {
            signal: AbortSignal.timeout(500),
          });
          const status = await response.json();
          if (response.ok && status.value?.ready === true && !this.failure) return;
        } catch {
          // Connection refusal is expected until the owned driver is ready.
        }
        await delay(100);
      }
      throw this.failure ?? new Error('ChromeDriver did not become ready within 10 seconds');
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.process;
    if (!child) return Promise.resolve();
    this.stopping = this.stopProcess(child).finally(() => {
      this.process = undefined;
      this.stopping = undefined;
    });
    return this.stopping;
  }

  private async stopProcess(child: ChildProcess) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      killTree(child.pid, (error?: NodeJS.ErrnoException) => {
        if (error && error.code !== 'ESRCH' && child.exitCode === null && child.signalCode === null) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        closed,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('ChromeDriver process tree did not exit')), 5000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
