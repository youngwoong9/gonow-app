import { getToken } from '@/src/store/authStore';
import { createApiClient } from './client';
import { TransportType, JourneyStatus, RouteCandidate } from './journeys';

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
    // 후보 알림 카드(2026-09-04, 개인/귀가와 동일 필드를 그룹에 확장) —
    // journeys.ts의 LocationResponse.data와 동일한 의미, RouteCandidatesView 참고.
    candidates?: RouteCandidate[];
    effective_priority_type?: string | null;
    effective_transit_type?: string | null;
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
      }),
    getAppointment: (appointmentId: number) =>
      request<GetAppointmentResponse>(`/api/appointments/${appointmentId}`, { method: 'GET' }),
    deleteAppointment: (appointmentId: number) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}`,
        { method: 'DELETE' },
      ),
    updateParticipantTransport: (appointmentId: number, transport_type: TransportType) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/transport`,
        { method: 'PATCH', body: JSON.stringify({ transport_type }) },
      ),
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
    // 후보 알림 카드 탭 → 대표 경로 교체(2026-09-04, journeysApi.selectPriority()와 동일한
    // 설계를 그룹에 확장, 이원 선호 확장 2026-09-08). transitType/priorityType 둘 다 이미
    // 화면에 보여주고 있던 RouteCandidate 값을 그대로 되돌려 보내는 것뿐 — 플라스크 재호출
    // 없음. 둘 다 null이면(표준 옵션이 아닌 카드) 서버가 override는 건드리지 않는다.
    selectParticipantPriority: (appointmentId: number, transitType: string | null, priorityType: string | null, departureAlarmTime: string) =>
      request<{ success: boolean; message: string; data: null }>(
        `/api/appointments/${appointmentId}/participants/priority-selection`,
        { method: 'PATCH', body: JSON.stringify({ transit_type: transitType, priority_type: priorityType, departure_alarm_time: departureAlarmTime }) },
      ),
  };
}
