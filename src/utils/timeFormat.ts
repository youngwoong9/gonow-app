// "오전/오후 H시 [M분]" 포맷 — 후보 알림 카드/도착 예정 대시보드 등 여러 화면이 공통으로
// 쓴다(2026-09-10, 4곳에 복붙돼 있던 동일 구현을 통합).
export function formatAmPmClock(isoString: string): string {
  const d = new Date(isoString);
  const h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? '오후' : '오전';
  const displayH = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return m === 0 ? `${ampm} ${displayH}시` : `${ampm} ${displayH}시 ${m}분`;
}
