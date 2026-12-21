import fs from 'fs';
import os from 'os';
import path from 'path';

import * as remote from '@electron/remote';
import { SentryReport } from 'util/sentry-report';

import { FileManagerService } from './file-manager';

jest.mock('services/i18n', () => ({ $t: (key: string) => key }));

interface IFileManagerInternals {
  files: Record<string, {
    data: string;
    locked: boolean;
    version: number;
    dirty: boolean;
  }>;
  diskFullNotified: boolean;
  flush(filePath: string, tries?: number): Promise<void>;
  writeFile(filePath: string, data: string): Promise<void>;
}

test('get instance', () => {
  expect(FileManagerService.instance()).toBeInstanceOf(FileManagerService);
});

test('リトライ上限到達後も次回の保存を実行できる', async () => {
  const instance = FileManagerService.instance();
  const internals = instance as unknown as IFileManagerInternals;
  const filePath = path.resolve('file-manager-retry-test.json');
  internals.files[filePath] = {
    data: '{}',
    locked: false,
    version: 0,
    dirty: true,
  };

  const writeFile = jest.spyOn(internals, 'writeFile');
  writeFile.mockRejectedValueOnce(Object.assign(new Error('write failed'), { code: 'EPERM' }));
  jest.spyOn(SentryReport, 'message').mockImplementation();

  await internals.flush(filePath, 0);

  expect(internals.files[filePath]).toMatchObject({ locked: false, dirty: true });

  writeFile.mockResolvedValueOnce();
  await internals.flush(filePath);

  expect(writeFile).toHaveBeenCalledTimes(2);
  expect(internals.files[filePath]).toMatchObject({ locked: false, dirty: false });

  delete internals.files[filePath];
  jest.restoreAllMocks();
});

test('ENOSPCはリトライせず即座にダイアログを表示する', async () => {
  const instance = FileManagerService.instance();
  const internals = instance as unknown as IFileManagerInternals;
  internals.diskFullNotified = false;
  const filePath = path.resolve('file-manager-enospc-test.json');
  internals.files[filePath] = {
    data: '{}',
    locked: false,
    version: 0,
    dirty: true,
  };

  const writeFile = jest.spyOn(internals, 'writeFile');
  writeFile.mockRejectedValue(Object.assign(new Error('no space'), { code: 'ENOSPC' }));
  jest.spyOn(SentryReport, 'message').mockImplementation();
  const showMessageBox = jest.spyOn(remote.dialog, 'showMessageBox').mockClear().mockResolvedValue({ response: 0 } as any);

  await internals.flush(filePath);

  expect(writeFile).toHaveBeenCalledTimes(1);
  expect(internals.files[filePath]).toMatchObject({ locked: false, dirty: true });
  expect(showMessageBox).toHaveBeenCalledTimes(1);

  delete internals.files[filePath];
  jest.restoreAllMocks();
});

test('ENOSPCが繰り返し発生してもダイアログは1回だけ表示される', async () => {
  const instance = FileManagerService.instance();
  const internals = instance as unknown as IFileManagerInternals;
  internals.diskFullNotified = false;
  const filePath = path.resolve('file-manager-enospc-repeat-test.json');
  internals.files[filePath] = {
    data: '{}',
    locked: false,
    version: 0,
    dirty: true,
  };

  jest.spyOn(internals, 'writeFile').mockRejectedValue(
    Object.assign(new Error('no space'), { code: 'ENOSPC' }),
  );
  const sentryMessage = jest.spyOn(SentryReport, 'message').mockImplementation();
  const showMessageBox = jest.spyOn(remote.dialog, 'showMessageBox').mockClear().mockResolvedValue({ response: 0 } as any);

  await internals.flush(filePath);
  await internals.flush(filePath);
  await internals.flush(filePath);

  expect(showMessageBox).toHaveBeenCalledTimes(1);
  expect(sentryMessage).toHaveBeenCalledTimes(1);

  delete internals.files[filePath];
  jest.restoreAllMocks();
});

// 中身をディスクに書き出さないまま rename すると、OS のクラッシュや電源断のあとに
// NUL で埋まったファイルが残ることがある(N-AIR-APP-G6M / G8A)
test('.tmp を fsync してから本来のパスへ rename する', async () => {
  const internals = FileManagerService.instance() as unknown as IFileManagerInternals;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-manager-flush-test-'));
  const filePath = path.join(dir, 'collection.json');
  const writeFile = jest.spyOn(fs, 'writeFile');
  const rename = jest.spyOn(fs, 'rename');

  try {
    await internals.writeFile(filePath, '{"a":1}');

    expect(writeFile).toHaveBeenCalledWith(
      `${filePath}.tmp`,
      '{"a":1}',
      expect.objectContaining({ flush: true }),
      expect.any(Function),
    );
    expect(rename).toHaveBeenCalledWith(`${filePath}.tmp`, filePath, expect.any(Function));
    expect(fs.readFileSync(filePath, 'utf8')).toBe('{"a":1}');
    expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// renderer の console.error は Sentry へ送信され、パス入りのメッセージでユーザーごとに
// 別 issue になるため、試行ごとの書き込み失敗では使わない
test.each(['ENOSPC', 'EDQUOT', 'EPERM', 'ENOENT'])('書き込み失敗(%s)は console.warn で記録する', async (code) => {
  const internals = FileManagerService.instance() as unknown as IFileManagerInternals;
  const err = Object.assign(new Error('write failed'), { code });
  jest.spyOn(fs, 'writeFile').mockImplementation(((
    _path: string,
    _data: string,
    _options: unknown,
    cb: (e: Error) => void,
  ) => {
    cb(err);
  }) as unknown as typeof fs.writeFile);
  const consoleError = jest.spyOn(console, 'error').mockImplementation();
  const consoleWarn = jest.spyOn(console, 'warn').mockImplementation();

  await expect(internals.writeFile(path.resolve('file-manager-log-test.json'), '{}')).rejects.toBe(err);

  expect(consoleWarn).toHaveBeenCalledWith(err);
  expect(consoleError).not.toHaveBeenCalled();

  jest.restoreAllMocks();
});

test('リトライ切れの報告は1回だけで、最後の失敗のエラーコードを載せる', async () => {
  const internals = FileManagerService.instance() as unknown as IFileManagerInternals;
  const filePath = path.resolve('file-manager-retry-report-test.json');
  internals.files[filePath] = {
    data: '{}',
    locked: false,
    version: 0,
    dirty: true,
  };

  const writeFile = jest.spyOn(internals, 'writeFile');
  writeFile.mockRejectedValue(Object.assign(new Error('no such file'), { code: 'ENOENT' }));
  const sentryMessage = jest.spyOn(SentryReport, 'message').mockImplementation();

  await internals.flush(filePath, 2);

  expect(writeFile).toHaveBeenCalledTimes(3);
  expect(sentryMessage).toHaveBeenCalledTimes(1);
  expect(sentryMessage).toHaveBeenCalledWith(
    'FileManagerService',
    'flush',
    'Ran out of retries writing file',
    expect.objectContaining({
      tags: { tries: '0', code: 'ENOENT' },
      extra: expect.objectContaining({ filePath, error: 'no such file' }),
      fingerprint: ['FileManagerService', 'flush', 'RunOutOfRetries'],
    }),
  );

  delete internals.files[filePath];
  jest.restoreAllMocks();
});
