// getDay()(0=일) → repeat_days 비트
const DAY_TO_BIT = [64, 1, 2, 4, 8, 16, 32];

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 반복 알람의 발생 날짜(앵커 제외, rangeStart~rangeEnd). 요일 비트는 울리는 날 기준이고 앵커가 첫 울림이라 앵커 이전은 세지 않는다.
export function repeatOccurrenceKeys(anchorRaw: string, repeatDays: number, rangeStart: Date, rangeEnd: Date): string[] {
  const anchorKey = anchorRaw.split('T')[0];
  const [year, month, day] = anchorKey.split('-').map(Number);
  const start = new Date(Math.max(new Date(year, month - 1, day).getTime(), rangeStart.getTime()));

  const keys: string[] = [];
  for (let dow = 0; dow < 7; dow++) {
    if (!(repeatDays & DAY_TO_BIT[dow])) continue;
    const cur = new Date(start);
    cur.setDate(cur.getDate() + ((dow - start.getDay() + 7) % 7));
    while (cur <= rangeEnd) {
      const key = toDateKey(cur);
      if (key !== anchorKey) keys.push(key);
      cur.setDate(cur.getDate() + 7);
    }
  }
  return keys;
}
