import { useCalendarStore } from '@/src/store/calendarStore';

// 서버가 알려준 알람 상태(상태·출발 알람 시각)의 통로. 값이 바뀌면 alarmVersion을 올려 목록 화면이
// 다시 조회하게 하고, 열려 있는 후보 카드 화면은 구독해서 바로 잠금에 반영한다.
export type AlarmLocationUpdate = {
  journeyId?: number;
  appointmentId?: number;
  status: string;
  departureAlarmTime: string | null;
};

type Listener = (update: AlarmLocationUpdate) => void;

const listeners = new Set<Listener>();
// 같은 상태가 폴링마다 반복돼 목록을 다시 조회하지 않도록 key별 마지막 상태를 기억한다
const lastSignatures = new Map<string, string>();

export function emitAlarmLocationUpdate(update: AlarmLocationUpdate): void {
  listeners.forEach((listener) => listener(update));
  const key = update.appointmentId != null ? `a_${update.appointmentId}` : `j_${update.journeyId}`;
  const signature = update.status === 'ARRIVED' ? 'ARRIVED' : `${update.status}|${update.departureAlarmTime}`;
  if (lastSignatures.get(key) === signature) return;
  lastSignatures.set(key, signature);
  useCalendarStore.getState().bumpAlarmVersion();
}

// 다음 응답은 값이 같아도 목록을 갱신한다 — 알람을 다시 시작했거나, 신호에 없는 값(막차 목표 시각)이 바뀐 경우
export function forgetAlarmState(key: string): void {
  lastSignatures.delete(key);
}

let lastServerList: { signature: string; version: number } | null = null;

// 앱이 서버에서 읽은 전체 알람 목록을 지난번과 비교해, 삭제 푸시를 놓쳐도 목록 화면이 따라오게 한다.
// 그사이 alarmVersion이 올랐으면 화면이 지난번보다 새 목록을 들고 있을 수 있어, 서버 값이 같아도 갱신한다.
export function syncAlarmListWithServer(alarms: readonly unknown[]): boolean {
  const signature = JSON.stringify(alarms);
  const { alarmVersion, bumpAlarmVersion } = useCalendarStore.getState();
  const outdated = lastServerList != null
    && (lastServerList.signature !== signature || lastServerList.version !== alarmVersion);
  if (outdated) bumpAlarmVersion();
  lastServerList = { signature, version: useCalendarStore.getState().alarmVersion };
  return outdated;
}

export function subscribeAlarmLocationUpdate(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// 방장의 약속 삭제·추방. 값을 남기지 않아, 알림이 온 순간 떠 있는 화면만 반응한다.
export type AppointmentGoneReason = 'deleted' | 'removed';
type AppointmentGoneListener = (appointmentId: number, reason: AppointmentGoneReason) => void;
const appointmentGoneListeners = new Set<AppointmentGoneListener>();

export function emitAppointmentGone(appointmentId: number, reason: AppointmentGoneReason): void {
  appointmentGoneListeners.forEach((listener) => listener(appointmentId, reason));
}

export function subscribeAppointmentGone(listener: AppointmentGoneListener): () => void {
  appointmentGoneListeners.add(listener);
  return () => appointmentGoneListeners.delete(listener);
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
