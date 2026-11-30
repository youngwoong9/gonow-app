import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { sendDebugNotification } from '@/src/utils/notifications';
import { dlog } from '@/src/utils/deviceLogger';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import { SESSION_READY_KEY, patchLocation, waitAndBeginLocationCall, reflectLocationResponse, completeArrival, setInFlight, restoreForegroundServiceOnGeofenceWake, isPermanentLocationFailure, stopTrackingOnPermanentFailure, resumeKeyPolling, markAsGeofenceRegistrationError, captureTrackingSession } from '@/src/tasks/backgroundLocationTask';
import { SessionExpiredError } from '@/src/store/authStore';

export const MOVING_GEOFENCE_TASK = 'MOVING-GEOFENCE-TASK';

// key(j_<id>|a_<id>) → 목적지 좌표. 목적지 100m 진입(→ARRIVED) 감지용.
// 개인/막차: 이 지오펜스가 MOVING의 유일한 도착 감지 수단 — 실패하면 다른 지오펜스처럼 임시 폴링으로 넘긴다.
// 그룹: MOVING 내내 대시보드용 폴링이 돌고 있어, 도착을 폴링 주기보다 빨리 잡는 보조 트리거다.
// 재등록 규칙(목적지 150m 밖 + 등록 1분 경과)은 둘 다 같다 — 그룹도 경계 밖에선 빠른 도착 감지를 유지한다.
const MOVING_GEOFENCE_REGIONS_KEY = 'gonow_moving_geofence_regions';

type MovingRegion = { latitude: number; longitude: number; registeredAt?: number };

// 목적지 경계 근처에선 OS(대략 위치)는 "안", 새 GPS는 "밖"으로 갈려, 재등록 즉시 ENTER가 다시
// 오는(INITIAL_TRIGGER_ENTER) 핑퐁이 생긴다. 그래서 목적지 HANDOFF_MIN_DISTANCE_M 안에서는 지오펜스를
// 다시 걸지 않고 폴링으로 확인한다. RAPID_REFIRE_WINDOW_MS는 OS 오차가 그보다 커서 등록 직후 또
// 울리는 드문 경우의 무한 반복 방지용.
const HANDOFF_MIN_DISTANCE_M = 150;
const RAPID_REFIRE_WINDOW_MS = 60 * 1000;

export function isFarEnoughForMovingGeofence(lat: number, lng: number, destLat: number, destLng: number): boolean {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(destLat - lat);
  const dLng = toRad(destLng - lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat)) * Math.cos(toRad(destLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) > HANDOFF_MIN_DISTANCE_M;
}

// nearDestGeofenceTask.ts/departingGeofenceTask.ts와 동일한 패턴 — 포그라운드/백그라운드가 이
// 목록을 동시에 고칠 수 있어 직렬화.
let regionLockQueue: Promise<void> = Promise.resolve();
function withRegionLock(fn: () => Promise<void>): Promise<void> {
  const run = regionLockQueue.then(fn, fn);
  regionLockQueue = run.catch(() => {});
  return run;
}

// departingGeofenceTask.ts에서 실기기로 확인된 동시성 버그(같은 콜백이 중복 전달되면 각자 독립적으로
// GPS+서버 호출) 방지 패턴을 처음부터 적용 — 배경은 그쪽 파일의 동일한 이름 함수 주석 참고.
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

async function loadRegions(): Promise<Record<string, MovingRegion>> {
  try {
    const raw = await AsyncStorage.getItem(MOVING_GEOFENCE_REGIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function saveRegionsAndSync(regions: Record<string, MovingRegion>): Promise<void> {
  await AsyncStorage.setItem(MOVING_GEOFENCE_REGIONS_KEY, JSON.stringify(regions));
  const entries = Object.entries(regions);
  if (entries.length === 0) {
    const isRunning = await Location.hasStartedGeofencingAsync(MOVING_GEOFENCE_TASK).catch(() => false);
    if (isRunning) await Location.stopGeofencingAsync(MOVING_GEOFENCE_TASK).catch(() => {});
    return;
  }
  const geofenceRegions: Location.LocationRegion[] = entries.map(([key, coords]) => ({
    identifier: key,
    latitude: coords.latitude,
    longitude: coords.longitude,
    radius: 100,
    notifyOnEnter: true, // 목적지 100m 진입 → ARRIVED
    notifyOnExit: false,
  }));
  try {
    await Location.startGeofencingAsync(MOVING_GEOFENCE_TASK, geofenceRegions);
  } catch (e) {
    throw markAsGeofenceRegistrationError(e);
  }
}

// 그룹은 폴링이 계속 감시 중이라 해제만으로 충분하고, 개인/막차만 폴링으로 넘긴다.
async function fallbackIfJourney(key: string, journeyId: number | undefined, markFailure: boolean, isStale: () => boolean): Promise<void> {
  if (journeyId == null) return;
  dlog('MOVING', `key:${key} 개인/막차 — 폴링으로 전환(${markFailure ? '실패 폴백' : '목적지 경계 대기'})`);
  await resumeKeyPolling(journeyId, undefined, markFailure, isStale);
}

function parseKey(key: string): { journeyId?: number; appointmentId?: number } {
  if (key.startsWith('j_')) return { journeyId: Number(key.slice(2)) };
  if (key.startsWith('a_')) return { appointmentId: Number(key.slice(2)) };
  return {};
}

// MOVING 진입 시 폴링(backgroundLocationTask.ts)/DEPARTING EXIT
// (departingGeofenceTask.ts) 공통 호출. 폴링 목록(ACTIVE_*_KEY)은 호출부가 관리한다. regions[key]
// 존재 여부로 이미 등록됐는지 확인하므로, 매 폴링 틱마다 반복 호출해도 안전(2번째부터는 조용히 skip).
export function enterMovingGeofenceMode(
  key: string,
  destLat: number | undefined,
  destLng: number | undefined,
  isStale: () => boolean,
): Promise<void> {
  return withRegionLock(async () => {
    if (isStale()) {
      dlog('MOVING', `key:${key} 그 사이 알람 중지/재시작 — 등록 안 함`);
      return;
    }
    if (destLat == null || destLng == null) {
      dlog('MOVING', `key:${key} 목적지 좌표 없음 — 등록 스킵`);
      return;
    }
    const regions = await loadRegions();
    if (regions[key]) return;
    regions[key] = { latitude: destLat, longitude: destLng, registeredAt: Date.now() };
    try {
      await saveRegionsAndSync(regions);
    } catch (e) {
      // 저장소부터 먼저 쓰므로 롤백하지 않으면 위 "이미 등록" 검사가 다음 시도를 영원히 막는다.
      delete regions[key];
      await AsyncStorage.setItem(MOVING_GEOFENCE_REGIONS_KEY, JSON.stringify(regions)).catch(() => {});
      throw e;
    }
    dlog('MOVING', `key:${key} 등록 완료 (${destLat.toFixed(6)}, ${destLng.toFixed(6)})`);
  });
}

// key의 MOVING 보조 지오펜스 해제 — ENTER 처리 후(결과 무관, 아래 참고) 또는 여정 종료 시 호출.
export function exitMovingGeofenceMode(key: string): Promise<void> {
  return withRegionLock(async () => {
    const regions = await loadRegions();
    if (!(key in regions)) return;
    delete regions[key];
    await saveRegionsAndSync(regions);
    dlog('MOVING', `key:${key} 해제 완료`);
  });
}

// 재부팅 복구(bootRecoveryTask.ts) 전용 — readyGeofenceTask.ts의 reregisterReadyGeofences()와
// 동일한 이유/패턴.
export async function reregisterMovingGeofences(): Promise<void> {
  const regions = await loadRegions();
  await saveRegionsAndSync(regions);
}

// 앱 부팅/로그인 시점 orphan 정리 — nearDestGeofenceTask.ts/departingGeofenceTask.ts의 동명 함수와 동일한 이유.
export async function reconcileMovingGeofences(activeKeys: string[]): Promise<void> {
  const regions = await loadRegions();
  const activeSet = new Set(activeKeys);
  const orphanKeys = Object.keys(regions).filter((k) => !activeSet.has(k));
  if (orphanKeys.length === 0) return;
  dlog('MOVING', `정합화 — orphan 제거: ${orphanKeys}`);
  await withRegionLock(async () => {
    const current = await loadRegions();
    for (const k of orphanKeys) delete current[k];
    await saveRegionsAndSync(current);
  });
}

TaskManager.defineTask(MOVING_GEOFENCE_TASK, async ({ data, error }) => {
  const t0 = Date.now();
  if (error) {
    dlog('MOVING', `태스크 에러: ${JSON.stringify(error)}`);
    return;
  }

  const sessionReady = await AsyncStorage.getItem(SESSION_READY_KEY);
  if (sessionReady !== '1') {
    dlog('MOVING', '세션 미준비 — init() 완료 전 skip');
    return;
  }

  const { eventType, region } = (data as { eventType?: number; region?: Location.LocationRegion & { error?: string } }) ?? {};
  dlog('MOVING', `발화 — eventType:${eventType} identifier:${region?.identifier ?? '-'}`);
  await restoreForegroundServiceOnGeofenceWake();

  if (eventType === -1) {
    const errorMsg = region?.error ?? 'unknown';
    dlog('MOVING', `지오펜스 등록 실패 감지 — ${errorMsg}`);
    await sendDebugNotification('MOVING 지오펜스 등록 실패 감지', String(errorMsg));
    const affected = Object.keys(await loadRegions()).map((k) => ({ key: k, isStale: captureTrackingSession(k) }));
    await withRegionLock(async () => {
      await saveRegionsAndSync({});
    });
    for (const { key, isStale } of affected) {
      await fallbackIfJourney(key, parseKey(key).journeyId, true, isStale);
    }
    return;
  }

  if (eventType !== Location.LocationGeofencingEventType.Enter || !region?.identifier) {
    dlog('MOVING', 'ENTER 아니거나 identifier 없음 — skip');
    return;
  }

  const key = region.identifier;
  const { journeyId, appointmentId } = parseKey(key);
  if (journeyId == null && appointmentId == null) {
    dlog('MOVING', `key 파싱 실패 — key:${key}`);
    return;
  }

  await withKeyLock(key, async () => {
    const isStale = captureTrackingSession(key);
    // departingGeofenceTask.ts와 동일한 순서 — "이미 처리됨" 여부부터 확인해서, 동시 발화로
    // 스킵될 이벤트가 불필요하게 GPS 조회 등 뒷단 작업을 먼저 하지 않게 한다.
    const registered = (await loadRegions())[key];
    if (!registered) {
      dlog('MOVING', `key:${key} 이미 처리됨(동시 발화) — skip`);
      return;
    }

    let coords: { latitude: number; longitude: number } | null = null;
    try {
      coords = await getAccurateCurrentPosition('MOVING 지오펜스');
    } catch {}
    if (!coords) {
      if (isStale()) return;
      dlog('MOVING', `key:${key} +${Date.now() - t0}ms 신규 GPS 획득 실패`);
      await exitMovingGeofenceMode(key);
      await fallbackIfJourney(key, journeyId, true, isStale);
      return;
    }

    // 그룹은 MOVING 내내 폴링이 돌아 겹치기 쉽다 — 폴링이 보낸 건 진입 전 위치라 기다렸다 새 위치로 다시 보낸다.
    const { began, waitedMs } = await waitAndBeginLocationCall(key);
    if (!began) {
      dlog('MOVING', `key:${key} 진행 중인 호출이 ${waitedMs}ms 안에 안 끝남 — 스킵`);
      return;
    }
    if (waitedMs > 0) {
      if (!(key in (await loadRegions()))) {
        await setInFlight(key, false);
        dlog('MOVING', `key:${key} ${waitedMs}ms 대기 중 폴링이 먼저 처리 — 스킵`);
        return;
      }
      dlog('MOVING', `key:${key} 진행 중인 호출 ${waitedMs}ms 대기 후 이어서 처리`);
    }
    if (isStale()) {
      await setInFlight(key, false);
      dlog('MOVING', `key:${key} 위치 측정 중 알람 중지/재시작 — 호출하지 않음`);
      return;
    }
    try {
      const response = journeyId != null
        ? await patchLocation(`/api/journeys/${journeyId}/location`, coords.latitude, coords.longitude)
        : await patchLocation(`/api/appointments/${appointmentId}/participants/location`, coords.latitude, coords.longitude);
      if (isStale()) {
        dlog('MOVING', `key:${key} 호출 중 알람 중지/재시작 — 응답 버림`);
        return;
      }

      reflectLocationResponse(key, journeyId, appointmentId, response?.data);
      const status = journeyId != null ? response?.data?.journey_status : response?.data?.participant_status;
      const elapsed = Date.now() - t0;
      const appStateLabel = AppState.currentState === 'active' ? '포그라운드' : '백그라운드';
      dlog('MOVING', `key:${key} +${elapsed}ms /location 응답 status:${status} (${appStateLabel})`);
      await sendDebugNotification(`목적지 ENTER[->ARRIVED] (${appStateLabel})`, `+${elapsed}ms key:${key} status:${status}`);

      await exitMovingGeofenceMode(key);

      if (status === 'ARRIVED') {
        dlog('MOVING', `key:${key} → ARRIVED 확정, 정리`);
        await completeArrival(key);
      } else if (isFarEnoughForMovingGeofence(coords.latitude, coords.longitude, registered.latitude, registered.longitude)
        && Date.now() - (registered.registeredAt ?? 0) >= RAPID_REFIRE_WINDOW_MS) {
        dlog('MOVING', `key:${key} 아직 MOVING, 목적지에서 ${HANDOFF_MIN_DISTANCE_M}m 밖 — 지오펜스 재등록`);
        await enterMovingGeofenceMode(key, registered.latitude, registered.longitude, isStale);
      } else {
        // 목적지 경계 근처(또는 등록 직후 재발화)라 재등록하면 핑퐁 — 평소 간격 폴링으로 확인하다가,
        // 폴링이 HANDOFF_MIN_DISTANCE_M 밖에서 MOVING을 받으면 지오펜스를 다시 건다(그룹은 폴링이 이미 돌고 있음).
        await fallbackIfJourney(key, journeyId, false, isStale);
      }
    } catch (e) {
      if (isStale()) return;
      dlog('MOVING', `key:${key} /location 호출 실패. 에러:${String(e)}`);
      await exitMovingGeofenceMode(key);
      if (e instanceof SessionExpiredError) return;
      if (isPermanentLocationFailure(e)) {
        await stopTrackingOnPermanentFailure(key, journeyId, appointmentId, e);
        return;
      }
      await fallbackIfJourney(key, journeyId, true, isStale);
    } finally {
      await setInFlight(key, false);
    }
  });
});
