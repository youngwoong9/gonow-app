import { getToken } from '@/src/store/authStore';
import { createApiClient } from './client';
import { TransportType, JourneyStatus } from './journeys';

export type AlarmType = 'PERSONAL' | 'HOME' | 'GROUP';

export type AlarmItem = {
  alarm_type: AlarmType;
  journey_id: number | null;
  appointment_id: number | null;
  dest_name: string;
  dest_lat: number;
  dest_lng: number;
  // 서비스데이 — UI 표시용 아님(READY 판정/스케줄러 기준). 화면 표시는 calendar_date를 쓸 것.
  plan_date: string;
  // UI 표시용 날짜(캘린더 점, 다가오는 일정, 날짜별 목록의 기준) — 항상 non-null(막차 모드는
  // plan_date와 동일값). null 대비 코드에 남아있는 `?? plan_date`는 방어적 코드일 뿐 필수는 아님.
  calendar_date: string | null;
  // 막차 모드(is_last_mode)에서 서버가 아직 계산 전이면 null — 데드라인 모드/개인/그룹은 항상 non-null
  target_time: string | null;
  departure_alarm_time: string | null;
  transport_type: TransportType;
  is_active: boolean;
  is_last_mode: boolean;
  repeat_days: number | null;
  appointment_status: string | null;
  participant_count: number | null;
  my_status: JourneyStatus;
};

export type AlarmsResponse = {
  success: boolean;
  message: string;
  data: AlarmItem[] | null;
};

export function createAlarmsApi() {
  const { request } = createApiClient({ getToken });
  return {
    getAlarms: (date: string) =>
      request<AlarmsResponse>(`/api/alarms?date=${date}`, { method: 'GET' }),

    getAlarmsByType: (type: AlarmType) =>
      request<AlarmsResponse>(`/api/alarms?type=${type}`, { method: 'GET' }),
  };
}
