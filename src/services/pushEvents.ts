import {
  abandonTracking,
  addActiveId,
  captureTrackingSession,
  completeArrivalsFromPush,
  getAlarmNavInfo,
  pollOnceNow,
  releaseTracking,
  resetPollingState,
  saveAlarmNavInfo,
  startGpsPolling,
  type AlarmNavInfo,
} from '@/src/tasks/backgroundLocationTask';
import { getReadyAnchor, exitReadyGeofenceMode } from '@/src/tasks/readyGeofenceTask';
import { enterDepartingGeofenceMode } from '@/src/tasks/departingGeofenceTask';
import { alarmService } from '@/src/services/alarmService';
import { emitAppointmentGone, type AppointmentGoneReason } from '@/src/services/alarmEvents';
import { callWithAuth, verifySessionOnRevokeSignal, xhrJson } from '@/src/api/client';
import { loadSession, useAuthStore } from '@/src/store/authStore';
import { useAppointmentStatusStore } from '@/src/store/appointmentStatusStore';
import { useCalendarStore } from '@/src/store/calendarStore';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { isServiceDayRolloverEvent } from '@/src/utils/serviceDay';
import { parseIdList } from '@/src/utils/pushIds';
import { dlog } from '@/src/utils/deviceLogger';
import { InteractionManager } from 'react-native';

// 서버 FCM Data 처리 — 포그라운드 리스너(app/_layout.tsx)와 백그라운드 태스크(backgroundAlarmTask.ts)가 함께 쓴다.
// 포그라운드는 메모리 러너(alarmService)로 추적을 시작한다. 백그라운드는 러너 없이 nav info와 폴링 구독만
// 준비하고, 러너는 앱 복귀 때의 복원이 만든다. FCM으로 깨어난 시점엔 FGS를 새로 켤 수 없다(Android 정책).

const FETCH_TIMEOUT_MS = 15000;

type FetchedNavInfo = AlarmNavInfo & { destination: string };

// 백그라운드에서는 fetch의 타임아웃이 제때 안 걸려 XHR로 조회한다.
async function fetchDetail(path: string): Promise<any> {
  try {
    const res = await callWithAuth((token) => xhrJson('GET', path, token, undefined, FETCH_TIMEOUT_MS));
    return res?.data ?? null;
  } catch (e: any) {
    dlog('FCM', `[push] 조회 실패 — ${path} reason:${e?.message ?? e}`);
    return null;
  }
}

async function fetchJourneyNavInfo(journeyId: number): Promise<{ nav: FetchedNavInfo; isActive: boolean } | null> {
  const d = await fetchDetail(`/api/journeys/${journeyId}`);
  if (!d) return null;
  return {
    isActive: d.is_active !== false,
    nav: {
      destLat: d.dest_lat,
      destLng: d.dest_lng,
      destination: d.dest_name,
      transportMode: toTransportMode(d.transport_type === 'DRIVING'),
      isLastMode: d.journey_type === 'LAST_TRANSIT',
      repeatDays: d.repeat_days ?? undefined,
      definitionId: d.definition_id ?? undefined,
    },
  };
}

async function fetchAppointmentNavInfo(appointmentId: number): Promise<FetchedNavInfo | null> {
  const d = await fetchDetail(`/api/appointments/${appointmentId}`);
  if (!d) return null;
  // 그룹 약속은 이동수단을 참가자마다 고르므로 내 참가자 정보에서 읽는다
  const memberId = useAuthStore.getState().memberId ?? (await loadSession()).memberId;
  const mine = d.participants?.find((p: any) => p.member_id === memberId);
  return {
    destLat: d.dest_lat,
    destLng: d.dest_lng,
    destination: d.dest_name,
    transportMode: toTransportMode(mine?.transport_type === 'DRIVING'),
  };
}

function startJourneyRunner(journeyId: number, nav: FetchedNavInfo): Promise<void> {
  return alarmService.start({ ...nav, alarmType: nav.isLastMode ? 'lastTransit' : 'personal', journeyId });
}

function startGroupRunner(appointmentId: number, nav: FetchedNavInfo): Promise<void> {
  return alarmService.start({ ...nav, alarmType: 'group', appointmentId });
}

async function trackWithoutRunner(journeyId: number | undefined, appointmentId: number | undefined, nav: AlarmNavInfo | undefined): Promise<void> {
  if (nav) await saveAlarmNavInfo(journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`, nav);
  await addActiveId(journeyId, appointmentId);
}

// 방장이 목적지·날짜·시각을 고치면 서버가 내 상태와 계산값을 초기화한다 — 옛 추적을 모두 풀고 새 일정으로 다시 시작한다.
async function restartAfterHostEdit(appointmentId: number, inForeground: boolean): Promise<void> {
  const key = `a_${appointmentId}`;
  await releaseTracking(key);
  const isStale = captureTrackingSession(key);
  const nav = await fetchAppointmentNavInfo(appointmentId);
  if (isStale()) {
    dlog('FCM', `[push] 방장 수정 — key:${key} 조회하는 동안 알람이 바뀌어 중단`);
    return;
  }
  if (nav && inForeground) {
    await startGroupRunner(appointmentId, nav);
    return;
  }
  // 조회에 실패하면 남아 있는 nav info로 폴링만 이어 간다 — 다음 응답이 새 일정 기준으로 상태를 옮긴다.
  await resetPollingState(key);
  const isCancelled = captureTrackingSession(key);
  await trackWithoutRunner(undefined, appointmentId, nav ?? undefined);
  await startGpsPolling();
  // 다음 틱을 기다리지 않고 지금 위치로 계산한다. 측정이 안 되면 내부 폴백이 구독에 넘긴다.
  await pollOnceNow(key, 'host_edit_fcm', isCancelled);
}

// 반환값: 러너 없이 추적 목록에 넣었으면 true(폴링 구독을 켜야 한다)
async function startTodaysJourney(journeyId: number, inForeground: boolean): Promise<boolean> {
  if (inForeground && alarmService.isRunning(journeyId)) {
    dlog('FCM', `[push] journeyId:${journeyId} 이미 실행 중 — skip`);
    return false;
  }
  const fetched = await fetchJourneyNavInfo(journeyId);
  // 스위치를 끈 알람도 서버는 회차를 만들어 알린다 — 추적을 시작하면 출발 알람이 울린다
  if (fetched && !fetched.isActive) {
    dlog('FCM', `[push] journeyId:${journeyId} 비활성 알람 — 추적하지 않음`);
    return false;
  }
  if (inForeground) {
    if (fetched) await startJourneyRunner(journeyId, fetched.nav);
    return false;
  }
  // 회차 ID가 매일 바뀌어 어제 nav info로는 목적지를 못 읽는다. 조회에 실패해도 목록에는 넣는다(복원이 채운다).
  await trackWithoutRunner(journeyId, undefined, fetched?.nav);
  return true;
}

async function startTodaysAppointment(appointmentId: number, inForeground: boolean): Promise<boolean> {
  if (inForeground && alarmService.isRunning(undefined, appointmentId)) {
    dlog('FCM', `[push] appointmentId:${appointmentId} 이미 실행 중 — skip`);
    return false;
  }
  const nav = await fetchAppointmentNavInfo(appointmentId);
  if (inForeground) {
    if (nav) await startGroupRunner(appointmentId, nav);
    return false;
  }
  await trackWithoutRunner(undefined, appointmentId, nav ?? undefined);
  return true;
}

async function startTodaysAlarms(journeyIds: number[], appointmentIds: number[], inForeground: boolean): Promise<void> {
  const guard = (label: string, started: Promise<boolean>) => started.catch((e: any) => {
    dlog('FCM', `[push] ${label} 시작 실패 — reason:${e?.message ?? e}`);
    return false;
  });
  const needsPolling = await Promise.all([
    ...journeyIds.map((id) => guard(`journeyId:${id}`, startTodaysJourney(id, inForeground))),
    ...appointmentIds.map((id) => guard(`appointmentId:${id}`, startTodaysAppointment(id, inForeground))),
  ]);
  if (needsPolling.some(Boolean)) await startGpsPolling();
  useCalendarStore.getState().bumpAlarmVersion();
}

// 백그라운드는 FCM 시점에 위치를 새로 재지 않고, READY 지오펜스에 들어갈 때 찍어 둔 앵커로 바로 DEPARTING 지오펜스를 건다.
async function handOffToDeparting(key: string, journeyId?: number, appointmentId?: number): Promise<void> {
  const isStale = captureTrackingSession(key);
  const anchor = await getReadyAnchor(key);
  if (!anchor) {
    // READY 지오펜스가 없던 경우(등록 실패 등)는 폴링이 이어받는다
    dlog('READY', `key:${key} 캐시된 앵커 없음 — 폴링으로 폴백`);
    await addActiveId(journeyId, appointmentId, isStale);
    await startGpsPolling().catch(() => {});
    return;
  }
  const nav = await getAlarmNavInfo(key);
  dlog('READY', `key:${key} departing_transition — 캐시된 앵커(${anchor.latitude.toFixed(6)}, ${anchor.longitude.toFixed(6)})로 DEPARTING 지오펜스 전환`);
  await exitReadyGeofenceMode(key).catch(() => {});
  await enterDepartingGeofenceMode(key, anchor.latitude, anchor.longitude, nav?.destLat, nav?.destLng, isStale);
}

async function applyDepartingTransition(journeyIds: number[], appointmentIds: number[], inForeground: boolean): Promise<void> {
  if (inForeground) {
    // 러너로 지금 위치를 보내 서버 상태를 확인한다 — DEPARTING이면 지오펜스 전환까지 처리된다
    journeyIds.forEach((id) => alarmService.pollNow(id, undefined, 'departing_transition'));
    appointmentIds.forEach((id) => alarmService.pollNow(undefined, id, 'departing_transition'));
    return;
  }
  await Promise.all([
    ...journeyIds.map((id) => handOffToDeparting(`j_${id}`, id, undefined)),
    ...appointmentIds.map((id) => handOffToDeparting(`a_${id}`, undefined, id)),
  ]);
}

// 방장이 약속을 지웠거나 나를 내보냈다 — 추적과 예약 알람을 풀고 열린 화면에 알린다.
async function leaveAppointment(appointmentId: number, reason: AppointmentGoneReason): Promise<void> {
  await abandonTracking(`a_${appointmentId}`);
  emitAppointmentGone(appointmentId, reason);
  // 화면이 닫히는 전환 중에 목록이 다시 그려지면 Fabric이 죽을 수 있어 뒤로 미룬다
  InteractionManager.runAfterInteractions(() => useCalendarStore.getState().bumpAlarmVersion());
}

function refreshAppointmentViews(appointmentId: number): void {
  useAppointmentStatusStore.getState().bumpParticipants(appointmentId);
  useCalendarStore.getState().bumpAlarmVersion();
}

function resolveHandler(data: Record<string, unknown>, inForeground: boolean): (() => Promise<void>) | null {
  const event = data.sync_event;
  if (event === 'session_revoked') return () => verifySessionOnRevokeSignal();

  const appointmentId = data.appointment_id ? Number(data.appointment_id) : null;
  if (appointmentId != null) {
    // 방장의 약속 수정은 sync_event 없이 내 참가 상태만 온다
    if (!event && data.participant_status) {
      return async () => {
        refreshAppointmentViews(appointmentId);
        if (data.participant_status === 'READY') await restartAfterHostEdit(appointmentId, inForeground);
        else await abandonTracking(`a_${appointmentId}`);
      };
    }
    if (event === 'participants_changed') return async () => refreshAppointmentViews(appointmentId);
    if (event === 'appointment_deleted' || event === 'removed_from_appointment') {
      return () => leaveAppointment(appointmentId, event === 'appointment_deleted' ? 'deleted' : 'removed');
    }
  }

  if (event === 'auto_arrived') return () => completeArrivalsFromPush(data);

  const journeyIds = parseIdList(data.journey_ids);
  const appointmentIds = parseIdList(data.appointment_ids);
  if (journeyIds.length === 0 && appointmentIds.length === 0) return null;
  if (event === 'departing_transition') return () => applyDepartingTransition(journeyIds, appointmentIds, inForeground);
  if (isServiceDayRolloverEvent(event)) return () => startTodaysAlarms(journeyIds, appointmentIds, inForeground);
  return null;
}

// 반환값: 동기화 이벤트라 처리했으면 true. false면 화면에 보여줄 일반 알림이다.
export async function handlePushEvent(data: Record<string, unknown>, inForeground: boolean): Promise<boolean> {
  const handler = resolveHandler(data, inForeground);
  if (!handler) return false;
  const label = `${inForeground ? '포그라운드' : '백그라운드'} data:${JSON.stringify(data)}`;
  dlog('FCM', `[push] 처리 시작 — ${label}`);
  try {
    await handler();
  } catch (e: any) {
    dlog('FCM', `[push] 처리 실패 — ${label} reason:${e?.message ?? e}`);
  }
  return true;
}
