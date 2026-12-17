import { formatCountdown } from './countdown';

describe('formatCountdown', () => {
  test.each([
    [0, '00:00'],
    [1, '00:01'],
    [59, '00:59'],
    [60, '01:00'],
    [29 * 60 + 59, '29:59'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3600 + 5 * 60 + 9, '1:05:09'],
    [25 * 3600, '25:00:00'],
  ])('%i 秒は %s', (seconds, expected) => {
    expect(formatCountdown(seconds)).toBe(expected);
  });

  test('小数は切り捨てる', () => {
    expect(formatCountdown(59.9)).toBe('00:59');
  });

  test.each([-1, -3600, NaN, Infinity])('%p は 00:00 として扱う', (seconds) => {
    expect(formatCountdown(seconds)).toBe('00:00');
  });
});
