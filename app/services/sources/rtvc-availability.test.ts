import { isRtvcUnsupportedCpu } from './rtvc-availability';

const DLL = 'C:/Program Files/N Air/resources/app.asar.unpacked/node_modules/obs-studio-node/obs-plugins/64bit/nair-rtvc-source.dll';
const loadLibraryFailed = (reason: string) => `[000:00:00:02.620][10328][Info] LoadLibrary failed for '${DLL}': ${reason}`;
const FILES = ['nair-rtvc-source.dll', 'VVFX\\rtvc.vvfx'];
const NOT_LOADED = `[000:00:00:02.620][10328][Warning] Module '${DLL}' not loaded`;

describe('isRtvcUnsupportedCpu', () => {
  test.each([
    ['DLL の初期化に失敗', 'A dynamic link library (DLL) initialization routine failed.', true],
    ['DLL の初期化に失敗 (説明を取得できない環境)', '(null) (1114)', true],
    ['アプリ制御によるブロック', 'An Application Control policy has blocked this file.', false],
    ['依存する DLL がない', 'The specified module could not be found.', false],
  ])('%s', (_name, reason, expected) => {
    expect(isRtvcUnsupportedCpu([loadLibraryFailed(reason), NOT_LOADED], FILES)).toBe(expected);
  });

  test('ログに該当の行がなければ false', () => {
    expect(isRtvcUnsupportedCpu([], FILES)).toBe(false);
    expect(isRtvcUnsupportedCpu([NOT_LOADED], FILES)).toBe(false);
  });

  test('rtvc.vvfx がなければ、同じ失敗でも CPU が原因とはみなさない', () => {
    const lines = [loadLibraryFailed('A dynamic link library (DLL) initialization routine failed.'), NOT_LOADED];
    expect(isRtvcUnsupportedCpu(lines, ['nair-rtvc-source.dll'])).toBe(false);
  });
});
