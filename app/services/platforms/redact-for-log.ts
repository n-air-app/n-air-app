import type { IPlatformAuth } from '.';

// console の出力はログファイルに残り、Sentry の breadcrumb としても送られる。
// トークンはそこに出さない。

/**
 * ログ出力用に platform を文字列にする。token はアクセストークンそのものなので伏せる
 * (空かどうかは分かるように、空なら空のまま出す)。
 */
export function stringifyPlatformForLog(platform: IPlatformAuth['platform'] | undefined): string {
  if (!platform) return String(platform);
  return JSON.stringify({ ...platform, token: platform.token ? '<redacted>' : '' });
}

/** ログイン完了時の URL のクエリに入っているトークン類 */
const AUTH_URL_SECRET_PARAMS = ['token', 'platform_token', 'oauth_token'];

/**
 * ログ出力用に、認証ウィンドウの URL のクエリからトークン類の値を伏せる。
 * URL として読めなければ、クエリとフラグメントごと落とす。
 */
export function redactAuthUrlForLog(url: string): string {
  let urlObj: URL;
  try {
    urlObj = new URL(url);
  } catch {
    return url.split(/[?#]/)[0];
  }
  for (const key of AUTH_URL_SECRET_PARAMS) {
    if (urlObj.searchParams.has(key)) urlObj.searchParams.set(key, 'REDACTED');
  }
  return urlObj.toString();
}
