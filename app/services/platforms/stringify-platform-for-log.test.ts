import { stringifyPlatformForLog } from './stringify-platform-for-log';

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
