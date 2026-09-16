import { getToken } from '@/src/store/authStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { createApiClient } from './client';
import { TransportType, JourneyStatus, RouteCandidate } from './journeys';

// 약속 삭제/수정(본인 이동수단 변경 포함) 성공 시 그 약속의 후보 카드 캐시를 비운다
// (2026-09-10, 7개 화면 13곳에 중복돼 있던 걸 API 계층으로 중앙화). removeParticipant는
// 일부러 여기 포함 안 함 — "내가 탈퇴"와 "방장이 남을 추방"을 같은 함수로 처리하는데,
// 후자는 내 캐시와 무관해서 지우면 안 된다(실제로 현재 "추방" 호출부들은 clear를 안 부름).
// 그 구분은 함수 인자(targetMemberId)만으로는 못 하므로 호출부가 계속 직접 처리한다.
function clearAppointmentCandidates(appointmentId: number): void {
  useRouteCandidatesStore.getState().clear(`a_${appointmentId}`).catch(() => {});
}

export type AppointmentStatus = 'WAITING' | 'ACTIVE' | 'FINISHED';

export type ParticipantLocationResponse = {
  status: boolean;
  message: string;
  data: {
    participant_status: JourneyStatus;
    appointment_status: AppointmentStatus;
    departure_alarm_time: string;
    estimated_arrival: string;
    preparation_time: number;
    interval: number | null;
    which_station: string | null;
    boarding_time: string | null;
    // 후보 알림 카드(2026-09-04, 개인/막차와 동일 필드를 그룹에 확장) —
    // journeys.ts의 LocationResponse.data와 동일한 의미, RouteCandidatesView 참고.
    candidates?: RouteCandidate[];
    no_candidates_reason?: string | null;
  };
};

export type ParticipantArriveResponse = {
  success: boolean;
  message: string;
  data: {
    appointment_status: AppointmentStatus;
  };
};

export type CreateAppointmentPayload = {
  title?: string;
  plan_date: string;
  target_time: string;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  transport_type: TransportType;
};

export type CreateAppointmentResponse = {
  success: boolean;
  message: string;
  data: {
    appointment_id: number;
    invite_code: string;
    participant_status: JourneyStatus;
  } | null;
};

export type UpdateAppointmentPayload = {
  plan_date: string;
  target_time: string;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  transport_type: TransportType;
};

export type UpdateAppointmentResponse = {
  success: boolean;
  message: string;
  data: {
    participant_status: JourneyStatus;
  } | null;
};

export type AppointmentParticipant = {
  member_id: number;
  nickname: string;
  transport_type: 'TRANSIT' | 'DRIVING';
  is_host: boolean;
};

export type AppointmentDetail = {
  appointment_id: number;
  plan_date: string;
  target_time: string;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  invite_code: string;
  appointment_status: string;
  participants: AppointmentParticipant[];
};

export type GetAppointmentResponse = {
  success: boolean;
  message: string;
  data: AppointmentDetail | null;
};

export type DashboardParticipant = {
  nickname: string;
  transport_type: 'TRANSIT' | 'DRIVING';
  estimated_arrival: string | null;
  participant_status: JourneyStatus;
  is_me: boolean;
};

export type DashboardData = {
  target_time: string;
  dest_name: string;
  participants: DashboardParticipant[];
};

export type GetDashboardResponse = {
  success: boolean;
  message: string;
  data: DashboardData | null;
};

export function createAppointmentsApi() {
  const { request } = createApiClient({ getToken });
  return {
    createAppointment: (payload: CreateAppointmentPayload) =>
      request<CreateAppointmentResponse>('/api/appointments', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateAppointment: (appointmentId: number, payload: UpdateAppointmentPayload) =>
      request<UpdateAppointmentResponse>(`/api/appointments/${appointmentId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }).then((res) => { if (res.success) clearAppointmentCandidates(appointmentId); return res; }),
    getAppointment: (appointmentId: number) =>
      request<GetAppointmentResponse>(`/api/appointments/${appointmentId}`, { method: 'GET' }),
    deleteAppointment: (appointmentId: number) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}`,
        { method: 'DELETE' },
      ).then((res) => { if (res.success) clearAppointmentCandidates(appointmentId); return res; }),
    updateParticipantTransport: (appointmentId: number, transport_type: TransportType) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/transport`,
        { method: 'PATCH', body: JSON.stringify({ transport_type }) },
      ).then((res) => { if (res.success) clearAppointmentCandidates(appointmentId); return res; }),
    joinAppointment: (invite_code: string, transport_type: TransportType) =>
      request<{ success: boolean; message: string; data: { appointment_id: number; participant_status: JourneyStatus } | null }>(
        '/api/appointments/join',
        { method: 'POST', body: JSON.stringify({ invite_code, transport_type }) },
      ),
    removeParticipant: (appointmentId: number, targetMemberId: number) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/${targetMemberId}`,
        { method: 'DELETE' },
      ),
    getDashboard: (appointmentId: number) =>
      request<GetDashboardResponse>(`/api/appointments/${appointmentId}/dashboard`, { method: 'GET' }),
    toggleParticipantAlarm: (appointmentId: number, is_active: boolean) =>
      request<{ status: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/active`,
        { method: 'PATCH', body: JSON.stringify({ is_active }) },
      ),
    updateParticipantLocation: (appointmentId: number, lat: number, lng: number) =>
      request<ParticipantLocationResponse>(
        `/api/appointments/${appointmentId}/participants/location`,
        { method: 'PATCH', body: JSON.stringify({ lat, lng }) },
      ),
    arriveParticipant: (appointmentId: number) =>
      request<ParticipantArriveResponse>(
        `/api/appointments/${appointmentId}/participants/arrive`,
        { method: 'PATCH' },
      ),
    // 후보 알림 카드 탭 → 이번 대표(departureAlarmTime)만 교체(2026-09-04,
    // journeysApi.selectPriority()와 동일 설계를 그룹에 확장, override 정책 폐기 2026-09-10).
    // 플라스크 재호출 없음. 다음 재계산은 항상 회원 전역 설정 기준으로 대표가 다시 뽑힌다.
    selectParticipantPriority: (appointmentId: number, departureAlarmTime: string) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/priority-selection`,
        { method: 'PATCH', body: JSON.stringify({ departure_alarm_time: departureAlarmTime }) },
      ),
  };
}
