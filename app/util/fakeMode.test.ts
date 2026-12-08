import { fakeCountdownSeconds, fakeScheduleKind, fakeScheduleSummary } from './fakeMode';

describe('fakeMode countdown', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  test.each([
    [undefined, 'none'],
    ['countdown', 'countdown'],
    ['countdown:10', 'countdown'],
    ['both', 'both'],
    ['countdownx', 'none'],
  ])('NAIR_FAKE_SCHEDULE=%p は %s', (value, expected) => {
    if (value === undefined) delete process.env.NAIR_FAKE_SCHEDULE;
    else process.env.NAIR_FAKE_SCHEDULE = value;
    expect(fakeScheduleKind()).toBe(expected);
  });

  test.each([
    ['countdown', 1790],
    ['countdown:', 1790],
    ['countdown:abc', 1790],
    ['countdown:0', 1790],
    ['countdown:-5', 1790],
    ['countdown:10', 10],
  ])('NAIR_FAKE_SCHEDULE=%p の開始までの秒数は %i', (value, expected) => {
    process.env.NAIR_FAKE_SCHEDULE = value;
    expect(fakeCountdownSeconds()).toBe(expected);
  });

  test('countdown は開始前は予約、開始後は放送中として同じ番組を返す', () => {
    jest.isolateModules(() => {
      process.env.NAIR_FAKE_SCHEDULE = 'countdown:100';
      const fake = require('./fakeMode');

      const before = fake.fakeScheduleSummary(1000);
      expect(before.current).toBeNull();
      expect(before.reserved).toMatchObject({ status: 'reserved', onAirBeginAt: 1100 });

      const after = fake.fakeScheduleSummary(1100);
      expect(after.reserved).toBeNull();
      expect(after.current).toMatchObject({
        status: 'onAir',
        nicoliveProgramId: before.reserved.nicoliveProgramId,
        onAirBeginAt: 1100,
      });
    });
  });

  test('countdown 以外では従来のパターンを返す', () => {
    delete process.env.NAIR_FAKE_SCHEDULE;
    expect(fakeScheduleSummary(1000)).toEqual({ current: null, reserved: null });
  });
});
