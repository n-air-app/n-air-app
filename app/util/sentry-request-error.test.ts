import type { ErrorEvent } from '@sentry/electron/renderer';

import { RequestError, requestUrlLabel } from './RequestError';
import { groupRequestErrorEvent } from './sentry-request-error';

function makeErrorEvent(overrides: Partial<ErrorEvent> = {}): ErrorEvent {
  return { ...overrides } as ErrorEvent;
}

const RSS_URL = 'https://blog.nicovideo.jp/niconews/category/se_n-air/feed/index.xml';

describe('requestUrlLabel', () => {
  test('クエリとフラグメントを除いた host + pathname を返す', () => {
    expect(requestUrlLabel('https://example.com/a/b?token=secret#frag')).toBe('example.com/a/b');
  });

  test('URL として解釈できない文字列はクエリ以降を落としてそのまま返す', () => {
    expect(requestUrlLabel('dummy URL?x=1')).toBe('dummy URL');
  });
});

describe('RequestError', () => {
  test('message にステータスとエンドポイントを含む', () => {
    expect(new RequestError(503, RSS_URL).message).toBe(
      '503 blog.nicovideo.jp/niconews/category/se_n-air/feed/index.xml',
    );
  });

  test('method 指定時は先頭に method を付け、クエリは含めない', () => {
    const error = new RequestError(503, 'https://account.nicovideo.jp/v1/sessions/me?x=1', 'GET');
    expect(error.message).toBe('GET 503 account.nicovideo.jp/v1/sessions/me');
    expect(error.url).toBe('https://account.nicovideo.jp/v1/sessions/me?x=1');
  });
});

describe('groupRequestErrorEvent', () => {
  test('RequestError はステータスとエンドポイントで fingerprint を固定し、タグを付ける', () => {
    const event = makeErrorEvent({ tags: { windowId: 'main' } });
    const result = groupRequestErrorEvent(event, {
      originalException: new RequestError(503, `${RSS_URL}?noCache=1`),
    });
    expect(result.fingerprint).toEqual([
      'RequestError',
      'GET',
      '503',
      'blog.nicovideo.jp/niconews/category/se_n-air/feed/index.xml',
    ]);
    expect(result.tags).toEqual({
      windowId: 'main',
      'request.status': '503',
      'request.url': 'blog.nicovideo.jp/niconews/category/se_n-air/feed/index.xml',
    });
  });

  test('エンドポイントが違えば fingerprint も分かれる', () => {
    const a = groupRequestErrorEvent(makeErrorEvent(), {
      originalException: new RequestError(503, RSS_URL),
    });
    const b = groupRequestErrorEvent(makeErrorEvent(), {
      originalException: new RequestError(503, 'https://account.nicovideo.jp/v1/sessions/me', 'GET'),
    });
    expect(a.fingerprint).not.toEqual(b.fingerprint);
  });

  test('呼び出し側が明示した fingerprint は上書きせず、タグだけ付ける', () => {
    const event = makeErrorEvent({
      fingerprint: ['StreamingService', 'toggleStreamingAsync', 'niconico', 'exception'],
    });
    const result = groupRequestErrorEvent(event, {
      originalException: new RequestError(500, RSS_URL),
    });
    expect(result.fingerprint).toEqual([
      'StreamingService',
      'toggleStreamingAsync',
      'niconico',
      'exception',
    ]);
    expect(result.tags?.['request.status']).toBe('500');
  });

  test('RequestError 以外のイベントは変更しない', () => {
    const event = makeErrorEvent({ message: 'other' });
    const result = groupRequestErrorEvent(event, { originalException: new Error('other') });
    expect(result).toBe(event);
    expect(result.fingerprint).toBeUndefined();
    expect(result.tags).toBeUndefined();
  });

  test('hint がなくても例外にならない', () => {
    const event = makeErrorEvent();
    expect(groupRequestErrorEvent(event)).toBe(event);
  });
});
