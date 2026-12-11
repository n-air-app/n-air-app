/**
 * 残り秒数をカウントダウン表示用の文字列にする。
 * - 1時間未満: `mm:ss` (例: `29:59`)
 * - 1時間以上: `h:mm:ss` (例: `1:05:09`、24時間以上でも日には繰り上げない)
 * 負数・NaN は 0 として扱う。
 */
export function formatCountdown(totalSeconds: number): string {
  const total = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
