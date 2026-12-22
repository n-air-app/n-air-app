import fs from 'fs';
import path from 'path';

import * as remote from '@electron/remote';
import * as Sentry from '@sentry/vue';
import { Service } from 'services/core/service';
import { $t } from 'services/i18n';
import { SentryReport } from 'util/sentry-report';

interface IFile {
  data: string;
  locked: boolean;
  version: number;
  dirty: boolean;
}

export interface IFileReadOptions {
  // If true, will attempt to validate that valid
  // JSON was read, and will retry/fail if not.
  validateJSON?: boolean;

  // The number of times to retry
  retries?: number;
}

/** 容量不足のエラーならそのコードを返す */
function diskFullErrorCode(e: unknown): 'ENOSPC' | 'EDQUOT' | undefined {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT' ? code : undefined;
}

/** Sentry のタグ用に、エラーコード(ENOENT/EPERM/EBUSY など)を取り出す */
function errorCode(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'unknown';
}

/**
 * 書き込み失敗をログに残す。renderer の console.error は Sentry へ送信されるが、
 * 1回の保存で最大11回試行するうえ、メッセージにユーザー名入りのパスが含まれ
 * ユーザーごとに別 issue になってしまうため、試行ごとの失敗は console.warn に留める。
 * Sentry への報告は flush のリトライ切れ(または notifyDiskFull)の1回にまとめる。
 */
function logWriteError(err: unknown) {
  console.warn(err);
}

/**
 * This service provides an atomic, race-condition-free
 * file I/O system.  It supports instaneous synchronous
 * reads and writes of files under management.  It does
 * this by storing a copy of all files in memory, and
 * asynchronously flushing them to disk.  This obviously
 * has the downside of being memory intensive, and should
 * only be used for small files where atomicity and
 * performance are important.
 */
export class FileManagerService extends Service {
  private files: Dictionary<IFile> = {};
  private diskFullNotified = false;

  async exists(filePath: string): Promise<boolean> {
    const truePath = path.resolve(filePath);

    if (this.files[truePath]) return Promise.resolve(true);
    return this.fileExists(truePath);
  }

  write(filePath: string, data: string) {
    const truePath = path.resolve(filePath);
    const file = this.files[truePath];

    if (file) {
      file.data = data;
      file.version += 1;
      file.dirty = true;
    } else {
      this.files[truePath] = {
        data,
        locked: false,
        version: 0,
        dirty: true,
      };
    }

    this.flush(truePath);
  }

  read(filePath: string, options: IFileReadOptions = {}): string {
    const truePath = path.resolve(filePath);
    let file = this.files[truePath];

    const opts = {
      validateJSON: false,
      retries: 0,
      ...options,
    };

    // If this is the first read of this file, do a blocking synchronous read
    if (!file) {
      let data = '';

      try {
        data = fs.readFileSync(truePath).toString();

        if (opts.validateJSON) {
          JSON.parse(data);
        }
      } catch (e) {
        if (opts.retries > 0) {
          // 再試行で読めた内容は、再試行側がキャッシュに入れて返す。ここで結果を捨てると、
          // 下で空の data をキャッシュに上書きして、読めたはずのファイルを空として返してしまう。
          return this.read(filePath, {
            ...opts,
            retries: opts.retries - 1,
          });
        } else {
          throw e;
        }
      }

      file = this.files[truePath] = {
        data,
        locked: false,
        version: 0,
        dirty: false,
      };
    }

    return file.data;
  }

  copy(sourcePath: string, destPath: string) {
    const trueSource = path.resolve(sourcePath);
    const trueDest = path.resolve(destPath);

    this.files[trueDest] = {
      data: this.read(trueSource),
      locked: false,
      version: 0,
      dirty: true,
    };

    this.flush(trueDest);
  }

  /**
   * Ensures that all dirty files have been flushed.  Should only
   * be called before shutdown.
   */
  async flushAll() {
    const promises = Object.keys(this.files)
      .filter((filePath) => {
        return this.files[filePath].dirty;
      })
      .map((filePath) => {
        return this.flush(filePath);
      });

    await promises;
  }

  private async flush(filePath: string, tries = 10) {
    const file = this.files[filePath];

    // Current flush attempt will realize it wrote out
    // of date data and re-run.
    if (file.locked) return;

    file.locked = true;
    const version = file.version;

    try {
      await this.writeFile(filePath, file.data);

      if (version !== file.version) {
        throw new Error('Wrote out of date file!  Will retry...');
      }

      file.locked = false;
      file.dirty = false;
      Sentry.addBreadcrumb({
        category: 'wrote-file',
        message: `${filePath} version ${version}`,
        level: 'debug',
      });
    } catch (e) {
      // 失敗後も、再試行または次回の書き込みができるようロックを解除する。
      file.locked = false;
      const code = diskFullErrorCode(e);

      if (code) {
        // 容量不足はリトライしても直らないため、即座に打ち切ってユーザーに知らせる。
        this.notifyDiskFull(filePath, code);
      } else if (tries > 0) {
        await this.flush(filePath, tries - 1);
      } else {
        // 試行ごとの失敗は Sentry に送らないので、最後の失敗の原因をここに載せる。
        SentryReport.message('FileManagerService', 'flush', 'Ran out of retries writing file', {
          tags: { tries: String(tries), code: errorCode(e) },
          extra: { filePath, fileVersion: version, error: e instanceof Error ? e.message : String(e) },
          fingerprint: ['FileManagerService', 'flush', 'RunOutOfRetries'],
        });
      }
    }
  }

  /**
   * ディスク容量不足をユーザーに通知する。60秒毎の自動保存で再発するため、
   * ダイアログ表示・Sentryへの報告ともにアプリ起動中1回だけに留める。
   */
  private notifyDiskFull(filePath: string, code: string) {
    if (this.diskFullNotified) return;
    this.diskFullNotified = true;

    SentryReport.message('FileManagerService', 'flush', 'Disk full while writing file', {
      tags: { code },
      extra: { filePath },
      fingerprint: ['FileManagerService', 'flush', 'DiskFull'],
    });

    remote.dialog
      .showMessageBox(remote.getCurrentWindow(), {
        buttons: ['OK'],
        title: $t('scenes.saveErrorTitle'),
        type: 'error',
        message: $t('scenes.diskFullError'),
      })
      .catch(() => {});
  }

  /**
   * Checks if a file exists
   * @param string a path to the file
   */
  private fileExists(filePath: string): Promise<boolean> {
    return new Promise((resolve) => {
      fs.exists(filePath, (exists) => resolve(exists));
    });
  }

  /**
   * Writes data to a file atomically
   * @param filePath a path to the file
   * @param data The data to write
   */
  private writeFile(filePath: string, data: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const tmpPath = `${filePath}.tmp`;

      // rename の前に .tmp の中身をディスクへ書き出しておく(flush: true は書き込み後に fsync する)。
      // これがないと、OS のクラッシュや電源断のあとに、サイズだけ確保されて中身が NUL で埋まった
      // ファイルが残ることがある。シーンコレクションと manifest は本体と .bak を短い間隔で
      // 書き直すので、両方が同時に壊れて読み込めなくなっていた(N-AIR-APP-G6M / G8A)。
      fs.writeFile(tmpPath, data, { flush: true }, (err) => {
        if (err) {
          logWriteError(err);
          reject(err);
          return;
        }

        fs.rename(tmpPath, filePath, (err) => {
          if (err) {
            logWriteError(err);
            reject(err);
            return;
          }

          resolve();
        });
      });
    });
  }
}
