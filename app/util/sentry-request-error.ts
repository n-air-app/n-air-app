import type { ErrorEvent, EventHint } from '@sentry/electron/renderer';

import { RequestError, requestUrlLabel } from './RequestError';

/**
 * RequestError のイベントを「HTTP ステータス + 対象エンドポイント」でまとめる。
 *
 * デフォルトのグルーピングはスタックトレースに依存するため、ビルドごとに
 * ファイルパスが変わると同じ失敗が複数の issue に分かれてしまう
 * (例: ニコニコインフォ RSS の 503 が N-AIR-APP-GDK/GMS/FWH/GST/GSV/GSX に分裂)。
 * タグも付けて、Sentry 上で URL ごとに検索・集計できるようにする。
 */
export function groupRequestErrorEvent(event: ErrorEvent, hint?: EventHint): ErrorEvent {
  const error = hint?.originalException;
  if (!(error instanceof RequestError)) return event;

  const urlLabel = requestUrlLabel(error.url);
  const status = String(error.status);
  // SentryReport 等で呼び出し側が明示した fingerprint (scope 経由で beforeSend 前に適用済み) は尊重する
  if (!event.fingerprint?.length) {
    event.fingerprint = ['RequestError', error.method ?? 'GET', status, urlLabel];
  }
  event.tags = {
    ...event.tags,
    'request.status': status,
    'request.url': urlLabel,
  };
  return event;
}
