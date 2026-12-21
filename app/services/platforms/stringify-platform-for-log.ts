import type { IPlatformAuth } from '.';

/**
 * ログ出力用に platform を文字列にする。token はアクセストークンそのものなので伏せる。
 * console の出力はログファイルに残り、Sentry の breadcrumb としても送られるため。
 */
export function stringifyPlatformForLog(platform: IPlatformAuth['platform'] | undefined): string {
  if (!platform) return String(platform);
  return JSON.stringify({ ...platform, token: platform.token ? '<redacted>' : platform.token });
}
