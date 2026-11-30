// 백엔드 scheduler.day-boundary-hour와 같은 값 — 프론트에서 서버 설정을 조회할 방법이 없어 상수로 둔다.
export const DAY_BOUNDARY_HOUR = 5;

// 서버의 서비스데이 경계 처리 FCM인지 — 포그라운드·백그라운드가 같은 판정을 써야 한다.
// sync_event가 없으면 태깅 전 서버로 간주하고, 다른 값이면 아니다.
export function isServiceDayRolloverEvent(syncEvent: unknown): boolean {
  return !syncEvent || syncEvent === 'service_day_rollover';
}

// 자정~경계 시각 이전은 아직 전날 서비스데이다. 시각 없이 날짜만 쓰는 막차의 "오늘"이 이 기준이다
// (개인 알람은 울리는 달력 날짜가 기준이라 쓰지 않는다 — 서버 ServiceDayUtils.repeatDayOf와 같은 구분).
export function serviceDayOf(now: Date): Date {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() < DAY_BOUNDARY_HOUR) day.setDate(day.getDate() - 1);
  return day;
}
