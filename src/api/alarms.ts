import { createApiClient } from './client';
import { TransportType, JourneyStatus } from './journeys';

export type AlarmType = 'PERSONAL' | 'LAST_TRANSIT' | 'GROUP';

export type AlarmItem = {
  alarm_type: AlarmType;
  journey_id: number | null;
  // 개인/막차 규칙 ID(관리용 — 수정·삭제·스위치). 그룹이면 null. journey_id는 추적(/location 등)용.
  definition_id: number | null;
  appointment_id: number | null;
  dest_name: string;
  dest_lat: number;
  dest_lng: number;
  // 서비스데이 — UI 표시용 아님(READY 판정/스케줄러 기준). 화면 표시는 calendar_date를 쓸 것.
  plan_date: string;
  // UI 표시용 날짜(캘린더 점, 다가오는 일정, 날짜별 목록의 기준) — 항상 non-null(막차는
  // plan_date와 동일값). null 대비 코드에 남아있는 `?? plan_date`는 방어적 코드일 뿐 필수는 아님.
  calendar_date: string | null;
  // 막차(alarm_type === 'LAST_TRANSIT')에서 서버가 아직 계산 전이면 null — 개인/그룹은 항상 non-null
  target_time: string | null;
  departure_alarm_time: string | null;
  transport_type: TransportType;
  is_active: boolean;
  repeat_days: number | null;
  participant_count: number | null;
  my_status: JourneyStatus;
};

export type AlarmsResponse = {
  message: string;
  data: AlarmItem[] | null;
};

export function createAlarmsApi() {
  const { request } = createApiClient({ authenticated: true });
  return {
    getAlarms: (date: string) =>
      request<AlarmsResponse>(`/api/alarms?date=${date}`, { method: 'GET' }),

    getAlarmsByType: (type: AlarmType) =>
      request<AlarmsResponse>(`/api/alarms?type=${type}`, { method: 'GET' }),
  };
}
