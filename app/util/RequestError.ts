/**
 * Sentry のグルーピング・インバウンドフィルタ用に URL から識別しやすい部分だけを取り出す。
 * クエリ文字列やフラグメントにはトークン・キャッシュバスター等が入りうるため含めない。
 */
export function requestUrlLabel(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return `${host}${pathname}`;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

// Sentry.captureException で内容が見えるようにするために Response ではなく Error にする
export class RequestError extends Error {
  constructor(public status: number, public url: string, public method?: string) {
    // message に URL を含めることで、Sentry のインバウンドフィルタや検索で
    // 対象エンドポイントを区別できるようにする (例: 特定ホストの障害による 503 だけを除外)
    super(`${method ? `${method} ` : ''}${status} ${requestUrlLabel(url)}`);

    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
