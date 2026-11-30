import { calendarDotKeys, repeatOccurrenceKeys, toDateKey } from '../repeatDates';

const MON = 1;
const SUN = 64;
const date = (y: number, m: number, d: number) => new Date(y, m - 1, d);
const sorted = (keys: string[]) => [...keys].sort();

describe('repeatOccurrenceKeys', () => {
  const rangeStart = date(2030, 1, 1);
  const rangeEnd = date(2030, 1, 31);

  it('월요일 반복은 앵커 이후의 월요일만 돌려주고 앵커 자신은 제외한다', () => {
    const keys = repeatOccurrenceKeys('2030-01-07', MON, rangeStart, rangeEnd);

    expect(sorted(keys)).toEqual(['2030-01-14', '2030-01-21', '2030-01-28']);
  });

  it('앵커(첫 울림) 이전 날짜는 요일이 맞아도 세지 않는다', () => {
    // 새벽 시각 알람은 서비스데이(일요일 1/6)가 아니라 첫 울림(월요일 1/7)이 앵커다
    const keys = repeatOccurrenceKeys('2030-01-07', SUN | MON, rangeStart, rangeEnd);

    expect(keys).not.toContain('2030-01-06');
    expect(sorted(keys)).toEqual(['2030-01-13', '2030-01-14', '2030-01-20', '2030-01-21', '2030-01-27', '2030-01-28']);
  });

  it('조회 범위 시작 이전은 세지 않는다', () => {
    const keys = repeatOccurrenceKeys('2029-12-03', MON, date(2030, 1, 10), rangeEnd);

    expect(sorted(keys)).toEqual(['2030-01-14', '2030-01-21', '2030-01-28']);
  });

  it('datetime 형식의 앵커도 날짜로 정규화한다', () => {
    const keys = repeatOccurrenceKeys('2030-01-07T01:00:00', MON, rangeStart, rangeEnd);

    expect(sorted(keys)).toEqual(['2030-01-14', '2030-01-21', '2030-01-28']);
  });

  it('요일 비트가 없으면 아무것도 돌려주지 않는다', () => {
    expect(repeatOccurrenceKeys('2030-01-07', 0, rangeStart, rangeEnd)).toEqual([]);
  });
});

describe('calendarDotKeys', () => {
  const rangeStart = date(2030, 1, 1);
  const rangeEnd = date(2030, 1, 31);

  it('기준 날짜를 주지 않으면 앵커와 반복 발생일을 모두 돌려준다', () => {
    expect(sorted(calendarDotKeys('2030-01-07', MON, rangeStart, rangeEnd)))
      .toEqual(['2030-01-07', '2030-01-14', '2030-01-21', '2030-01-28']);
  });

  it('기준 날짜보다 앞선 점은 빼고 기준 날짜 당일은 남긴다', () => {
    expect(sorted(calendarDotKeys('2030-01-07', MON, rangeStart, rangeEnd, '2030-01-21')))
      .toEqual(['2030-01-21', '2030-01-28']);
  });

  it('지난 1회성 알람은 점이 없다', () => {
    expect(calendarDotKeys('2030-01-07T09:00:00', null, rangeStart, rangeEnd, '2030-01-08')).toEqual([]);
  });
});

describe('toDateKey', () => {
  it('로컬 날짜를 YYYY-MM-DD로 만든다', () => {
    expect(toDateKey(date(2030, 1, 7))).toBe('2030-01-07');
  });
});
