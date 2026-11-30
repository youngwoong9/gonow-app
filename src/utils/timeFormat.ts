// 자정(0시)대는 12가 아니라 00으로 쓴다. 정오는 12 그대로.
function toDisplayHour(h: number): string {
  if (h === 0) return '00';
  return String(h > 12 ? h - 12 : h);
}

// "오전/오후 H시 [M분]" — 도착 예정 대시보드, 알림 문구
export function formatAmPmClock(isoString: string): string {
  const d = new Date(isoString);
  const h = d.getHours();
  const m = d.getMinutes();
  const period = h < 12 ? '오전' : '오후';
  return m === 0 ? `${period} ${toDisplayHour(h)}시` : `${period} ${toDisplayHour(h)}시 ${m}분`;
}

// "오전/오후 H:MM" — 경로 후보 카드, 다가오는 일정
export function formatColonClock(isoString: string): string {
  const d = new Date(isoString);
  const h = d.getHours();
  const period = h < 12 ? '오전' : '오후';
  return `${period} ${toDisplayHour(h)}:${String(d.getMinutes()).padStart(2, '0')}`;
}
