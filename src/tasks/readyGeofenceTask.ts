import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { SessionExpiredError } from '@/src/store/authStore';
import { sendDebugNotification, syncStagedAlarms, AlarmType } from '@/src/utils/notifications';
import { dlog } from '@/src/utils/deviceLogger';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import { isStaleAnchorExit } from '@/src/utils/geoDistance';
import {
  registerGeofenceModes,
  SESSION_READY_KEY,
  ALARM_NAV_INFO_KEY,
  patchLocation,
  resumeKeyPolling,
  waitAndBeginLocationCall,
  reflectLocationResponse,
  completeArrival,
  setInFlight,
  markAsGeofenceRegistrationError,
  formatGeofenceError,
  restoreForegroundServiceOnGeofenceWake,
  isPermanentLocationFailure,
  stopTrackingOnPermanentFailure,
  captureTrackingSession,
} from '@/src/tasks/backgroundLocationTask';
import { enterDepartingGeofenceMode } from '@/src/tasks/departingGeofenceTask';

export const READY_GEOFENCE_TASK = 'READY-GEOFENCE-TASK';

// key(j_<id>|a_<id>) → 앵커(500m EXIT) 좌표. 지오펜스 identifier도 key를 그대로 쓴다.
const READY_GEOFENCE_REGIONS_KEY = 'gonow_ready_geofence_regions';

type ReadyRegions = Record<string, { latitude: number; longitude: number }>;

let regionLockQueue: Promise<void> = Promise.resolve();
function withRegionLock(fn: () => Promise<void>): Promise<void> {
  const run = regionLockQueue.then(fn, fn);
  regionLockQueue = run.catch(() => {});
  return run;
}

// departingGeofenceTask.ts/movingGeofenceTask.ts에서 실기기로 확인된 동시성 버그(같은 콜백이
// 중복 전달되거나 여러 지오펜스가 거의 동시에 발화하면 각자 독립적으로 GPS+서버 호출) 방지 —
// 처음부터 적용. 배경은 departingGeofenceTask.ts의 동일한 이름 함수 주석 참고.
const keyLockQueues: Record<string, Promise<void>> = {};
function withKeyLock(key: string, fn: () => Promise<void>): Promise<void> {
  const prior = keyLockQueues[key] ?? Promise.resolve();
  const run = prior.then(fn, fn);
  const settled = run.catch(() => {});
  keyLockQueues[key] = settled;
  // 아직 자신이 최신 체인이면(그사이 같은 key로 새 호출이 안 들어왔으면) 정리 —
  // 안 지우면 앱 수명 내내 한번 등장한 key마다 엔트리가 영구히 쌓인다.
  settled.then(() => {
    if (keyLockQueues[key] === settled) delete keyLockQueues[key];
  });
  return run;
}

async function loadRegions(): Promise<ReadyRegions> {
  try {
    const raw = await AsyncStorage.getItem(READY_GEOFENCE_REGIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function saveRegionsAndSync(regions: ReadyRegions): Promise<void> {
  await AsyncStorage.setItem(READY_GEOFENCE_REGIONS_KEY, JSON.stringify(regions));
  const entries = Object.entries(regions);
  if (entries.length === 0) {
    const isRunning = await Location.hasStartedGeofencingAsync(READY_GEOFENCE_TASK).catch(() => false);
    if (isRunning) await Location.stopGeofencingAsync(READY_GEOFENCE_TASK).catch(() => {});
    return;
  }
  const geofenceRegions: Location.LocationRegion[] = entries.map(([key, anchor]) => ({
    identifier: key,
    latitude: anchor.latitude,
    longitude: anchor.longitude,
    radius: 500,
    notifyOnEnter: false,
    notifyOnExit: true, // 앵커 500m 이탈 → 재계산(재센터링) 또는 DEPARTING
  }));
  try {
    await Location.startGeofencingAsync(READY_GEOFENCE_TASK, geofenceRegions);
  } catch (e) {
    dlog('READY', `지오펜스 네이티브 등록 실패 — ${formatGeofenceError(e)}`);
    throw markAsGeofenceRegistrationError(e);
  }
}

function parseKey(key: string): { journeyId?: number; appointmentId?: number } {
  if (key.startsWith('j_')) return { journeyId: Number(key.slice(2)) };
  if (key.startsWith('a_')) return { appointmentId: Number(key.slice(2)) };
  return {};
}

// READY 진입/재센터링 시 공통 호출. 다른 상태의 enterXGeofenceMode()와 달리 앵커가 유동적이라
// "이미 등록돼 있으면 skip"이 아니라 항상 덮어쓴다.
export function enterReadyGeofenceMode(
  key: string,
  anchorLat: number,
  anchorLng: number,
  isStale: () => boolean,
): Promise<void> {
  return withRegionLock(async () => {
    if (isStale()) {
      dlog('READY', `key:${key} 그 사이 알람 중지/재시작 — 등록 안 함`);
      return;
    }
    const regions = await loadRegions();
    regions[key] = { latitude: anchorLat, longitude: anchorLng };
    await saveRegionsAndSync(regions);
    dlog('READY', `key:${key} 등록/재센터링 완료 — 앵커(${anchorLat.toFixed(6)}, ${anchorLng.toFixed(6)})`);
  });
}

// 해제해도 남은 key는 다시 등록해야 한다. 그 등록이 실패해도 호출부의 후속 처리는 끊기지 않게 예외를 삼킨다.
export async function exitReadyGeofenceMode(key: string): Promise<void> {
  try {
    await withRegionLock(async () => {
      const regions = await loadRegions();
      if (!(key in regions)) return;
      delete regions[key];
      await saveRegionsAndSync(regions);
      dlog('READY', `key:${key} 해제 완료`);
    });
  } catch (e) {
    dlog('READY', `key:${key} 해제 중 남은 지오펜스 재등록 실패 — 폴링으로 전환: ${String(e)}`);
    await fallbackAllToPolling();
  }
}

// 재부팅 복구(bootRecoveryTask.ts) 전용 — reconcile과 달리 orphan이 없어도(= 바뀐 게 없어도)
// 무조건 다시 startGeofencingAsync를 호출한다. 재부팅은 OS가 등록해둔 지오펜스 자체를
// 전부 지워버리는데(reconcile은 "바뀐 게 없으면 재호출 안 함"이라 이 상황을 못 고친다),
// 저장된 좌표는 그대로 남아있으니 그걸로 다시 등록만 해주면 된다.
export async function reregisterReadyGeofences(): Promise<void> {
  try {
    await withRegionLock(async () => saveRegionsAndSync(await loadRegions()));
  } catch (e) {
    dlog('READY', `재등록 실패 — 폴링으로 전환: ${String(e)}`);
    await fallbackAllToPolling();
  }
}

export async function reconcileReadyGeofences(activeKeys: string[]): Promise<void> {
  const regions = await loadRegions();
  const activeSet = new Set(activeKeys);
  const orphanKeys = Object.keys(regions).filter((k) => !activeSet.has(k));
  if (orphanKeys.length === 0) return;
  dlog('READY', `정합화 — orphan 제거: ${orphanKeys}`);
  await withRegionLock(async () => {
    const current = await loadRegions();
    for (const k of orphanKeys) delete current[k];
    await saveRegionsAndSync(current);
  });
}

// 지오펜스 등록/GPS 실패 시 폴백 — 폴링이 다음 응답(READY)에서 지오펜스를 다시 건다.
async function fallbackToPolling(journeyId: number | undefined, appointmentId: number | undefined, markFailure: boolean, isStale: () => boolean): Promise<void> {
  await resumeKeyPolling(journeyId, appointmentId, markFailure, isStale);
}

// OS 등록에 실패하면 저장 기록을 비우고 전부 폴링으로 넘긴다 — 기록이 남으면 등록된 것으로 보인다.
async function fallbackAllToPolling(): Promise<void> {
  const captured = new Map(Object.keys(await loadRegions()).map((k) => [k, captureTrackingSession(k)]));
  let affected: { key: string; isStale: () => boolean }[] = [];
  await withRegionLock(async () => {
    // 앞서 줄 선 해제가 지운 key는 되살리지 않고, 대기하는 사이 등록된 key는 함께 넘긴다.
    affected = Object.keys(await loadRegions()).map((key) => ({ key, isStale: captured.get(key) ?? captureTrackingSession(key) }));
    await saveRegionsAndSync({});
  });
  for (const { key, isStale } of affected) {
    const parsed = parseKey(key);
    await fallbackToPolling(parsed.journeyId, parsed.appointmentId, false, isStale);
  }
}

registerGeofenceModes({ enterReadyGeofenceMode, exitReadyGeofenceMode });

TaskManager.defineTask(READY_GEOFENCE_TASK, async ({ data, error }) => {
  const t0 = Date.now();
  if (error) {
    dlog('READY', `태스크 에러: ${JSON.stringify(error)}`);
    return;
  }

  const sessionReady = await AsyncStorage.getItem(SESSION_READY_KEY);
  if (sessionReady !== '1') {
    dlog('READY', '세션 미준비 — init() 완료 전 skip');
    return;
  }

  const { eventType, region } = (data as { eventType?: number; region?: Location.LocationRegion & { error?: string } }) ?? {};
  dlog('READY', `발화 — eventType:${eventType} identifier:${region?.identifier ?? '-'}`);
  await restoreForegroundServiceOnGeofenceWake();

  if (eventType === -1) {
    const errorMsg = region?.error ?? 'unknown';
    dlog('READY', `지오펜스 등록 실패 감지 — ${errorMsg}`);
    await sendDebugNotification('READY 지오펜스 등록 실패 감지', String(errorMsg));
    await fallbackAllToPolling();
    return;
  }

  const key = region?.identifier;
  if (!key) {
    dlog('READY', 'identifier 없음 — skip');
    return;
  }
  if (eventType !== Location.LocationGeofencingEventType.Exit) {
    dlog('READY', `무시 대상 이벤트 — eventType:${eventType}`);
    return;
  }

  const { journeyId, appointmentId } = parseKey(key);
  if (journeyId == null && appointmentId == null) {
    dlog('READY', `key 파싱 실패 — key:${key}`);
    return;
  }

  await withKeyLock(key, async () => {
    const isStale = captureTrackingSession(key);
    const stillRegistered = key in (await loadRegions());
    if (!stillRegistered) {
      dlog('READY', `key:${key} 이미 처리됨(동시 발화) — skip`);
      return;
    }

    let coords: { latitude: number; longitude: number } | null = null;
    try {
      coords = await getAccurateCurrentPosition('READY 지오펜스');
    } catch {}
    if (!coords) {
      if (isStale()) return;
      dlog('READY', `key:${key} +${Date.now() - t0}ms 신규 GPS 획득 실패 — 폴백`);
      await sendDebugNotification('신규 GPS 획득 실패 → 폴백', `key:${key}`);
      await exitReadyGeofenceMode(key);
      await fallbackToPolling(journeyId, appointmentId, true, isStale);
      return;
    }

    // 재센터링은 key를 해제하지 않아 위의 "이미 처리됨" 검사가 통하지 않는다. 같은 앵커 EXIT가 중복
    // 도착하면 방금 재센터링한 앵커 위에서 /location이 또 나가므로, 앵커와 거의 같은 위치면 건너뛴다.
    const anchor = (await loadRegions())[key];
    if (anchor) {
      const { stale, distanceM } = isStaleAnchorExit(anchor, coords);
      if (stale) {
        dlog('READY', `key:${key} 앵커 EXIT인데 현재 위치가 앵커에서 ${Math.round(distanceM)}m — 낡은 이벤트로 보고 스킵`);
        return;
      }
    }

    // 폴링 드라이버와 공유하는 진행 중 상태 — 겹친 호출은 이 이벤트 이전 위치를 보낸 것이라 스킵하면
    // 이번 이탈을 놓친다. 끝나길 기다렸다가, 그사이 폴링이 처리해 지오펜스가 해제됐으면 그만둔다.
    const { began, waitedMs } = await waitAndBeginLocationCall(key);
    if (!began) {
      dlog('READY', `key:${key} 진행 중인 호출이 ${waitedMs}ms 안에 안 끝남 — 스킵`);
      return;
    }
    if (waitedMs > 0) {
      if (!(key in (await loadRegions()))) {
        await setInFlight(key, false);
        dlog('READY', `key:${key} ${waitedMs}ms 대기 중 폴링이 먼저 처리 — 스킵`);
        return;
      }
      dlog('READY', `key:${key} 진행 중인 호출 ${waitedMs}ms 대기 후 이어서 처리`);
    }
    if (isStale()) {
      await setInFlight(key, false);
      dlog('READY', `key:${key} 위치 측정 중 알람 중지/재시작 — 호출하지 않음`);
      return;
    }
    try {
      const response = journeyId != null
        ? await patchLocation(`/api/journeys/${journeyId}/location`, coords.latitude, coords.longitude)
        : await patchLocation(`/api/appointments/${appointmentId}/participants/location`, coords.latitude, coords.longitude);
      if (isStale()) {
        dlog('READY', `key:${key} 호출 중 알람 중지/재시작 — 응답 버림`);
        return;
      }

      reflectLocationResponse(key, journeyId, appointmentId, response?.data);
      const status = journeyId != null ? response?.data?.journey_status : response?.data?.participant_status;
      const departureAlarmTime = response?.data?.departure_alarm_time;
      const preparationTime = response?.data?.preparation_time;
      const destName = response?.data?.dest_name;
      const elapsed = Date.now() - t0;
      const appStateLabel = AppState.currentState === 'active' ? '포그라운드' : '백그라운드';
      dlog('READY', `key:${key} +${elapsed}ms /location 응답 status:${status} (${appStateLabel})`);
      await sendDebugNotification(`앵커 EXIT[->재센터링] (${appStateLabel})`, `+${elapsed}ms key:${key} status:${status}`);

      const navRaw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      const nav = navRaw ? JSON.parse(navRaw)[key] : undefined;
      const alarmType: AlarmType = journeyId == null ? 'group' : nav?.isLastMode ? 'lastTransit' : 'personal';

      // departureAlarmTime이 null이어도(NO_ROUTE 확정) 호출해야 이전에 예약된 로컬 알람이 취소된다.
      if (status === 'READY' || status === 'DEPARTING') {
        dlog('READY', `key:${key} ${status} — 단계별 알람 동기화`);
        await syncStagedAlarms(
          key, alarmType, destName ?? nav?.destination,
          journeyId, appointmentId,
          preparationTime ?? 0, departureAlarmTime,
          nav?.destLat, nav?.destLng, nav?.transportMode, nav?.isLastMode, isStale,
        );
      }
      if (isStale()) return;

      if (status === 'DEPARTING') {
        dlog('READY', `key:${key} → DEPARTING 확정, DEPARTING 지오펜스로 전환`);
        await exitReadyGeofenceMode(key);
        // 방금 확보한 좌표를 앵커로 그대로 전달 — 이 좌표는 실제 GPS 판독값이라 Phase 1
        // 당시의 "폴링 응답 근사치" 문제가 없음(departingGeofenceTask.ts 주석 참고).
        await enterDepartingGeofenceMode(key, coords.latitude, coords.longitude, nav?.destLat, nav?.destLng, isStale);
      } else if (status === 'READY') {
        // 해제 없이 덮어써야 네이티브 재등록이 한 번만 일어난다.
        dlog('READY', `key:${key} 여전히 READY — 재센터링`);
        await enterReadyGeofenceMode(key, coords.latitude, coords.longitude, isStale);
      } else if (status === 'ARRIVED') {
        // 이 호출 사이에 서버의 지각 정리가 먼저 ARRIVED로 바꾼 경우 — 로컬 알람·캐시까지 정리한다.
        dlog('READY', `key:${key} → ARRIVED 확정(지각 정리 등으로 이미 종료됨), 정리`);
        await exitReadyGeofenceMode(key);
        await completeArrival(key);
      } else {
        // 진짜 예상 밖 상태 — 방어적으로 지오펜스만 정리.
        dlog('READY', `key:${key} 예상 밖 status:${status} — READY 지오펜스만 정리`);
        await exitReadyGeofenceMode(key);
      }
    } catch (e: any) {
      if (isStale()) return;
      if (e instanceof SessionExpiredError) {
        dlog('READY', `key:${key} 세션 만료 — 폴백 없이 지오펜스만 해제`);
        await exitReadyGeofenceMode(key);
        return;
      }
      if (isPermanentLocationFailure(e)) {
        await exitReadyGeofenceMode(key);
        await stopTrackingOnPermanentFailure(key, journeyId, appointmentId, e);
        return;
      }
      dlog('READY', `key:${key} /location 호출 실패 — 폴백. 에러:${String(e)}`);
      await sendDebugNotification('/location 호출 실패 → 폴백', `key:${key} 에러:${String(e)}`);
      await exitReadyGeofenceMode(key);
      await fallbackToPolling(journeyId, appointmentId, !e?.isGeofenceRegistrationError, isStale);
    } finally {
      await setInFlight(key, false);
    }
  });
});
