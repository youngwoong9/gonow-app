import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { SessionExpiredError } from '@/src/store/authStore';
import { cancelArrivalCheckAlarm, cancelOrphanArrivalCheckAlarms, sendArrivalCheckAlarm, sendDebugNotification } from '@/src/utils/notifications';
import { dlog } from '@/src/utils/deviceLogger';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import {
  SESSION_READY_KEY,
  patchLocation,
  resumeKeyPolling,
  waitAndBeginLocationCall,
  reflectLocationResponse,
  setInFlight,
  markAsGeofenceRegistrationError,
  formatGeofenceError,
  restoreForegroundServiceOnGeofenceWake,
  isPermanentLocationFailure,
  stopTrackingOnPermanentFailure,
  captureTrackingSession,
} from '@/src/tasks/backgroundLocationTask';

export const NEARDEST_GEOFENCE_TASK = 'NEARDEST-GEOFENCE-TASK';

// 현재 NEARDEST 지오펜스로 모니터링 중인 key(j_<journeyId> | a_<appointmentId>) → 목적지 좌표.
// startGeofencingAsync는 "새 배열로 전체 재등록"만 지원(add/remove API 없음)이라, 이 목록이
// 등록된 region의 단일 진실 공급원(source of truth) 역할을 한다.
const NEARDEST_GEOFENCE_REGIONS_KEY = 'gonow_neardest_geofence_regions'; // Record<key, {latitude, longitude}>

// 폴링(backgroundLocationTask.ts NEARDEST 최초 감지)과 이 파일의 EXIT 처리가
// 이 목록을 동시에 고칠 수 있어
// backgroundLocationTask.ts의 withNavInfoLock과 동일한 패턴으로 직렬화한다.
let regionLockQueue: Promise<void> = Promise.resolve();
function withRegionLock(fn: () => Promise<void>): Promise<void> {
  const run = regionLockQueue.then(fn, fn); // 이전 호출이 실패했어도 다음 호출은 정상 진행
  regionLockQueue = run.catch(() => {});
  return run;
}

// departingGeofenceTask.ts에서 실기기로 확인된 동시성 버그(OS가 같은 EXIT 이벤트를 중복 전달하면
// 각자 독립적으로 GPS+서버 호출) 방지 패턴을 여기도 적용(2026-08-17) — withRegionLock은
// AsyncStorage 쓰기만 직렬화할 뿐 GPS/서버 호출까지는 못 막으므로, key 단위로 별도 락을 둬서
// 같은 key의 두 번째 이후 호출은 GPS/서버 호출 자체를 아예 안 하게 막는다.
const keyLockQueues: Record<string, Promise<void>> = {};
function withKeyLock(key: string, fn: () => Promise<void>): Promise<void> {
  const prior = keyLockQueues[key] ?? Promise.resolve();
  const run = prior.then(fn, fn);
  const settled = run.catch(() => {});
  keyLockQueues[key] = settled;
  settled.then(() => {
    if (keyLockQueues[key] === settled) delete keyLockQueues[key];
  });
  return run;
}

async function loadRegions(): Promise<Record<string, { latitude: number; longitude: number }>> {
  try {
    const raw = await AsyncStorage.getItem(NEARDEST_GEOFENCE_REGIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function saveRegionsAndSync(regions: Record<string, { latitude: number; longitude: number }>): Promise<void> {
  await AsyncStorage.setItem(NEARDEST_GEOFENCE_REGIONS_KEY, JSON.stringify(regions));
  const entries = Object.entries(regions);
  if (entries.length === 0) {
    const isRunning = await Location.hasStartedGeofencingAsync(NEARDEST_GEOFENCE_TASK).catch(() => false);
    if (isRunning) await Location.stopGeofencingAsync(NEARDEST_GEOFENCE_TASK).catch(() => {});
    return;
  }
  const geofenceRegions: Location.LocationRegion[] = entries.map(([key, coords]) => ({
    identifier: key,
    latitude: coords.latitude,
    longitude: coords.longitude,
    radius: 100,
    notifyOnEnter: false, // ENTER는 READY 폴링이 이미 감지해서 진입시키므로 여기선 EXIT만
    notifyOnExit: true,
  }));
  try {
    await Location.startGeofencingAsync(NEARDEST_GEOFENCE_TASK, geofenceRegions);
  } catch (e) {
    dlog('NEARDEST', `지오펜스 네이티브 등록 실패 — ${formatGeofenceError(e)}`);
    throw markAsGeofenceRegistrationError(e);
  }
}

function parseKey(key: string): { journeyId?: number; appointmentId?: number } {
  if (key.startsWith('j_')) return { journeyId: Number(key.slice(2)) };
  if (key.startsWith('a_')) return { appointmentId: Number(key.slice(2)) };
  return {};
}

// NEARDEST 최초 진입 시 폴링(backgroundLocationTask.ts)이 호출 — 지오펜스 등록과 도착 확인 알림 발송을 여기 한 곳에서 한다.
export function enterNearDestGeofenceMode(
  key: string,
  destLat: number | undefined,
  destLng: number | undefined,
  destination: string | undefined,
  isStale: () => boolean,
): Promise<void> {
  return withRegionLock(async () => {
    if (isStale()) {
      dlog('NEARDEST', `[NEARDEST 지오펜스] key:${key} 그 사이 알람 중지/재시작 — 등록 안 함`);
      return;
    }
    if (destLat == null || destLng == null) {
      dlog('NEARDEST', `[NEARDEST 지오펜스] key:${key} 목적지 좌표 없음 — 등록 스킵`);
      return;
    }
    const regions = await loadRegions();
    if (regions[key]) {
      dlog('NEARDEST', `[NEARDEST 지오펜스] key:${key} 이미 등록됨 — skip`);
      return;
    }
    regions[key] = { latitude: destLat, longitude: destLng };
    try {
      await saveRegionsAndSync(regions);
    } catch (e) {
      // saveRegionsAndSync()는 네이티브 등록 성공 여부와 무관하게 AsyncStorage부터 먼저 쓴다 —
      // 실패했는데 그대로 두면 위 "이미 등록됨 — skip" 체크가 다음 시도부터 영원히 막아버린다
      // (실제로는 등록된 적이 없는데도). 실패 시 방금 추가한 key를 롤백해서 다음 시도가 다시
      // 정상적으로 시도되게 한다.
      delete regions[key];
      await AsyncStorage.setItem(NEARDEST_GEOFENCE_REGIONS_KEY, JSON.stringify(regions)).catch(() => {});
      throw e;
    }
    dlog('NEARDEST', `key:${key} 등록 완료 (${destLat.toFixed(6)}, ${destLng.toFixed(6)})`);

    if (isStale()) return;
    const { journeyId, appointmentId } = parseKey(key);
    // 해제의 알림 취소가 발송보다 먼저 끝나지 않도록 잠금 안에서 기다린다
    await sendArrivalCheckAlarm(destination ?? '목적지', journeyId, appointmentId)
      .catch((e) => dlog('NEARDEST', `[도착여부확인] 알림 발송 실패 — key:${key} ${e}`));
  });
}

async function removeRegion(key: string): Promise<void> {
  const regions = await loadRegions();
  if (!(key in regions)) return;
  delete regions[key];
  await saveRegionsAndSync(regions);
  dlog('NEARDEST', `[NEARDEST 지오펜스] key:${key} 해제 완료`);
}

// 서버 상태가 아직 NEARDEST이거나 확인하지 못한 경우 — 도착 확인 알림은 답할 수 있게 남긴다.
function stopNearDestMonitoring(key: string): Promise<void> {
  return withRegionLock(() => removeRegion(key));
}

// 이 알람의 NEARDEST가 끝난 경우(도착·READY 복귀·중지·재시작) — 도착 확인 알림도 함께 지운다.
export function exitNearDestGeofenceMode(key: string): Promise<void> {
  return withRegionLock(async () => {
    await cancelArrivalCheckAlarm(key);
    await removeRegion(key);
  });
}

// 재부팅 복구(bootRecoveryTask.ts) 전용 — readyGeofenceTask.ts의 reregisterReadyGeofences()와
// 동일한 이유/패턴.
export async function reregisterNearDestGeofences(): Promise<void> {
  const regions = await loadRegions();
  await saveRegionsAndSync(regions);
}

// 앱 부팅/로그인 시점, 서버에서 새로 받아온 활성 알람 key 목록과 등록된 지오펜스 region을
// 대조해 orphan(더 이상 활성이 아닌데 지오펜스만 남은 key)을 정리하는 저비용 안전망.
// 정상 플로우(도착확인 버튼, EXIT 처리)에서 이미 정리되지만, 네트워크 실패 등 예상 못한
// 경로로 정리가 누락된 경우를 대비 — 안드로이드 지오펜스 개수 상한(100개)과 직결됨.
export async function reconcileNearDestGeofences(activeKeys: string[]): Promise<void> {
  await cancelOrphanArrivalCheckAlarms(activeKeys);
  const regions = await loadRegions();
  const activeSet = new Set(activeKeys);
  const orphanKeys = Object.keys(regions).filter((k) => !activeSet.has(k));
  if (orphanKeys.length === 0) return;
  dlog('NEARDEST', `[NEARDEST 지오펜스] 정합화 — orphan 제거: ${orphanKeys}`);
  await withRegionLock(async () => {
    const current = await loadRegions();
    for (const k of orphanKeys) delete current[k];
    await saveRegionsAndSync(current);
  });
}

// EXIT 이후(READY 복귀) 또는 /location 호출 자체가 실패했을 때, 이 key를 일반 폴링 경로로
// 되돌린다 — 지오펜스 EXIT는 폴링과 달리 재시도가 없는 단발 이벤트라, 실패를 그냥 버리지
// 않고 알려진 안정적 경로(기존 폴링)로 폴백시키는 게 안전하다.
async function fallbackToPolling(journeyId: number | undefined, appointmentId: number | undefined, isStale: () => boolean): Promise<void> {
  dlog('NEARDEST', `[NEARDEST 지오펜스] fallbackToPolling — j:${journeyId ?? '-'} a:${appointmentId ?? '-'}`);
  await resumeKeyPolling(journeyId, appointmentId, true, isStale);
}

TaskManager.defineTask(NEARDEST_GEOFENCE_TASK, async ({ data, error }) => {
  // eventType 로그 이후 다음 로그까지 25초 이상 비는 지연이 관측된 적 있었다 — 원인은
  // patchLocation()의 fetch()+AbortController 타임아웃이 JS setTimeout 기반이라 백그라운드에서
  // 제때 발동하지 않았던 것(XMLHttpRequest.timeout 네이티브 타임아웃으로 전환해 해결, 아래
  // patchLocation() 참고). t0 기준 단계별 경과 시간 로그는 앞으로도 지오펜스 관련 지연을
  // 진단할 때 계속 유용하므로 유지한다.
  const t0 = Date.now();
  if (error) {
    dlog('NEARDEST', `태스크 에러: ${JSON.stringify(error)}`);
    return;
  }

  const sessionReady = await AsyncStorage.getItem(SESSION_READY_KEY);
  if (sessionReady !== '1') {
    dlog('NEARDEST', '세션 미준비 — init() 완료 전 skip');
    return;
  }

  const { eventType, region } = (data as { eventType?: number; region?: Location.LocationRegion & { error?: string } }) ?? {};
  dlog('NEARDEST', `발화 — eventType:${eventType} identifier:${region?.identifier ?? '-'}`);
  await restoreForegroundServiceOnGeofenceWake();

  // GONOW_PATCH(2026-08-13): expo-location 네이티브 패치(GeofencingTaskConsumer.kt)가
  // addGeofences() 등록 실패를 이 eventType(-1)으로 알려준다 — 원래는 실패해도 조용히
  // "성공"으로 믿었던 부분. 어느 key가 실패했는지는 특정 못 하므로(등록은 항상 전체
  // region 목록을 한 번에 보내는 방식), 현재 등록돼 있다고 믿는 모든 key를 안전하게
  // 폴링으로 되돌린다.
  if (eventType === -1) {
    const errorMsg = region?.error ?? 'unknown';
    dlog('NEARDEST', `지오펜스 등록 실패 감지 — ${errorMsg}`);
    await sendDebugNotification('지오펜스 등록 실패 감지', String(errorMsg));
    const affected = Object.keys(await loadRegions()).map((k) => ({ key: k, isStale: captureTrackingSession(k) }));
    // key마다 exitNearDestGeofenceMode()를 반복 호출하면 그때마다 saveRegionsAndSync()가
    // "남은 목록으로" startGeofencingAsync를 다시 불러서, 지금 피하려는 "짧은 시간 재등록
    // 경쟁"(stop→start race)을 이 복구 코드 스스로 다시 만들게 된다 — 한 번에 통째로 비운다.
    await withRegionLock(async () => {
      await saveRegionsAndSync({});
      dlog('NEARDEST', `[NEARDEST 지오펜스] 등록 실패로 전체 해제 완료 — 대상:${affected.map((a) => a.key)}`);
    });
    for (const { key, isStale } of affected) {
      const parsed = parseKey(key);
      await fallbackToPolling(parsed.journeyId, parsed.appointmentId, isStale);
    }
    return;
  }

  if (eventType !== Location.LocationGeofencingEventType.Exit || !region?.identifier) {
    dlog('NEARDEST', 'EXIT 아니거나 identifier 없음 — skip');
    return;
  }

  const key = region.identifier;
  const { journeyId, appointmentId } = parseKey(key);
  if (journeyId == null && appointmentId == null) {
    dlog('NEARDEST', `key 파싱 실패 — key:${key}`);
    return;
  }

  await withKeyLock(key, async () => {
    const isStale = captureTrackingSession(key);
    // OS가 같은 EXIT 이벤트를 중복 전달했다면, 먼저 처리된 호출이 이미 지오펜스를 해제했을 수
    // 있다 — 그러면 이 호출은 더 할 일이 없으므로 GPS/서버 호출 없이 조용히 스킵한다.
    const stillRegistered = key in (await loadRegions());
    if (!stillRegistered) {
      dlog('NEARDEST', `key:${key} 이미 처리됨(중복 발화) — skip`);
      return;
    }

    // 신규 GPS만 쓴다 — 마지막 위치(최대 1분 전)는 이벤트 직전 원 안쪽 좌표일 수 있어, 실패하면
    // 틀린 좌표로 계산하는 대신 폴링이 새 GPS로 이어받게 한다.
    let coords: { latitude: number; longitude: number } | null = null;
    try {
      coords = await getAccurateCurrentPosition('NEARDEST 지오펜스');
    } catch {}
    if (!coords) {
      if (isStale()) return;
      dlog('NEARDEST', `key:${key} +${Date.now() - t0}ms 신규 GPS 획득 실패 — 폴백`);
      await sendDebugNotification('신규 GPS 획득 실패 → 폴백', `key:${key}`);
      await stopNearDestMonitoring(key);
      await fallbackToPolling(journeyId, appointmentId, isStale);
      return;
    }

    // readyGeofenceTask.ts와 동일 — 진행 중인 호출이 끝나길 기다렸다 이 이벤트의 새 위치로 보낸다.
    const { began, waitedMs } = await waitAndBeginLocationCall(key);
    if (!began) {
      dlog('NEARDEST', `key:${key} 진행 중인 호출이 ${waitedMs}ms 안에 안 끝남 — 스킵`);
      return;
    }
    if (waitedMs > 0) {
      if (!(key in (await loadRegions()))) {
        await setInFlight(key, false);
        dlog('NEARDEST', `key:${key} ${waitedMs}ms 대기 중 폴링이 먼저 처리 — 스킵`);
        return;
      }
      dlog('NEARDEST', `key:${key} 진행 중인 호출 ${waitedMs}ms 대기 후 이어서 처리`);
    }
    if (isStale()) {
      await setInFlight(key, false);
      dlog('NEARDEST', `key:${key} 위치 측정 중 알람 중지/재시작 — 호출하지 않음`);
      return;
    }
    try {
      const response = journeyId != null
        ? await patchLocation(`/api/journeys/${journeyId}/location`, coords.latitude, coords.longitude)
        : await patchLocation(`/api/appointments/${appointmentId}/participants/location`, coords.latitude, coords.longitude);
      if (isStale()) {
        dlog('NEARDEST', `key:${key} 호출 중 알람 중지/재시작 — 응답 버림`);
        return;
      }

      reflectLocationResponse(key, journeyId, appointmentId, response?.data);
      const status = journeyId != null ? response?.data?.journey_status : response?.data?.participant_status;
      const elapsed = Date.now() - t0;
      // 2026-08-14(사용자 요청): 알림에서 "AppState:background" 같은 raw 값 대신, 화면에서 바로
      // 읽히는 "(포그라운드)"/"(백그라운드)" 표기로 제목 옆에 붙인다.
      const appStateLabel = AppState.currentState === 'active' ? '포그라운드' : '백그라운드';
      dlog('NEARDEST', `key:${key} +${elapsed}ms /location 응답 status:${status} (${appStateLabel})`);
      await sendDebugNotification(`목적지 EXIT[->READY] (${appStateLabel})`, `+${elapsed}ms key:${key} status:${status}`);

      await (status === 'NEARDEST' ? stopNearDestMonitoring(key) : exitNearDestGeofenceMode(key));

      if (status === 'READY') {
        dlog('NEARDEST', `key:${key} → READY 복귀, 폴링 재개`);
        await fallbackToPolling(journeyId, appointmentId, isStale);
      }
      // NEARDEST(고정, P>=Q)면 아무것도 안 함 — 더 이상 위치로 할 수 있는 일이 없음
      // (/arrive 수동 확인이나 서버 스케줄러의 자동 ARRIVED만 남음)
    } catch (e) {
      if (isStale()) return;
      if (e instanceof SessionExpiredError) {
        dlog('NEARDEST', `key:${key} 세션 만료 — 폴백 없이 지오펜스만 해제`);
        await exitNearDestGeofenceMode(key);
        return;
      }
      if (isPermanentLocationFailure(e)) {
        await exitNearDestGeofenceMode(key);
        await stopTrackingOnPermanentFailure(key, journeyId, appointmentId, e);
        return;
      }
      dlog('NEARDEST', `key:${key} /location 호출 실패 — 폴백. 에러:${String(e)}`);
      await sendDebugNotification('/location 호출 실패 → 폴백', `key:${key} 에러:${String(e)}`);
      await stopNearDestMonitoring(key);
      await fallbackToPolling(journeyId, appointmentId, isStale);
    } finally {
      await setInFlight(key, false);
    }
  });
});
