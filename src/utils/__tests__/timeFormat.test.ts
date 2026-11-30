import { formatAmPmClock, formatColonClock } from '../timeFormat';

describe('오전/오후 시각 표기', () => {
  it('자정대는 00시로 쓴다', () => {
    expect(formatAmPmClock('2026-11-30T00:30:00')).toBe('오전 00시 30분');
    expect(formatAmPmClock('2026-11-30T00:00:00')).toBe('오전 00시');
    expect(formatColonClock('2026-11-30T00:05:00')).toBe('오전 00:05');
  });

  it('정오와 나머지 시각은 12시간제 그대로다', () => {
    expect(formatAmPmClock('2026-11-30T12:00:00')).toBe('오후 12시');
    expect(formatAmPmClock('2026-11-30T21:07:00')).toBe('오후 9시 7분');
    expect(formatColonClock('2026-11-30T12:30:00')).toBe('오후 12:30');
    expect(formatColonClock('2026-11-30T09:05:00')).toBe('오전 9:05');
  });
});
