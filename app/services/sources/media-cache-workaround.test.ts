// TODO(#1579): OSN 専用の暫定回避策のテスト。media-cache-workaround.ts とあわせて削除する
import * as FakeTimers from '@sinonjs/fake-timers';

import { releaseStaleMediaCache, RESTORE_DELAY_MS } from './media-cache-workaround';

function createSource(id: string, initial: Dictionary<any>) {
  const settings: Dictionary<any> = { ...initial };
  const updates: Dictionary<any>[] = [];
  return {
    id,
    get settings() {
      return { ...settings };
    },
    update(patch: Dictionary<any>) {
      updates.push(patch);
      Object.assign(settings, patch);
    },
    updates,
  };
}

let clock: FakeTimers.Clock;

beforeEach(() => {
  clock = FakeTimers.install();
});

afterEach(() => {
  clock.uninstall();
});

test('繰り返しOFFでキャッシュが残っていたら解除し、描画フレームをまたいでから再生速度を戻す', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true });
  const onRestored = jest.fn();

  expect(releaseStaleMediaCache(source, onRestored)).toBe(true);
  // 同じフレーム内で戻すと打ち消し合うので、すぐには戻さない
  expect(source.updates).toEqual([{ caching: false, speed_percent: 99 }]);
  expect(onRestored).not.toHaveBeenCalled();

  clock.tick(RESTORE_DELAY_MS);
  expect(source.updates).toEqual([{ caching: false, speed_percent: 99 }, { speed_percent: 100 }]);
  expect(source.settings).toMatchObject({ caching: false, speed_percent: 100 });
  expect(onRestored).toHaveBeenCalledTimes(1);
});

test('looping が未設定(既定値OFF)でもキャッシュが残っていれば解除する', () => {
  const source = createSource('ffmpeg_source', { caching: true });

  expect(releaseStaleMediaCache(source)).toBe(true);
  clock.tick(RESTORE_DELAY_MS);
  expect(source.settings.caching).toBe(false);
});

test('再生速度が100%以外ならその値に戻す', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true, speed_percent: 50 });

  releaseStaleMediaCache(source);
  clock.tick(RESTORE_DELAY_MS);
  expect(source.updates).toEqual([{ caching: false, speed_percent: 100 }, { speed_percent: 50 }]);
});

test('範囲外の再生速度は100%扱いなので、一時値は99にしてから元の値に戻す', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true, speed_percent: 0 });

  releaseStaleMediaCache(source);
  clock.tick(RESTORE_DELAY_MS);
  expect(source.updates).toEqual([{ caching: false, speed_percent: 99 }, { speed_percent: 0 }]);
});

test('NaN の再生速度は100%扱いにする', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true, speed_percent: NaN });

  releaseStaleMediaCache(source);
  expect(source.updates[0]).toEqual({ caching: false, speed_percent: 99 });
});

test('一時的な更新が失敗したら、すぐに再生速度を元に戻し、例外は投げない', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true, speed_percent: 50 });
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const originalUpdate = source.update.bind(source);
  let first = true;
  source.update = (patch: Dictionary<any>) => {
    if (first) {
      first = false;
      throw new Error('ipc failed');
    }
    originalUpdate(patch);
  };

  expect(releaseStaleMediaCache(source)).toBe(false);
  expect(source.updates).toEqual([{ speed_percent: 50 }]);
  expect(warn).toHaveBeenCalled();
  clock.tick(RESTORE_DELAY_MS);
  expect(source.updates).toEqual([{ speed_percent: 50 }]);
  warn.mockRestore();
});

test('settings の取得に失敗しても例外は投げない', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const source = {
    id: 'ffmpeg_source',
    get settings(): Dictionary<any> {
      throw new Error('ipc failed');
    },
    update: jest.fn(),
  };

  expect(releaseStaleMediaCache(source)).toBe(false);
  expect(source.update).not.toHaveBeenCalled();
  warn.mockRestore();
});

test('待っている間にソースが消えて戻せなくても例外にしない', () => {
  const source = createSource('ffmpeg_source', { looping: false, caching: true });
  const onRestored = jest.fn();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

  releaseStaleMediaCache(source, onRestored);
  source.update = () => {
    throw new Error('source removed');
  };

  expect(() => clock.tick(RESTORE_DELAY_MS)).not.toThrow();
  expect(onRestored).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test.each([
  ['繰り返しON', 'ffmpeg_source', { looping: true, caching: true }],
  ['キャッシュなし', 'ffmpeg_source', { looping: false, caching: false }],
  ['キャッシュ未設定', 'ffmpeg_source', { looping: false }],
  ['メディアソース以外', 'image_source', { looping: false, caching: true }],
])('%s なら何もしない', (_label, id, settings) => {
  const source = createSource(id, settings);

  expect(releaseStaleMediaCache(source)).toBe(false);
  clock.tick(RESTORE_DELAY_MS);
  expect(source.updates).toEqual([]);
});
