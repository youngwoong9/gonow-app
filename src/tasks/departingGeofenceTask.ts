import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { SessionExpiredError } from '@/src/store/authStore';
import { sendDebugNotification, syncStagedAlarms, AlarmType } from '@/src/utils/notifications';
import { dlog } from '@/src/utils/deviceLogger';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import { canRearmDestGeofence } from '@/src/utils/geoDistance';
import {
  registerGeofenceModes,
  SESSION_READY_KEY,
  ALARM_NAV_INFO_KEY,
  patchLocation,
  waitAndBeginLocationCall,
  reflectLocationResponse,
  completeArrival,
  setInFlight,
  resumeKeyPolling,
  markAsGeofenceRegistrationError,
  formatGeofenceError,
  restoreForegroundServiceOnGeofenceWake,
  isPermanentLocationFailure,
  stopTrackingOnPermanentFailure,
  captureTrackingSession,
} from '@/src/tasks/backgroundLocationTask';

export const DEPARTING_GEOFENCE_TASK = 'DEPARTING-GEOFENCE-TASK';

// key(j_<journeyId> | a_<appointmentId>) → 앵커(300m EXIT) + 목적지(100m ENTER) 좌표.
// startGeofencingAsync는 "전체 재등록"만 지원(add/remove API 없음)이라 이 목록이 단일 진실 공급원.
const DEPARTING_GEOFENCE_REGIONS_KEY = 'gonow_departing_geofence_regions';

type DepartingRegions = Record<string, {
  anchor: { latitude: number; longitude: number };
  dest: { latitude: number; longitude: number };
  registeredAt: number;
}>;

// 포그라운드/백그라운드가 이 목록을 동시에 고칠 수 있어 직렬화.
let regionLockQueue: Promise<void> = Promise.resolve();
function withRegionLock(fn: () => Promise<void>): Promise<void> {
  const run = regionLockQueue.then(fn, fn);
  regionLockQueue = run.catch(() => {});
  return run;
}

// key(j_<id>|a_<id>)별 처리 직렬화 — 앵커(300m EXIT)와 목적지(100m ENTER) 두 지오펜스가 반경이
// 겹칠 만큼 가깝게 배치되면(예: 앵커-목적지 거리가 두 반경 합에 근접) 둘이 거의 동시에 발화하거나
// OS가 같은 이벤트를 중복 전달할 수 있다(2026-08-16 실기기 실측 — 35ms 안에 EXIT 2회+ENTER 1회
// 동시 발화, 각자 독립적으로 GPS 재확보+/location 호출까지 진행해 서버 호출이 3배로 나감 + 디버그
// 알림도 3개 뜸). withRegionLock은 AsyncStorage 쓰기 자체만 직렬화할 뿐 GPS/서버 호출까지는
// 못 막으므로, key 단위로 별도 락을 둬서 같은 key의 두 번째 이후 호출은 GPS/서버 호출 자체를
// 아예 안 하게 막는다.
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

async function loadRegions(): Promise<DepartingRegions> {
  try {
    const raw = await AsyncStorage.getItem(DEPARTING_GEOFENCE_REGIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function saveRegionsAndSync(regions: DepartingRegions): Promise<void> {
  await AsyncStorage.setItem(DEPARTING_GEOFENCE_REGIONS_KEY, JSON.stringify(regions));
  const entries = Object.entries(regions);
  if (entries.length === 0) {
    const isRunning = await Location.hasStartedGeofencingAsync(DEPARTING_GEOFENCE_TASK).catch(() => false);
    if (isRunning) await Location.stopGeofencingAsync(DEPARTING_GEOFENCE_TASK).catch(() => {});
    return;
  }
  // key 하나당 region 2개(앵커 EXIT + 목적지 ENTER) — identifier에 종류를 붙여 콜백에서 구분.
  const geofenceRegions: Location.LocationRegion[] = entries.flatMap(([key, r]) => [
    {
      identifier: `${key}_anchor`,
      latitude: r.anchor.latitude,
      longitude: r.anchor.longitude,
      radius: 300,
      notifyOnEnter: false,
      notifyOnExit: true, // 앵커 300m 이탈 → MOVING
    },
    {
      identifier: `${key}_dest`,
      latitude: r.dest.latitude,
      longitude: r.dest.longitude,
      radius: 100,
      notifyOnEnter: true, // 목적지 100m 진입 → ARRIVED
      notifyOnExit: false,
    },
  ]);
  try {
    await Location.startGeofencingAsync(DEPARTING_GEOFENCE_TASK, geofenceRegions);
  } catch (e) {
    dlog('DEPARTING', `지오펜스 네이티브 등록 실패 — ${formatGeofenceError(e)}`);
    throw markAsGeofenceRegistrationError(e);
  }
}

function parseIdentifier(identifier: string): { key: string; kind: 'anchor' | 'dest' } | null {
  if (identifier.endsWith('_anchor')) return { key: identifier.slice(0, -'_anchor'.length), kind: 'anchor' };
  if (identifier.endsWith('_dest')) return { key: identifier.slice(0, -'_dest'.length), kind: 'dest' };
  return null;
}

function parseKey(key: string): { journeyId?: number; appointmentId?: number } {
  if (key.startsWith('j_')) return { journeyId: Number(key.slice(2)) };
  if (key.startsWith('a_')) return { appointmentId: Number(key.slice(2)) };
  return {};
}

// DEPARTING 진입 시 폴링(backgroundLocationTask.ts)과 지오펜스 태스크 공통 호출.
// 앵커는 방금 /location에 보낸 좌표다 — 서버가 이 호출에서 출발지(origin)를 정하면 300m 판정 기준이 같아진다.
export function enterDepartingGeofenceMode(
  key: string,
  anchorLat: number,
  anchorLng: number,
  destLat: number | undefined,
  destLng: number | undefined,
  isStale: () => boolean,
): Promise<void> {
  // 목적지를 모르면 지오펜스를 걸 수 없다. READY 지오펜스를 이미 내린 호출부가 있어, 폴링이 이어받지 않으면 추적이 끊긴다.
  if (destLat == null || destLng == null) {
    dlog('DEPARTING', `[DEPARTING 지오펜스] key:${key} 목적지 좌표 없음 — 폴링으로 전환`);
    const { journeyId, appointmentId } = parseKey(key);
    return resumeKeyPolling(journeyId, appointmentId, false, isStale);
  }
  return withRegionLock(async () => {
    if (isStale()) {
      dlog('DEPARTING', `[DEPARTING 지오펜스] key:${key} 그 사이 알람 중지/재시작 — 등록 안 함`);
      return;
    }
    const regions = await loadRegions();
    if (regions[key]) {
      dlog('DEPARTING', `[DEPARTING 지오펜스] key:${key} 이미 등록됨 — skip`);
      return;
    }
    regions[key] = {
      anchor: { latitude: anchorLat, longitude: anchorLng },
      dest: { latitude: destLat, longitude: destLng },
      registeredAt: Date.now(),
    };
    try {
      await saveRegionsAndSync(regions);
    } catch (e) {
      // saveRegionsAndSync()는 네이티브 등록 성공 여부와 무관하게 AsyncStorage부터 먼저 쓴다 —
      // 실패했는데 그대로 두면 위 "이미 등록됨 — skip" 체크가 다음 시도부터 영원히 막아버린다
      // (실제로는 등록된 적이 없는데도). 실패 시 방금 추가한 key를 롤백해서 다음 시도가 다시
      // 정상적으로 시도되게 한다.
      delete regions[key];
      await AsyncStorage.setItem(DEPARTING_GEOFENCE_REGIONS_KEY, JSON.stringify(regions)).catch(() => {});
      throw e;
    }
    dlog('DEPARTING', `key:${key} 등록 완료 — 앵커(${anchorLat.toFixed(6)}, ${anchorLng.toFixed(6)}) 목적지(${destLat.toFixed(6)}, ${destLng.toFixed(6)})`);
  });
}

// key의 DEPARTING 지오펜스 모니터링 종료 — EXIT/ENTER 처리 후(결과 무관), 여정 재시작 시 각각 호출.
// 해제해도 남은 key는 다시 등록해야 한다. 그 등록이 실패해도 호출부의 후속 처리는 끊기지 않게 예외를 삼킨다.
export async function exitDepartingGeofenceMode(key: string): Promise<void> {
  try {
    await withRegionLock(async () => {
      const regions = await loadRegions();
      if (!(key in regions)) return;
      delete regions[key];
      await saveRegionsAndSync(regions);
      dlog('DEPARTING', `[DEPARTING 지오펜스] key:${key} 해제 완료`);
    });
  } catch (e) {
    dlog('DEPARTING', `key:${key} 해제 중 남은 지오펜스 재등록 실패 — 폴링으로 전환: ${String(e)}`);
    await fallbackAllToPolling();
  }
}

// 재부팅 복구(bootRecoveryTask.ts) 전용 — readyGeofenceTask.ts의 reregisterReadyGeofences()와
// 동일한 이유/패턴.
export async function reregisterDepartingGeofences(): Promise<void> {
  try {
    await withRegionLock(async () => saveRegionsAndSync(await loadRegions()));
  } catch (e) {
    dlog('DEPARTING', `재등록 실패 — 폴링으로 전환: ${String(e)}`);
    await fallbackAllToPolling();
  }
}

// OS 등록에 실패하면 저장 기록을 비우고 전부 폴링으로 넘긴다 — 기록이 남으면 "이미 등록됨"으로 건너뛴다.
async function fallbackAllToPolling(): Promise<void> {
  const captured = new Map(Object.keys(await loadRegions()).map((k) => [k, captureTrackingSession(k)]));
  let affected: { key: string; isStale: () => boolean }[] = [];
  await withRegionLock(async () => {
    // 앞서 줄 선 해제가 지운 key는 되살리지 않고, 대기하는 사이 등록된 key는 함께 넘긴다.
    affected = Object.keys(await loadRegions()).map((key) => ({ key, isStale: captured.get(key) ?? captureTrackingSession(key) }));
    await saveRegionsAndSync({});
    dlog('DEPARTING', `[DEPARTING 지오펜스] 등록 실패로 전체 해제 완료 — 대상:${affected.map((a) => a.key)}`);
  });
  for (const { key, isStale } of affected) {
    const { journeyId, appointmentId } = parseKey(key);
    await resumeKeyPolling(journeyId, appointmentId, false, isStale);
  }
}

// 앱 부팅/로그인 시점 orphan 정리.
export async function reconcileDepartingGeofences(activeKeys: string[]): Promise<void> {
  const regions = await loadRegions();
  const activeSet = new Set(activeKeys);
  const orphanKeys = Object.keys(regions).filter((k) => !activeSet.has(k));
  if (orphanKeys.length === 0) return;
  dlog('DEPARTING', `[DEPARTING 지오펜스] 정합화 — orphan 제거: ${orphanKeys}`);
  await withRegionLock(async () => {
    const current = await loadRegions();
    for (const k of orphanKeys) delete current[k];
    await saveRegionsAndSync(current);
  });
}

registerGeofenceModes({ enterDepartingGeofenceMode, exitDepartingGeofenceMode });

TaskManager.defineTask(DEPARTING_GEOFENCE_TASK, async ({ data, error }) => {
  const t0 = Date.now();
  if (error) {
    dlog('DEPARTING', `태스크 에러: ${JSON.stringify(error)}`);
    return;
  }

  const sessionReady = await AsyncStorage.getItem(SESSION_READY_KEY);
  if (sessionReady !== '1') {
    dlog('DEPARTING', '세션 미준비 — init() 완료 전 skip');
    return;
  }

  const { eventType, region } = (data as { eventType?: number; region?: Location.LocationRegion & { error?: string } }) ?? {};
  dlog('DEPARTING', `발화 — eventType:${eventType} identifier:${region?.identifier ?? '-'}`);
  await restoreForegroundServiceOnGeofenceWake();

  // expo-location 네이티브 패치가 등록 실패와 감시 중단을 이 eventType(-1)으로 알려준다.
  // 등록 실패한 key를 특정 못 하므로(항상 전체 재등록) 전부 폴백.
  if (eventType === -1) {
    const errorMsg = region?.error ?? 'unknown';
    dlog('DEPARTING', `지오펜스 등록 실패 감지 — ${errorMsg}`);
    await sendDebugNotification('DEPARTING 지오펜스 등록 실패 감지', String(errorMsg));
    await fallbackAllToPolling();
    return;
  }

  if (!region?.identifier) {
    dlog('DEPARTING', 'identifier 없음 — skip');
    return;
  }
  const parsedId = parseIdentifier(region.identifier);
  if (!parsedId) {
    dlog('DEPARTING', `identifier 파싱 실패 — ${region.identifier}`);
    return;
  }
  const { key, kind } = parsedId;
  const isAnchorExit = kind === 'anchor' && eventType === Location.LocationGeofencingEventType.Exit;
  const isDestEnter = kind === 'dest' && eventType === Location.LocationGeofencingEventType.Enter;
  if (!isAnchorExit && !isDestEnter) {
    dlog('DEPARTING', `무시 대상 이벤트 — kind:${kind} eventType:${eventType}`);
    return;
  }

  const { journeyId, appointmentId } = parseKey(key);
  if (journeyId == null && appointmentId == null) {
    dlog('DEPARTING', `key 파싱 실패 — key:${key}`);
    return;
  }

  await withKeyLock(key, async () => {
    const isStale = captureTrackingSession(key);
    // 같은 key의 다른 지오펜스(앵커/목적지)가 거의 동시에 발화했거나 OS가 이벤트를 중복
    // 전달한 경우, 먼저 처리된 호출이 이미 지오펜스를 해제했을 수 있다 — 그러면 이 호출은
    // 더 할 일이 없으므로 GPS/서버 호출 없이 조용히 스킵한다(2026-08-16 실기기 동시성 버그 수정).
    const registered = (await loadRegions())[key];
    if (!registered) {
      dlog('DEPARTING', `key:${key} kind:${kind} 이미 처리됨(동시 발화) — skip`);
      return;
    }

    // 좌표 확보 — 신규 GPS만 쓰고, 실패하면 폴링으로 넘긴다.
    let coords: { latitude: number; longitude: number } | null = null;
    try {
      coords = await getAccurateCurrentPosition('DEPARTING 지오펜스');
    } catch {}
    if (!coords) {
      if (isStale()) return;
      dlog('DEPARTING', `key:${key} +${Date.now() - t0}ms 신규 GPS 획득 실패 — 폴백`);
      await sendDebugNotification('신규 GPS 획득 실패 → 폴백', `key:${key}`);
      await exitDepartingGeofenceMode(key);
      await resumeKeyPolling(journeyId, appointmentId, true, isStale);
      return;
    }

    // readyGeofenceTask.ts와 동일 — 진행 중인 호출이 끝나길 기다렸다 이 이벤트의 새 위치로 보낸다.
    const { began, waitedMs } = await waitAndBeginLocationCall(key);
    if (!began) {
      dlog('DEPARTING', `key:${key} 진행 중인 호출이 ${waitedMs}ms 안에 안 끝남 — 스킵`);
      return;
    }
    if (waitedMs > 0) {
      if (!(key in (await loadRegions()))) {
        await setInFlight(key, false);
        dlog('DEPARTING', `key:${key} ${waitedMs}ms 대기 중 폴링이 먼저 처리 — 스킵`);
        return;
      }
      dlog('DEPARTING', `key:${key} 진행 중인 호출 ${waitedMs}ms 대기 후 이어서 처리`);
    }
    if (isStale()) {
      await setInFlight(key, false);
      dlog('DEPARTING', `key:${key} 위치 측정 중 알람 중지/재시작 — 호출하지 않음`);
      return;
    }
    try {
      const response = journeyId != null
        ? await patchLocation(`/api/journeys/${journeyId}/location`, coords.latitude, coords.longitude)
        : await patchLocation(`/api/appointments/${appointmentId}/participants/location`, coords.latitude, coords.longitude);
      if (isStale()) {
        dlog('DEPARTING', `key:${key} 호출 중 알람 중지/재시작 — 응답 버림`);
        return;
      }

      reflectLocationResponse(key, journeyId, appointmentId, response?.data);
      const status = journeyId != null ? response?.data?.journey_status : response?.data?.participant_status;
      const departureAlarmTime = response?.data?.departure_alarm_time;
      const elapsed = Date.now() - t0;
      const appStateLabel = AppState.currentState === 'active' ? '포그라운드' : '백그라운드';
      dlog('DEPARTING', `key:${key} kind:${kind} +${elapsed}ms /location 응답 status:${status} (${appStateLabel})`);
      await sendDebugNotification(`${kind === 'anchor' ? '출발지 EXIT[->MOVING]' : '목적지 ENTER[->ARRIVED]'} (${appStateLabel})`, `+${elapsed}ms key:${key} status:${status}`);

      // readyGeofenceTask.ts와 동일한 이유로 누락돼 있던 동기화 — MOVING 진입 전까지는
      // departureAlarmTime이 계속 갱신될 수 있는데(CLAUDE.md "알람 수정 시 재계산 정책"
      // 참고), 아래 "여전히 DEPARTING" 분기에서 이 값이 바뀌어도 로컬 2차 알람이 갱신되지
      // 않고 있었다. departureAlarmTime이 null이어도(NO_ROUTE 확정) 호출해야 이전에 예약된
      // 로컬 알람이 취소된다(2026-09-22 발견 — readyGeofenceTask.ts와 동일한 죽은 코드 문제).
      if (status === 'DEPARTING') {
        const preparationTime = response?.data?.preparation_time;
        const destName = response?.data?.dest_name;
        const navRawForSync = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
        const navForSync = navRawForSync ? JSON.parse(navRawForSync)[key] : undefined;
        const alarmType: AlarmType = journeyId == null ? 'group' : navForSync?.isLastMode ? 'lastTransit' : 'personal';
        dlog('DEPARTING', `key:${key} 여전히 DEPARTING — 단계별 알람 동기화`);
        await syncStagedAlarms(
          key, alarmType, destName ?? navForSync?.destination,
          journeyId, appointmentId,
          preparationTime ?? 0, departureAlarmTime,
          navForSync?.destLat, navForSync?.destLng, navForSync?.transportMode, navForSync?.isLastMode, isStale,
        );
      }
      if (isStale()) return;

      await exitDepartingGeofenceMode(key);

      if (status === 'MOVING') {
        const navRaw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
        const nav = navRaw ? JSON.parse(navRaw)[key] : undefined;
        const hasDest = nav?.destLat != null && nav?.destLng != null;
        // 목적지 100m ENTER 지오펜스로 도착을 감지한다. 폴링은 그룹(대시보드 진행률)만 켜고,
        // 개인/막차는 이 지오펜스가 유일한 감지 수단이라 목적지 좌표가 없을 때만 폴링으로 대신한다.
        if (appointmentId != null || !hasDest) {
          dlog('DEPARTING', `key:${key} → MOVING 확정, 폴링 재개(${appointmentId != null ? '그룹 대시보드용' : '목적지 좌표 없음'})`);
          // 실패가 아닌 정상 전이라 빠른 재시도 없이 평소 간격으로 폴링한다.
          await resumeKeyPolling(journeyId, appointmentId, false, isStale);
        } else {
          dlog('DEPARTING', `key:${key} → MOVING 확정, 개인/막차 — 폴링 없이 목적지 지오펜스만 등록`);
        }
        const { enterMovingGeofenceMode } = await import('@/src/tasks/movingGeofenceTask');
        await enterMovingGeofenceMode(key, nav?.destLat, nav?.destLng, isStale);
      } else if (status === 'ARRIVED') {
        dlog('DEPARTING', `key:${key} → ARRIVED 확정, 정리`);
        await completeArrival(key);
      } else if (canRearmDestGeofence(coords, registered.dest, registered.registeredAt)) {
        // 여전히 DEPARTING(앵커 근사치 오차나 GPS 오차로 서버 판정이 클라이언트 예상과 다를 때
        // 발생 가능) — 방금 확보한 최신 좌표를 새 앵커 근사치로 삼아 지오펜스를 재등록해 계속 감시.
        dlog('DEPARTING', `key:${key} 여전히 DEPARTING — 새 앵커로 재등록`);
        await enterDepartingGeofenceMode(key, coords.latitude, coords.longitude, registered.dest.latitude, registered.dest.longitude, isStale);
      } else {
        // 목적지 경계 근처(또는 등록 직후 재발화)라 재등록하면 핑퐁 — 평소 간격 폴링으로 확인한다.
        dlog('DEPARTING', `key:${key} 여전히 DEPARTING, 목적지 경계 근처 또는 등록 직후 재발화 — 폴링으로 확인`);
        await resumeKeyPolling(journeyId, appointmentId, false, isStale);
      }
    } catch (e: any) {
      if (isStale()) return;
      if (e instanceof SessionExpiredError) {
        dlog('DEPARTING', `key:${key} 세션 만료 — 폴백 없이 지오펜스만 해제`);
        await exitDepartingGeofenceMode(key);
        return;
      }
      if (isPermanentLocationFailure(e)) {
        await exitDepartingGeofenceMode(key);
        await stopTrackingOnPermanentFailure(key, journeyId, appointmentId, e);
        return;
      }
      dlog('DEPARTING', `key:${key} /location 호출 실패 — 폴백. 에러:${String(e)}`);
      await sendDebugNotification('/location 호출 실패 → 폴백', `key:${key} 에러:${String(e)}`);
      await exitDepartingGeofenceMode(key);
      await resumeKeyPolling(journeyId, appointmentId, !e?.isGeofenceRegistrationError, isStale);
    } finally {
      await setInFlight(key, false);
    }
  });
});
