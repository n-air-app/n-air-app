import { redactAuthUrlForLog, stringifyPlatformForLog } from './redact-for-log';

describe('stringifyPlatformForLog', () => {
  test('token を伏せ、ほかの項目はそのまま出す', () => {
    const text = stringifyPlatformForLog({
      type: 'niconico',
      username: 'user',
      token: 'at.12345.secret',
      id: '12345',
      isPremium: true,
    });

    expect(text).not.toContain('at.12345.secret');
    expect(JSON.parse(text)).toEqual({
      type: 'niconico',
      username: 'user',
      token: '<redacted>',
      id: '12345',
      isPremium: true,
    });
  });

  test('token が空なら空のまま出す', () => {
    expect(JSON.parse(stringifyPlatformForLog({ type: 'niconico', username: 'user', token: '', id: '1' })).token).toBe('');
  });

  test('未ログインなら undefined と出す', () => {
    expect(stringifyPlatformForLog(undefined)).toBe('undefined');
  });
});

describe('redactAuthUrlForLog', () => {
  test('ログイン完了時の URL から、トークン類の値だけを伏せる', () => {
    const url =
      'https://n-air-app.nicovideo.jp/success?token=nair-secret&platform=niconico&platform_username=user'
      + '&platform_token=at.12345.secret&platform_id=12345&oauth_token=oauth-secret';

    const redacted = redactAuthUrlForLog(url);

    expect(redacted).not.toContain('nair-secret');
    expect(redacted).not.toContain('at.12345.secret');
    expect(redacted).not.toContain('oauth-secret');
    const params = new URL(redacted).searchParams;
    expect(params.get('token')).toBe('REDACTED');
    expect(params.get('platform_token')).toBe('REDACTED');
    expect(params.get('oauth_token')).toBe('REDACTED');
    expect(params.get('platform_username')).toBe('user');
    expect(params.get('platform_id')).toBe('12345');
    expect(new URL(redacted).pathname).toBe('/success');
  });

  test('トークン類が無い URL は変えない', () => {
    const url = 'https://account.nicovideo.jp/login?site=nicolive';
    expect(redactAuthUrlForLog(url)).toBe(url);
  });

  test('URL として読めなければ、クエリとフラグメントを落とす', () => {
    expect(redactAuthUrlForLog('not a url?token=secret#x')).toBe('not a url');
  });
});
