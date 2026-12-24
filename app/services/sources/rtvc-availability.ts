/** OBS ログから nair-rtvc-source に関する行を取り出す */
export function getRtvcRelatedLines(obsLog: string): string[] {
  return [...obsLog.matchAll(/.*nair-rtvc-source.*/g)].map((m) => m[0]);
}

/**
 * ボイスチェンジャー (nair-rtvc-source.dll と、その中で読み込む rtvc.vvfx) は AVX2 に対応した CPU を必要とし、
 * 対応していない CPU では DLL の初期化に失敗する (ERROR_DLL_INIT_FAILED = 1114)。
 * OBS ログの nair-rtvc-source の行と、プラグインのファイル一覧から、CPU が原因かどうかを判定する。
 *
 * Electron から CPU の対応命令を調べる手段がないので、失敗の種類で判断する。
 * Sentry の N-AIR-APP-CSP では、2026-12-24 までの90日間でこの失敗だった351件すべてが AVX2 のない CPU だった。
 * アプリ制御によるブロック (An Application Control policy has blocked this file.) など、別の失敗は含めない。
 * rtvc.vvfx がないときも同じ失敗になるので、ファイルがなければ CPU が原因とはみなさない。
 * @param pluginFiles OBS プラグインのフォルダからの相対パスの一覧
 */
export function isRtvcUnsupportedCpu(rtvcRelatedLines: string[], pluginFiles: string[]): boolean {
  if (!pluginFiles.some((file) => /(^|[\\/])rtvc\.vvfx$/i.test(file))) return false;

  return rtvcRelatedLines.some(
    (line) =>
      /LoadLibrary failed for '[^']*nair-rtvc-source\.dll'/.test(line)
      // エラーの説明を取得できない環境では「(null) (1114)」になる
      && /initialization routine failed|\(1114\)/.test(line),
  );
}
