// alarmService가 포그라운드 GPS 폴링 응답으로 departureAlarmTime/상태를 받을 때마다, 지금
// 떠 있는 알람 목록 화면에 네트워크 재조회 없이 그 값을 바로 알려주기 위한 초경량 로컬 이벤트
// 버스. (알람 생성 직후 "출발지 확인 중"/"이동 시 자동 계산" 문구가 실제 GPS 응답이 도착할
// 때까지 안 바뀌던 문제 — 화면은 최초 마운트 때만 조회하고 이후엔 아무도 다시 안 불러왔음.)
export type AlarmLocationUpdate = {
  journeyId?: number;
  appointmentId?: number;
  status: string;
  departureAlarmTime: string | null;
};

type Listener = (update: AlarmLocationUpdate) => void;

const listeners = new Set<Listener>();

export function emitAlarmLocationUpdate(update: AlarmLocationUpdate): void {
  listeners.forEach((listener) => listener(update));
}

export function subscribeAlarmLocationUpdate(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// 2차 알람이 실제로 발동(notifee EventType.DELIVERED)한 순간을 알리는 신호 —
// RouteCandidatesView가 이걸로 "지금 이 시각을 지났다"는 리렌더를 트리거해서, 폴링 주기에
// 기대는 10초 간격 타이머 없이도 정확한 타이밍에 카드 잠금을 반영한다(2026-09-22). key는
// alarmService.ts/routeCandidatesStore.ts와 동일한 'j_<id>' | 'a_<id>' 문자열 규약.
type SecondAlarmListener = (key: string) => void;
const secondAlarmListeners = new Set<SecondAlarmListener>();

export function emitSecondAlarmDelivered(key: string): void {
  secondAlarmListeners.forEach((listener) => listener(key));
}

export function subscribeSecondAlarmDelivered(listener: SecondAlarmListener): () => void {
  secondAlarmListeners.add(listener);
  return () => secondAlarmListeners.delete(listener);
}
