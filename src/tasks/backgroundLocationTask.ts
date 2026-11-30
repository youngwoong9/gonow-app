import * as TaskManager from 'expo-task-manager';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { SessionExpiredError } from '@/src/store/authStore';
import { callWithAuth, xhrJson } from '@/src/api/client';
import { syncStagedAlarms, cancelStagedAlarms, AlarmType, sendDebugNotification, sendErrorAlarm } from '@/src/utils/notifications';
import { emitAlarmLocationUpdate, forgetAlarmState } from '@/src/services/alarmEvents';
import { parseIdList } from '@/src/utils/pushIds';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import type { KakaoMapTransportMode } from '@/src/utils/kakaoMapDeeplink';
import type { JourneyStatus } from '@/src/api/journeys';
import { enterNearDestGeofenceMode, exitNearDestGeofenceMode } from '@/src/tasks/nearDestGeofenceTask';
import { enterDepartingGeofenceMode, exitDepartingGeofenceMode } from '@/src/tasks/departingGeofenceTask';
import { enterMovingGeofenceMode, exitMovingGeofenceMode } from '@/src/tasks/movingGeofenceTask';
import { enterReadyGeofenceMode, exitReadyGeofenceMode } from '@/src/tasks/readyGeofenceTask';
import { dlog } from '@/src/utils/deviceLogger';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import { isFarEnoughForDestGeofence } from '@/src/utils/geoDistance';
import ForegroundService from '@/modules/foreground-service';
import { getLocationAlwaysStatus } from '@/src/utils/permissions';
import {
  isRepeatingJourney,
  parkDefinitionEntry,
  parkOrRemoveNavEntry,
  pruneOrphanDefinitionEntries,
  removeParkedDefinitionEntry,
  saveNavEntry,
} from '@/src/utils/navInfoParking';

export { isRepeatingJourney };

export const BACKGROUND_LOCATION_TASK = 'BACKGROUND-LOCATION-TASK';
export const ACTIVE_JOURNEYS_KEY = 'gonow_active_journeys';
export const ACTIVE_APPOINTMENTS_KEY = 'gonow_active_appointments';
export const DESIRED_INTERVALS_KEY = 'gonow_desired_intervals'; // Record<key, seconds>
export const SESSION_READY_KEY = 'gonow_session_ready';         // init() 완료 후 '1' 세팅
const LAST_CALL_TIMES_KEY = 'gonow_last_call_times';           // Record<key, ms timestamp>
const IN_FLIGHT_KEY = 'gonow_in_flight';                       // Record<key, true> — 진행 중인 key만 존재

// 서버가 interval을 아직 안 준 key의 기본 폴링 간격.
const DEFAULT_POLL_INTERVAL_SEC = 30;
// 안드로이드는 timeInterval보다 일찍 위치를 주기도 해서(실측 277s/300s), 주기 그대로 비교하면 한 주기를
// 통째로 건너뛴다. 일찍 보내는 손해(호출 1번)가 건너뛰는 손해(갱신 공백 2배)보다 훨씬 작아 여유를 둔다.
const INTERVAL_GATE_RATIO = 0.8;
// 네이티브 구독에 지금 등록된 timeInterval(ms) — Location API가 "등록된 값"을 조회하는
// 방법을 제공하지 않아서 직접 추적한다. startGpsPolling()이 이 값과 새로 계산한 값을
// 비교해서 다르면만 stop→restart한다.
const CURRENT_GPS_INTERVAL_KEY = 'gonow_current_gps_interval_ms';

// /location 응답 자체엔 목적지 좌표가 없어서(목적지는 안 바뀌는 값이라 매 폴링에 안 실어줌),
// 폴링·지오펜스 태스크가 목적지/딥링크 정보를 읽는 캐시. alarmService.ts의 AlarmRunner.start()/stop()이
// 기록/삭제한다 — 앱 화면이 없는 헤드리스 런타임에서도 같은 값을 쓰기 위함.
export const ALARM_NAV_INFO_KEY = 'gonow_alarm_nav_info'; // Record<key, AlarmNavInfo>

export type AlarmNavInfo = {
  destLat?: number;
  destLng?: number;
  destination?: string; // NEARDEST 지오펜스 진입 시 도착 확인 알림 문구용(nearDestGeofenceTask.ts)
  transportMode?: KakaoMapTransportMode;
  isLastMode?: boolean;
  // 개인/막차(Journey) 전용 — 반복 요일 비트마스크(0/undefined면 반복 없음). 그룹(Appointment)은
  // 항상 undefined. ARRIVED 도달 시 nav info를 "파킹"(다음 회차까지 유지)할지 판단하는 근거(버그45).
  repeatDays?: number;
  // 개인/막차 전용 — 규칙 ID. 반복 알람의 파킹 마커(d_<definitionId>)를 회차 ID와 무관하게 유지하는 키.
  definitionId?: number;
};

// 읽고→고치고→쓰는 구조라, alarmService.start()가 여러 개 동시에 불리면(예: 새벽 5시
// FCM으로 여러 여정이 한꺼번에 READY 전환될 때 Promise.all로 병렬 호출됨) 나중에 쓴 쪽이
// 먼저 쓴 쪽을 덮어써서 좌표가 사라질 수 있음 — 같은 프로세스 안에서는 순서대로만 처리되게
// 직렬화(notifications.ts의 withStagingLock과 동일한 패턴)
let navInfoQueue: Promise<void> = Promise.resolve();
// removeOrParkAlarmNavInfo()가 "파킹했는지" 결과값을 돌려줘야 해서 제네릭으로 뺐다(버그45) —
// 큐 자체(navInfoQueue)는 순서 보장 목적일 뿐이라 여전히 Promise<void>로 둔다.
function withNavInfoLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = navInfoQueue.then(fn, fn); // 이전 호출이 실패했어도 다음 호출은 정상 진행
  navInfoQueue = run.then(() => {}, () => {});
  return run;
}

export function saveAlarmNavInfo(key: string, info: AlarmNavInfo): Promise<void> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      const map: Record<string, AlarmNavInfo> = raw ? JSON.parse(raw) : {};
      await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(saveNavEntry(map, key, info)));
      if (info.definitionId != null) dlog('POLLING', `[saveAlarmNavInfo] key:${key} definitionId:${info.definitionId} — 같은 규칙의 파킹 마커 정리`);
    } catch {}
  });
}

// 다음 회차를 기다리는 반복 알람의 마커를 규칙 ID로 직접 기록 — 회차 엔트리 없이 FGS 유지 근거만 남긴다.
export function parkAlarmDefinition(definitionId: number, info: AlarmNavInfo): Promise<void> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      const map: Record<string, AlarmNavInfo> = raw ? JSON.parse(raw) : {};
      await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(parkDefinitionEntry(map, definitionId, { ...info, definitionId })));
      dlog('POLLING', `[parkAlarmDefinition] definitionId:${definitionId} 파킹 마커 기록`);
    } catch {}
  });
}

// 반복 알람이 삭제·OFF될 때 파킹 마커를 제거한다. 반환값: 실제로 지운 마커가 있었는지.
export function removeParkedDefinition(definitionId: number): Promise<boolean> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      if (!raw) return false;
      const map: Record<string, AlarmNavInfo> = JSON.parse(raw);
      const next = removeParkedDefinitionEntry(map, definitionId);
      if (Object.keys(next).length === Object.keys(map).length) return false;
      await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(next));
      dlog('POLLING', `[removeParkedDefinition] definitionId:${definitionId} 파킹 마커 제거`);
      return true;
    } catch {
      return false;
    }
  });
}

// 백그라운드에서 시작한 회차는 러너 없이 nav info에만 있다
export function findTrackedJourneyIds(definitionId: number): Promise<number[]> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      if (!raw) return [];
      const map: Record<string, AlarmNavInfo> = JSON.parse(raw);
      return Object.entries(map)
        .filter(([key, entry]) => key.startsWith('j_') && entry.definitionId === definitionId)
        .map(([key]) => Number(key.slice(2)));
    } catch {
      return [];
    }
  });
}

// 서버가 돌려준 개인/막차 규칙 목록에 없는 nav 엔트리를 지운다. 반환값: 지운 개수.
export function pruneOrphanNavEntries(validDefinitionIds: ReadonlySet<number>): Promise<number> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      if (!raw) return 0;
      const map: Record<string, AlarmNavInfo> = JSON.parse(raw);
      const next = pruneOrphanDefinitionEntries(map, validDefinitionIds);
      const removed = Object.keys(map).length - Object.keys(next).length;
      if (removed === 0) return 0;
      await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(next));
      dlog('POLLING', `[pruneOrphanNavEntries] 서버에 없는 규칙의 nav 엔트리 ${removed}건 제거 — 남은 키:${Object.keys(next).join(',') || '없음'}`);
      return removed;
    } catch {
      return 0;
    }
  });
}

export async function getAlarmNavInfo(key: string): Promise<AlarmNavInfo | undefined> {
  const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY).catch(() => null);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw)[key];
  } catch {
    return undefined;
  }
}

export function removeAlarmNavInfo(key: string): Promise<void> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      if (!raw) return;
      const map: Record<string, AlarmNavInfo> = JSON.parse(raw);
      delete map[key];
      await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(map));
    } catch {}
  });
}

// 로그아웃 등 "전부 한 번에" 초기화하는 지점 전용(clearActiveIds()와 동일한 목적·패턴) —
// 파킹된(ARRIVED, 반복 여정이라 다음 회차까지 nav info를 남겨둔) 엔트리까지 포함해 통째로
// 비운다. 이게 없으면 로그아웃 후 다른 계정으로 로그인해도 이전 계정의 파킹 엔트리가
// hasAnyTrackedAlarm()을 계속 true로 만들어 FGS가 잘못 켜진 채 남을 수 있다(버그45).
export function clearAlarmNavInfo(): Promise<void> {
  return withNavInfoLock(async () => {
    await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify({})).catch(() => {});
  });
}

// 도착으로 끝난 알람의 nav info 처리 — 반복 여정이면 지우지 않고 파킹한다(버그45). 읽기→반복여부
// 판단→삭제를 한 락 안에서 처리해 다른 컨텍스트의 갱신과 섞이지 않게 한다. 반환값: 파킹했으면 true.
export function removeOrParkAlarmNavInfo(key: string): Promise<boolean> {
  return withNavInfoLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY);
      if (!raw) {
        dlog('POLLING', `[removeOrParkAlarmNavInfo] key:${key} — ALARM_NAV_INFO_KEY 자체가 비어있음`);
        return false;
      }
      const map: Record<string, AlarmNavInfo> = JSON.parse(raw);
      dlog('POLLING', `[removeOrParkAlarmNavInfo] key:${key} — 엔트리:${map[key] ? '있음' : '없음'} repeatDays:${map[key]?.repeatDays ?? 0}`);
      const { map: next, parked } = parkOrRemoveNavEntry(map, key);
      if (next !== map) await AsyncStorage.setItem(ALARM_NAV_INFO_KEY, JSON.stringify(next));
      dlog('POLLING', `[removeOrParkAlarmNavInfo] key:${key} definitionId:${map[key]?.definitionId ?? '없음'} 파킹:${parked}`);
      return parked;
    } catch {
      return false;
    }
  });
}

// 특정 key가 지금 nav info에 등록돼 있는지만 가볍게 확인 — AlarmManager.stop()이 "애초에
// 추적된 적 없는 key"(예: SCHEDULED 상태에서 한 번도 시작 안 한 알람을 토글 OFF)까지 지오펜스
// 해제 4종 + cancelStagedAlarms + FGS/GPS 재확인을 매번 도는 걸 막기 위한 조회용(버그45 리뷰
// 중 발견된 효율 이슈).
export async function hasAlarmNavInfo(key: string): Promise<boolean> {
  const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY).catch(() => null);
  if (!raw) return false;
  try {
    return key in JSON.parse(raw);
  } catch {
    return false;
  }
}

// ALARM_NAV_INFO_KEY는 NEARDEST로 폴링이 멈춘 알람도 계속 남아있다(ARRIVED/삭제 때만 지움) —
// 그래서 "폴링이 필요한 알람"(ACTIVE_JOURNEYS_KEY)이 아니라 "존재하는 알람 자체가 있는지"를
// 판단하는 용도로는 이 키가 맞다. 2026-08-12 정책 변경(FGS는 알람이 하나라도 있으면 상시
// 유지, NEARDEST라고 안 끔)으로 배경 틱이 FGS를 끌지 말지 판단할 때 이걸 써야 한다 —
// ACTIVE_JOURNEYS_KEY만 보면 NEARDEST로 넘어간 알람은 목록에서 빠지므로, 그것만 보고
// "추적 대상 없음"이라 판단해 FGS를 잘못 꺼버리는 문제가 있었다.
export function hasAnyTrackedAlarm(): Promise<boolean> {
  // 앞서 요청된 삭제·파킹이 반영된 뒤에 읽어야, 방금 끈 알람을 보고 FGS를 다시 켜지 않는다
  return withNavInfoLock(async () => {
    const raw = await AsyncStorage.getItem(ALARM_NAV_INFO_KEY).catch(() => null);
    if (!raw) return false;
    try {
      return Object.keys(JSON.parse(raw)).length > 0;
    } catch {
      return false;
    }
  });
}

// ACTIVE_JOURNEYS_KEY/ACTIVE_APPOINTMENTS_KEY도 읽고→고치고→쓰는 구조라 위와 같은 이유로
// 직렬화 필요 — 이 값은 배경 위치추적 태스크가 "추적할 게 남았는지" 판단하는 유일한 근거라서,
// alarmService(시작/종료), 이 파일의 백그라운드 틱, nearDestGeofenceTask(지오펜스 폴백)가
// 잠금 없이 각자 통째로 덮어쓰면 유실된 갱신 때문에 실제로는 추적 중인데 빈 목록으로 잘못
// 읽혀 FGS가 잘못 꺼지는 문제가 있었음 — 이 두 함수로 모든 갱신 지점을 통일한다.
let activeIdsQueue: Promise<void> = Promise.resolve();
// 2026-08-14(진단용 로그, 힘든 콜드스타트 버그 재검토): 이 락 큐 자체가 어딘가에서 멈추는 게
// 아닌지 의심되는 상황이라(콜드 스타트 후 addActiveId 완료 로그가 안 찍힌 사례 있었음),
// label로 어느 호출이 언제 락을 잡고 언제 놓는지 추적 가능하게 한다.
function withActiveIdsLock(label: string, fn: () => Promise<void>): Promise<void> {
  dlog('POLLING', `[activeIdsLock] 대기열 진입 — label:${label}`);
  const run = activeIdsQueue.then(
    async () => {
      dlog('POLLING', `[activeIdsLock] 락 획득 — label:${label}`);
      try {
        await fn();
        dlog('POLLING', `[activeIdsLock] 락 해제(성공) — label:${label}`);
      } catch (e) {
        dlog('POLLING', `[activeIdsLock] 락 해제(실패) — label:${label} error:${e}`);
        throw e;
      }
    },
    (e) => {
      dlog('POLLING', `[activeIdsLock] 이전 큐 실패로 락 획득 — label:${label} error:${e}`);
    }
  );
  activeIdsQueue = run.catch(() => {});
  return run;
}

export function addActiveId(journeyId?: number, appointmentId?: number, isStale: () => boolean = () => false): Promise<void> {
  return withActiveIdsLock(`add(j:${journeyId ?? '-'},a:${appointmentId ?? '-'})`, async () => {
    if (isStale()) return;
    try {
      if (journeyId != null) {
        const raw = await AsyncStorage.getItem(ACTIVE_JOURNEYS_KEY);
        const ids: number[] = raw ? JSON.parse(raw) : [];
        if (!ids.includes(journeyId)) {
          ids.push(journeyId);
          await AsyncStorage.setItem(ACTIVE_JOURNEYS_KEY, JSON.stringify(ids));
        }
      } else if (appointmentId != null) {
        const raw = await AsyncStorage.getItem(ACTIVE_APPOINTMENTS_KEY);
        const ids: number[] = raw ? JSON.parse(raw) : [];
        if (!ids.includes(appointmentId)) {
          ids.push(appointmentId);
          await AsyncStorage.setItem(ACTIVE_APPOINTMENTS_KEY, JSON.stringify(ids));
        }
      }
    } catch {}
  });
}

// 로그아웃처럼 "전부 한 번에 정리"가 필요한 지점 전용 — 개별 add/removeActiveId와 같은 잠금을
// 타야 다른 갱신과 순서가 섞여도 유실 없이 처리된다(alarmService.ts의 stopAll() 참고).
export function clearActiveIds(): Promise<void> {
  return withActiveIdsLock('clear', async () => {
    await AsyncStorage.multiSet([
      [ACTIVE_JOURNEYS_KEY, '[]'],
      [ACTIVE_APPOINTMENTS_KEY, '[]'],
    ]).catch(() => {});
  });
}

export function removeActiveId(journeyId?: number, appointmentId?: number): Promise<void> {
  return withActiveIdsLock(`remove(j:${journeyId ?? '-'},a:${appointmentId ?? '-'})`, async () => {
    try {
      if (journeyId != null) {
        const raw = await AsyncStorage.getItem(ACTIVE_JOURNEYS_KEY);
        const ids: number[] = raw ? JSON.parse(raw) : [];
        const next = ids.filter((id) => id !== journeyId);
        if (next.length !== ids.length) {
          await AsyncStorage.setItem(ACTIVE_JOURNEYS_KEY, JSON.stringify(next));
        }
      } else if (appointmentId != null) {
        const raw = await AsyncStorage.getItem(ACTIVE_APPOINTMENTS_KEY);
        const ids: number[] = raw ? JSON.parse(raw) : [];
        const next = ids.filter((id) => id !== appointmentId);
        if (next.length !== ids.length) {
          await AsyncStorage.setItem(ACTIVE_APPOINTMENTS_KEY, JSON.stringify(next));
        }
      }
    } catch {}
  });
}

// DESIRED_INTERVALS_KEY도 여러 key의 폴링이 동시에 "읽고→고치고→쓰는" 구조라 직렬화한다.
let intervalsQueue: Promise<void> = Promise.resolve();
function withIntervalsLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = intervalsQueue.then(fn, fn);
  intervalsQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function setDesiredInterval(key: string, interval: number): Promise<void> {
  return withIntervalsLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(DESIRED_INTERVALS_KEY);
      const intervals: Record<string, number> = raw ? JSON.parse(raw) : {};
      intervals[key] = interval;
      await AsyncStorage.setItem(DESIRED_INTERVALS_KEY, JSON.stringify(intervals));
    } catch {}
  });
}

function getDesiredIntervalSec(key: string): Promise<number> {
  return withIntervalsLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(DESIRED_INTERVALS_KEY);
      const intervals: Record<string, number> = raw ? JSON.parse(raw) : {};
      return intervals[key] ?? DEFAULT_POLL_INTERVAL_SEC;
    } catch {
      return DEFAULT_POLL_INTERVAL_SEC;
    }
  });
}

function clearDesiredInterval(key: string): Promise<void> {
  return withIntervalsLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(DESIRED_INTERVALS_KEY);
      if (!raw) return;
      const intervals: Record<string, number> = JSON.parse(raw);
      if (!(key in intervals)) return;
      delete intervals[key];
      await AsyncStorage.setItem(DESIRED_INTERVALS_KEY, JSON.stringify(intervals));
    } catch {}
  });
}

// 지오펜스/폴링이 연속 실패 중일 때의 재시도 간격 — 처음 FAST_RETRY_WINDOW_MS 동안은 빠르게,
// 그 이후엔 SLOW_RETRY_INTERVAL_SEC로 낮춰 배터리 소모를 줄인다. desiredIntervals(서버가 준
// 정상 간격)는 이 재시도 동안 절대 덮어쓰지 않는다 — 성공하면 그 값 그대로 복귀한다(서버가
// interval:null로 응답해도 기준값이 오염된 적이 없어 영구히 갇히지 않음).
export const FAST_RETRY_INTERVAL_SEC = 10;
export const SLOW_RETRY_INTERVAL_SEC = 120;
const FAST_RETRY_WINDOW_MS = 3 * 60 * 1000;
const FAILURE_RETRY_KEY = 'gonow_failure_retry'; // Record<key, ms timestamp> — 연속 실패 시작 시각

let failureRetryQueue: Promise<void> = Promise.resolve();
function withFailureRetryLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = failureRetryQueue.then(fn, fn);
  failureRetryQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function getFailureStartedAt(key: string): Promise<number | null> {
  return withFailureRetryLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(FAILURE_RETRY_KEY);
      const map: Record<string, number> = raw ? JSON.parse(raw) : {};
      return map[key] ?? null;
    } catch {
      return null;
    }
  });
}

// 이미 기록돼 있으면 덮어쓰지 않는다 — 같은 실패 스트릭 중 두 번째 이후 호출에서도 "최초
// 실패 시각"이 유지돼야 3분 경계 판단이 정확하다.
export function markFailureStarted(key: string): Promise<void> {
  return withFailureRetryLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(FAILURE_RETRY_KEY);
      const map: Record<string, number> = raw ? JSON.parse(raw) : {};
      if (map[key] == null) {
        map[key] = Date.now();
        await AsyncStorage.setItem(FAILURE_RETRY_KEY, JSON.stringify(map));
      }
    } catch {}
  });
}

export function clearFailureStarted(key: string): Promise<void> {
  return withFailureRetryLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(FAILURE_RETRY_KEY);
      if (!raw) return;
      const map: Record<string, number> = JSON.parse(raw);
      if (!(key in map)) return;
      delete map[key];
      await AsyncStorage.setItem(FAILURE_RETRY_KEY, JSON.stringify(map));
    } catch {}
  });
}

// desiredIntervals(서버 기준값)는 그대로 두고, 지금 연속 실패 중인지만 보고 "몇 초 뒤 재시도"를
// 계산한다 — 틱의 key별 게이트와 구독 주기 계산(getMinDesiredIntervalMs)이 함께 쓴다.
export function resolveRetryIntervalSec(baselineSec: number, failureStartedAt: number | null, now: number): number {
  if (failureStartedAt == null) return baselineSec;
  return now - failureStartedAt < FAST_RETRY_WINDOW_MS ? FAST_RETRY_INTERVAL_SEC : SLOW_RETRY_INTERVAL_SEC;
}

// Location.startGeofencingAsync()는 배경 위치 권한이 없으면(예: "앱 사용 중에만 허용") 그
// 자리에서 예외를 던진다 — 서버 응답 실패나 GPS 신호 불량과 성격이 완전히 다른데, 구분 없이
// 같은 catch로 흘러가면 fast-retry(10초)로 영원히 재시도하게 된다(배터리 소모만 하고 절대
// 안 풀림 — 권한이 없는 한 등록은 계속 실패하므로). readyGeofenceTask.ts/departingGeofenceTask.ts/
// nearDestGeofenceTask.ts의 saveRegionsAndSync()가 이 태그를 붙여 던지면, pollKey()의 catch가
// fast-retry 대신 정상 간격 유지로 분기한다.
export function markAsGeofenceRegistrationError(e: unknown): Error {
  const err: any = e instanceof Error ? e : new Error(String(e));
  err.isGeofenceRegistrationError = true;
  return err;
}

// Location.startGeofencingAsync() 실패 원인 추적용 — expo 네이티브 에러는 CodedError(code/info
// 필드)로 오는 경우가 많은데 `${e}` 템플릿 문자열은 message만 보여주고 code/info는 조용히
// 버린다(실제로 "권한은 정상인데 등록만 거부"된 사례에서 원인 추정이 틀렸던 적이 있음 —
// 추측성 코멘트 대신 실제 code/info를 그대로 남긴다).
export function formatGeofenceError(e: unknown): string {
  const err: any = e;
  const parts = [`message:${err?.message ?? String(e)}`];
  if (err?.code) parts.push(`code:${err.code}`);
  if (err?.info != null) parts.push(`info:${JSON.stringify(err.info)}`);
  return parts.join(' ');
}

// LAST_CALL_TIMES_KEY("마지막으로 실제 /location을 호출한 시각") — 틱의 key별 게이트 기준이고,
// 틱과 즉시 폴링(pollOnceNow)이 동시에 쓸 수 있어 직렬화한다.
let lastCallTimesQueue: Promise<void> = Promise.resolve();
function withLastCallTimesLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lastCallTimesQueue.then(fn, fn);
  lastCallTimesQueue = run.then(() => undefined, () => undefined);
  return run;
}

export function getLastCallTime(key: string): Promise<number> {
  return withLastCallTimesLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(LAST_CALL_TIMES_KEY);
      const times: Record<string, number> = raw ? JSON.parse(raw) : {};
      return times[key] ?? 0;
    } catch {
      return 0;
    }
  });
}

export function setLastCallTime(key: string, ms: number): Promise<void> {
  return withLastCallTimesLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(LAST_CALL_TIMES_KEY);
      const times: Record<string, number> = raw ? JSON.parse(raw) : {};
      times[key] = ms;
      await AsyncStorage.setItem(LAST_CALL_TIMES_KEY, JSON.stringify(times));
    } catch {}
  });
}

// 회차마다 새 key가 생기므로 종료된 key의 기록을 남기면 계속 쌓인다 — 로그아웃 때는 키와 무관하게 통째로 비운다.
export function clearLastCallTimes(): Promise<void> {
  return withLastCallTimesLock(async () => {
    await AsyncStorage.removeItem(LAST_CALL_TIMES_KEY).catch(() => {});
  });
}

function clearLastCallTime(key: string): Promise<void> {
  return withLastCallTimesLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(LAST_CALL_TIMES_KEY);
      if (!raw) return;
      const times: Record<string, number> = JSON.parse(raw);
      if (!(key in times)) return;
      delete times[key];
      await AsyncStorage.setItem(LAST_CALL_TIMES_KEY, JSON.stringify(times));
    } catch {}
  });
}

// 진행 중이던 /location 처리가 알람 중지·재시작 뒤의 상태에 적용되는 걸 막는다. 처리 시작 때 captureTrackingSession()을
// 부르고 등록하는 쪽 잠금 안에서 확인한다 — 중지 쪽은 번호를 올린 뒤 같은 잠금에 해제를 줄 세우므로, 확인을 통과한
// 등록은 그 해제가 지운다. 메모리 값이라 같은 JS 런타임 안에서만 유효하다.
const pollSessionGen = new Map<string, number>();
let logoutGen = 0;
export function invalidatePollSession(key: string): void {
  pollSessionGen.set(key, (pollSessionGen.get(key) ?? 0) + 1);
}

export function invalidateAllPollSessions(): void {
  logoutGen += 1;
}

// 반환한 함수는 캡처 이후 이 key가 중지·재시작·대체됐으면 true.
export function captureTrackingSession(key: string): () => boolean {
  const current = () => `${logoutGen}:${pollSessionGen.get(key) ?? 0}`;
  const captured = current();
  return () => current() !== captured;
}

// 알람 (재)시작 시 이전 세션의 폴링 기록을 비운다 — 서버 DB 초기화 등으로 같은 key가 새 알람에
// 재사용되면 옛 실패 시작 시각 때문에 첫 실패부터 120초 느린 재시도로 떨어진다.
export async function resetPollingState(key: string): Promise<void> {
  invalidatePollSession(key);
  forgetAlarmState(key);
  await Promise.all([clearFailureStarted(key), clearDesiredInterval(key), clearLastCallTime(key)]);
}

// "지금 호출 중인지" 상태 — 호출이 오래 걸려도(최악 ~50초, 내부 1회 재시도 포함) 폴링·즉시 폴링·지오펜스
// 태스크가 같은 key를 겹쳐 부르지 않게 한다. patchLocation 호출 전 반드시 확인한다.
let inFlightQueue: Promise<void> = Promise.resolve();
function withInFlightLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = inFlightQueue.then(fn, fn);
  inFlightQueue = run.then(() => undefined, () => undefined);
  return run;
}

// 새 JS 런타임이 뜨면 이전 런타임의 진행 중 표시는 버린다 — 그 호출은 런타임과 함께 사라져 응답이 처리될 일이
// 없는데, 표시만 남으면 그 key가 영구히 막힌다. 다른 런타임이 실제로 호출 중이었다면 최악의 경우 중복 호출 1회다.
withInFlightLock(() => AsyncStorage.removeItem(IN_FLIGHT_KEY)).catch(() => {});

export function isInFlight(key: string): Promise<boolean> {
  return withInFlightLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(IN_FLIGHT_KEY);
      const flags: Record<string, string | true> = raw ? JSON.parse(raw) : {};
      return !!flags[key];
    } catch {
      return false;
    }
  });
}

export function setInFlight(key: string, value: boolean): Promise<void> {
  return withInFlightLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(IN_FLIGHT_KEY);
      const flags: Record<string, string | true> = raw ? JSON.parse(raw) : {};
      if (value) flags[key] = true; else delete flags[key];
      await AsyncStorage.setItem(IN_FLIGHT_KEY, JSON.stringify(flags));
    } catch {}
  });
}

// 확인과 표시를 한 락 안에서 처리 — 둘을 따로 부르면 그 사이에 다른 호출이 끼어들 수 있다.
// 받은 토큰은 releaseLocationCall에 넘긴다. force는 새 설정으로 즉시 다시 계산해야 하는 경로용 — 진행 중인 옛 호출의 표시를
// 덮어쓰고, 그 호출은 돌아와도 세션 번호가 달라 버려진다.
let locationCallSeq = 0;
function tryBeginLocationCall(key: string, force = false): Promise<string | null> {
  return withInFlightLock(async () => {
    const token = `${Date.now()}-${++locationCallSeq}`;
    try {
      const raw = await AsyncStorage.getItem(IN_FLIGHT_KEY);
      const flags: Record<string, string | true> = raw ? JSON.parse(raw) : {};
      if (flags[key] && !force) return null;
      flags[key] = token;
      await AsyncStorage.setItem(IN_FLIGHT_KEY, JSON.stringify(flags));
      return token;
    } catch {
      return token;
    }
  });
}

// 내 호출이 아닌 표시(force로 덮어쓴 새 호출)는 지우지 않는다.
function releaseLocationCall(key: string, token: string): Promise<void> {
  return withInFlightLock(async () => {
    try {
      const raw = await AsyncStorage.getItem(IN_FLIGHT_KEY);
      const flags: Record<string, string | true> = raw ? JSON.parse(raw) : {};
      if (flags[key] !== token) return;
      delete flags[key];
      await AsyncStorage.setItem(IN_FLIGHT_KEY, JSON.stringify(flags));
    } catch {}
  });
}

// patchLocation 최악 소요(타임아웃 25초 × 1회 재시도)보다 길게.
const IN_FLIGHT_WAIT_TIMEOUT_MS = 60000;
const IN_FLIGHT_WAIT_STEP_MS = 1000;

// 지오펜스 태스크 전용 — 진행 중인 호출은 이벤트 이전 위치를 보낸 것이라 스킵하면 이번 전이(진입/이탈)를 놓친다.
// 끝나길 기다렸다가 진행 중 표시를 넘겨받는다. 제한 시간 안에 못 받으면 began:false. 바로 받았으면 waitedMs:0.
export async function waitAndBeginLocationCall(key: string): Promise<{ began: boolean; waitedMs: number }> {
  if (await tryBeginLocationCall(key)) return { began: true, waitedMs: 0 };
  const start = Date.now();
  while (!(await tryBeginLocationCall(key))) {
    if (Date.now() - start >= IN_FLIGHT_WAIT_TIMEOUT_MS) return { began: false, waitedMs: Date.now() - start };
    await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_WAIT_STEP_MS));
  }
  return { began: true, waitedMs: Date.now() - start };
}

// 플라스크 콜드캐시(외부 정부 API 첫 조회) 시 실측 최대 17~18초까지 걸리는 걸 확인했다
// (2026-09-21) — 10초로는 정상 처리 중인 요청도 타임아웃으로 끊어서 재시도가 같은 계산을
// 중복 요청하게 만들었다. 관측된 최악값보다 여유 있게 25초로 둔다.
const PATCH_LOCATION_TIMEOUT_MS = 25000;

// 백그라운드에서 오랜만에 호출하면 커넥션 풀의 죽은 연결 때문에 응답이 안 오는 경우가 있어(실측),
// 타임아웃/네트워크 오류면 새 연결로 1회 재시도한다. 서버가 응답한 HTTP 오류는 재시도하지 않는다.
async function patchLocationWithRetry(path: string, token: string | null, lat: number, lng: number) {
  // TODO: 실측 테스트용 임시 타이밍 로그+알림(2026-08-13) — 검증 끝나면 정리할 것.
  const t0 = Date.now();
  try {
    const result = await xhrJson('PATCH', path, token, { lat, lng }, PATCH_LOCATION_TIMEOUT_MS);
    dlog('POLLING', `[patchLocation] +${Date.now() - t0}ms 1차 성공`);
    return result;
  } catch (e: any) {
    if (e?.status != null) throw e;
    const failMsg = e?.message ?? String(e);
    const firstElapsed = Date.now() - t0;
    dlog('POLLING', `[patchLocation] +${firstElapsed}ms 1차 실패(${failMsg}) — 새 연결로 재시도`);
    sendDebugNotification('patchLocation 1차 실패 → 재시도', `+${firstElapsed}ms ${failMsg}`).catch(() => {});
    try {
      const result = await xhrJson('PATCH', path, token, { lat, lng }, PATCH_LOCATION_TIMEOUT_MS);
      const elapsed = Date.now() - t0;
      dlog('POLLING', `[patchLocation] +${elapsed}ms 재시도 성공`);
      sendDebugNotification('patchLocation 재시도 성공', `+${elapsed}ms`).catch(() => {});
      return result;
    } catch (e2: any) {
      const elapsed = Date.now() - t0;
      const failMsg2 = e2?.message ?? String(e2);
      dlog('POLLING', `[patchLocation] +${elapsed}ms 재시도도 실패(${failMsg2})`);
      sendDebugNotification('patchLocation 재시도도 실패', `+${elapsed}ms ${failMsg2}`).catch(() => {});
      throw e2;
    }
  }
}

// /location 실패 중 재시도해도 같은 결과인 것 — 알람이 사라졌거나(ALARM_NOT_FOUND) 서버가 요청을 거부한 4xx.
// 401(인증)·408(타임아웃)·429(요청 과다)는 일시적이라 재시도 대상으로 남긴다.
export const ALARM_NOT_FOUND = 'ALARM_NOT_FOUND';
const TRANSIENT_CLIENT_ERROR_STATUSES = [401, 408, 429];
export function isPermanentLocationFailure(e: any): boolean {
  if (e?.code === ALARM_NOT_FOUND) return true;
  const status = e?.status as number | undefined;
  return status != null && status >= 400 && status < 500 && !TRANSIENT_CLIENT_ERROR_STATUSES.includes(status);
}

// 영구 실패로 추적을 멈출 때의 안내. 알람이 삭제된 경우는 FCM 동기화가 이미 처리하므로 조용히 넘어간다.
// 나머지는 우리 쪽 오류라 사용자가 고칠 수 없으니, 원인 대신 "직접 챙기라"는 것만 알린다.
export function notifyTrackingStopped(e: any, destination: string | undefined): void {
  if (e?.code === ALARM_NOT_FOUND) return;
  dlog('POLLING', `[notifyTrackingStopped] status:${e?.status} code:${e?.code} server:${e?.serverMessage}`);
  const target = destination ? `'${destination}' 일정은` : '이번 일정은';
  sendErrorAlarm('출발 알림을 보낼 수 없어요', `${target} 출발 시간을 직접 확인해 주세요.`).catch(() => {});
}

// /location 영구 실패(삭제된 알람 등)를 받았을 때 폴백 폴링 없이 바로 추적을 끝낸다 — 폴링과 지오펜스 태스크 공용.
export async function stopTrackingOnPermanentFailure(key: string, journeyId: number | undefined, appointmentId: number | undefined, e: any): Promise<void> {
  dlog('POLLING', `key:${key} 서버 거부(${e?.status}, code:${e?.code}) — 폴백 없이 추적 종료`);
  notifyTrackingStopped(e, (await getAlarmNavInfo(key))?.destination);
  await finishTracking(key, journeyId, appointmentId, 'stopped');
  await syncTrackingResources().catch(() => {});
}

// 폴링·즉시 폴링·지오펜스 태스크 공용. 토큰은 저장소에서 직접 읽으므로 헤드리스에서도 동작한다.
// 세션이 확정 만료되면 SessionExpiredError — 호출부는 폴백/재시도 없이 멈춰야 한다(정리는 이미 시작됨).
export function patchLocation(path: string, lat: number, lng: number) {
  return callWithAuth((token) => patchLocationWithRetry(path, token, lat, lng));
}

// 구독(GPS 측위) 주기 상한 — 주기가 길면 기기가 정지 상태일 때 Fused가 같은 타임스탬프의 옛 위치를 다시 보내고,
// expo-location이 이를 중복으로 버려 움직일 때까지 틱이 아예 오지 않는다. 실제 API 호출 주기는 틱의 게이트가 지킨다.
const MAX_SUBSCRIPTION_INTERVAL_SEC = 30;

// 폴링 중인 key들의 재시도 반영 간격 중 최솟값(ms) — 여러 알람을 동시에 추적 중이면 가장 급한 쪽에
// 구독 주기를 맞추고, 덜 급한 key는 틱의 게이트가 거른다. 연속 실패 중인 key가 있으면 빠른 재시도
// 간격이 반영돼, 틱마다 다시 계산(startGpsPolling)되며 실패 구간이 끝나면 자연히 원래 주기로 돌아간다.
async function getMinDesiredIntervalMs(): Promise<number> {
  const [keys, desiredRaw, failureRaw] = await Promise.all([
    getActiveKeys(),
    AsyncStorage.getItem(DESIRED_INTERVALS_KEY),
    AsyncStorage.getItem(FAILURE_RETRY_KEY),
  ]);
  const parseOrEmpty = (raw: string | null): Record<string, number> => {
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const desired = parseOrEmpty(desiredRaw);
  const failures = parseOrEmpty(failureRaw);
  if (keys.length === 0) return DEFAULT_POLL_INTERVAL_SEC * 1000;
  const now = Date.now();
  const secOf = (k: string) => resolveRetryIntervalSec(desired[k] ?? DEFAULT_POLL_INTERVAL_SEC, failures[k] ?? null, now);
  const perKey = keys.map((k) => `${k}:${secOf(k)}s${failures[k] != null ? '(실패 재시도)' : ''}`);
  const minSeconds = Math.min(...keys.map(secOf));
  // 알람이 여러 개 동시에 추적 중일 때 "어느 key가 최솟값을 만들었는지"가 startGpsPolling()의
  // 최종 로그(timeInterval:Nms)만으론 안 보여서, 계산 근거 자체를 여기서 남겨둔다.
  const subscriptionSec = Math.min(minSeconds, MAX_SUBSCRIPTION_INTERVAL_SEC);
  dlog('POLLING', `[getMinDesiredIntervalMs] ${perKey.join(', ')} → 최소:${minSeconds}s 구독:${subscriptionSec}s`);
  return subscriptionSec * 1000;
}

let _startingLocationUpdates = false; // startGpsPolling 동시 호출 race condition 방지

// start/stopAlarmForegroundService 둘 다 "AsyncStorage에서 현재 상태 읽기 → 판단 → 쓰기"
// 구조라, 서로 다른 두 호출부(예: alarmService.stop()의 onFinish와 startReadyAlarms()의
// syncForegroundService())가 수 ms 안에 겹치면 둘 다 "아직 안 바뀐" 값을 읽어버려 방어 코드
// (이미 꺼져있으면 skip)를 무력화한다 — 실기기로 "FGS 꺼짐" 알림이 한 번의 도착 확인에
// 두 번 뜨는 것으로 확인됨(2026-08-17). withNavInfoLock/withIntervalsLock과 동일한 패턴으로
// 직렬화해서 두 함수 중 하나만 항상 동시에 실행되게 한다.
let fgsLockQueue: Promise<void> = Promise.resolve();
function withFgsLock(fn: () => Promise<void>): Promise<void> {
  const run = fgsLockQueue.then(fn, fn);
  fgsLockQueue = run.catch(() => {});
  return run;
}

// 디스크 플래그로 추적하면 OS가 프로세스를 죽여 FGS가 사라져도 플래그가 남아, 다음에 앱을 열어도
// "이미 실행 중"으로 착각해 다시 켜지 않는다 — 그래서 네이티브 서비스의 실제 상태만 본다.
function isFgsRunning(): boolean {
  return ForegroundService.isRunning();
}

// FGS(상단바 알림)만 켠다/끈다 — GPS는 전혀 안 건드린다(modules/foreground-service, Stage 1에서
// 실기기로 격리 검증 완료: FGS 시작 중 GPS 요청 0건, 강제종료해도 좀비 알림 없음).
export function startAlarmForegroundService(): Promise<void> {
  return withFgsLock(() => startAlarmForegroundServiceInternal(false));
}

// OS가 프로세스를 죽여 FGS가 사라졌어도, 지오펜스 발화로 깨어난 동안은 안드로이드가 백그라운드 FGS
// 시작을 허용한다(실기기 확인 — FCM 웨이크는 거부됨). 방금 끈 알람의 지오펜스도 늦게 발화할 수 있어
// 남은 알람이 있을 때만 켠다.
export function restoreForegroundServiceOnGeofenceWake(): Promise<void> {
  return withFgsLock(async () => {
    if (!(await hasAnyTrackedAlarm())) {
      dlog('FGS', '[geofenceWake] 남은 알람 없음 — 복구 안 함');
      return;
    }
    await startAlarmForegroundServiceInternal(true);
  }).catch((e) => dlog('FGS', `[geofenceWake] FGS 복구 실패: ${String(e)}`));
}

async function startAlarmForegroundServiceInternal(fromGeofenceWake: boolean): Promise<void> {
  // 일반적인 백그라운드에서는 FGS 시작이 거부된다(Android 12+) — 지오펜스 웨이크만 예외
  if (!fromGeofenceWake && AppState.currentState !== 'active') {
    dlog('POLLING', '[startAlarmForegroundService] 백그라운드 상태 — skip');
    return;
  }
  if (isFgsRunning()) {
    dlog('POLLING', '[startAlarmForegroundService] 이미 실행 중 — skip');
    return;
  }
  // 위치 권한 승인 전에 location 타입 FGS를 시작하면 SecurityException으로 앱 전체가
  // 죽는다(2026-08-13 신규 설치 기기 실측 — 로그인 직후 서버에 기존 알람이 있으면 권한
  // 요청 화면을 거치기도 전에 FGS부터 켜려다 네이티브 크래시 발생, ForegroundAlarmService.kt
  // 쪽에도 방어 코드를 추가했지만 애초에 여기서 막는 게 우선). 위치 권한 없인 FGS 자체가
  // 의미 없으므로(위치 기반 알람 모니터링 목적) 조용히 skip — 정상 흐름에서는
  // AlarmRunner.start()가 이미 requestForegroundPermissionsAsync()로 권한을 확인하므로
  // 이 skip이 실제로 발동하는 건 신규 설치 직후 같은 예외적 타이밍뿐이다.
  const { status } = await Location.getForegroundPermissionsAsync();
  if (status !== 'granted') {
    dlog('POLLING', '[startAlarmForegroundService] 위치 권한 미승인 — FGS 시작 skip');
    return;
  }
  ForegroundService.start('GoNow 알람 실행 중', '출발 시간을 모니터링하고 있어요.');
  dlog('POLLING', '[startAlarmForegroundService] 완료 — 상단바 알림 표시됨');
  dlog('FGS', `startAlarmForegroundService — 실제로 켬${fromGeofenceWake ? ' (지오펜스 웨이크로 복구)' : ''}`);
  sendDebugNotification('FGS 켜짐', 'ForegroundService.start() 성공').catch(() => {});
}

export function stopAlarmForegroundService(): Promise<void> {
  return withFgsLock(stopAlarmForegroundServiceInternal);
}

async function stopAlarmForegroundServiceInternal(): Promise<void> {
  if (!isFgsRunning()) {
    dlog('POLLING', '[stopAlarmForegroundService] 이미 중지됨 — skip');
    dlog('FGS', 'stopAlarmForegroundService 호출됐지만 이미 꺼져있어 스킵(알림 안 뜸)');
    return;
  }
  ForegroundService.stop();
  dlog('POLLING', '[stopAlarmForegroundService] 완료 — 상단바 알림 제거됨');
  dlog('FGS', 'stopAlarmForegroundService — 실제로 끔(알림 뜸)');
  sendDebugNotification('FGS 꺼짐', 'ForegroundService.stop() 호출').catch(() => {});
}

// GPS 위치 구독만 켠다 — 포그라운드·백그라운드 공용 유일한 폴링 수단이다. FGS(상단바 알림)는 안 건드린다
// (foregroundService 옵션을 쓰지 않음 — FGS 포함 구독을 백그라운드에서 재시작하다 크래시 난 전례가 있음).
// 이미 실행 중이어도 등록된 주기(CURRENT_GPS_INTERVAL_KEY)와 새로 계산한 주기가 다르면 stop→restart한다.
export async function startGpsPolling(): Promise<void> {
  if (_startingLocationUpdates) {
    dlog('POLLING', '[startGpsPolling] 시작 중 — skip');
    return;
  }
  _startingLocationUpdates = true;
  try {
    const desiredMs = await getMinDesiredIntervalMs();
    const isRunning = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
    if (isRunning) {
      const currentMs = Number((await AsyncStorage.getItem(CURRENT_GPS_INTERVAL_KEY).catch(() => null)) ?? '0');
      if (currentMs === desiredMs) {
        dlog('POLLING', `[startGpsPolling] 이미 실행 중(interval:${desiredMs}ms 동일) — skip`);
        return;
      }
      dlog('POLLING', `[startGpsPolling] interval 변경 감지(${currentMs}ms → ${desiredMs}ms) — 재시작`);
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
    } else {
      dlog('POLLING', `[startGpsPolling] 시작(timeInterval:${desiredMs}ms)`);
    }
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: desiredMs,
      distanceInterval: 0,
    });
    await AsyncStorage.setItem(CURRENT_GPS_INTERVAL_KEY, String(desiredMs));
  } finally {
    _startingLocationUpdates = false;
  }
}

export async function stopGpsPolling(): Promise<void> {
  const isRunning = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
  if (!isRunning) {
    dlog('POLLING', '[stopGpsPolling] 이미 중지됨 — skip');
    return;
  }
  dlog('POLLING', '[stopGpsPolling] 중지');
  await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
  await AsyncStorage.removeItem(CURRENT_GPS_INTERVAL_KEY).catch(() => {});
}

async function getActiveKeys(): Promise<string[]> {
  const [journeysRaw, appointmentsRaw] = await Promise.all([
    AsyncStorage.getItem(ACTIVE_JOURNEYS_KEY),
    AsyncStorage.getItem(ACTIVE_APPOINTMENTS_KEY),
  ]);
  const journeyIds: number[] = journeysRaw ? JSON.parse(journeysRaw) : [];
  const appointmentIds: number[] = appointmentsRaw ? JSON.parse(appointmentsRaw) : [];
  return [...journeyIds.map((id) => `j_${id}`), ...appointmentIds.map((id) => `a_${id}`)];
}

// 폴링 대상 여부의 단일 기준은 ACTIVE_JOURNEYS_KEY/ACTIVE_APPOINTMENTS_KEY 멤버십이다 — 지오펜스로
// 넘어가는 순간 removeActiveId()가 감지 주체와 무관하게 항상 빼준다.
export async function isKeyActivelyTracked(key: string): Promise<boolean> {
  return (await getActiveKeys()).includes(key);
}

// 폴링 대상이 있으면 구독을 켜고(주기는 startGpsPolling이 재계산), 없으면 끈다. FGS는 안 건드린다.
export async function maybeSyncGpsPolling(): Promise<void> {
  if ((await getActiveKeys()).length === 0) {
    dlog('POLLING', '[maybeSyncGpsPolling] 폴링 대상 없음 → GPS 폴링 중단');
    await stopGpsPolling();
  } else {
    await startGpsPolling();
  }
}

// 폴링/지오펜스 결과로 추적 대상이 바뀐 뒤 GPS 구독과 FGS를 맞춘다. FGS는 알람이 하나도 안 남았을 때만
// 끈다 — 켜는 건 백그라운드에서 불가능해 포그라운드(AlarmManager.syncForegroundService)가 맡는다.
export async function syncTrackingResources(): Promise<void> {
  await maybeSyncGpsPolling();
  if (!(await hasAnyTrackedAlarm())) {
    dlog('POLLING', '[syncTrackingResources] 추적 중인 알람 자체가 없음 → FGS 종료');
    await stopAlarmForegroundService();
  }
}

// FGS와 GPS 폴링을 함께 끈다("알람이 전부 사라졌다"는 신호일 때 사용).
export async function stopBackgroundLocationUpdates(): Promise<void> {
  await stopGpsPolling();
  await stopAlarmForegroundService();
}

// 같은 JS 런타임에 AlarmManager가 떠 있으면 폴링 결과를 러너에도 반영한다(alarmService.ts가 모듈 로드 시 등록).
// 앱 화면 없이 헤드리스로만 뜬 런타임에선 null이라 no-op — 그때는 메모리 러너 자체가 없다.
export type AlarmRunnerBridge = {
  onLocationResponse: (key: string, res: { status: JourneyStatus; preparationTime: number; departureAlarmTime?: string | null }) => void;
  forget: (journeyId?: number, appointmentId?: number) => void;
};
let runnerBridge: AlarmRunnerBridge | null = null;
export function setAlarmRunnerBridge(bridge: AlarmRunnerBridge): void {
  runnerBridge = bridge;
}

function parseTrackingKey(key: string): { journeyId?: number; appointmentId?: number } {
  if (key.startsWith('j_')) return { journeyId: Number(key.slice(2)) };
  if (key.startsWith('a_')) return { appointmentId: Number(key.slice(2)) };
  return {};
}

function trackingLabel(journeyId?: number, appointmentId?: number): string {
  return journeyId != null ? `journeyId:${journeyId}` : `appointmentId:${appointmentId}`;
}

function appStateLabel(): string {
  return AppState.currentState === 'active' ? '포그라운드' : '백그라운드';
}

// 출구 안내 실기기 확인용 — 서버가 실제로 뭘 보냈는지 logcat만으로 확인하기 위함.
function summarizeCandidatesForLog(candidates: any[]): string {
  const bySrc: Record<string, number> = {};
  for (const c of candidates) {
    const k = c.transit_type ?? 'UNKNOWN';
    bySrc[k] = (bySrc[k] ?? 0) + 1;
  }
  const exitInfo = candidates
    .filter((c) => c.board_exit_no != null || c.alight_exit_no != null)
    .map((c) => `${c.transit_type}:승${c.board_exit_no ?? '-'}/하${c.alight_exit_no ?? '-'}`);
  return `총${candidates.length}개 ${JSON.stringify(bySrc)} 출구정보=[${exitInfo.join(', ')}]`;
}

// 이번 회차 추적이 끝났을 때(ARRIVED·SCHEDULED·영구 실패)의 공통 정리. arrived면 반복 여정의 nav info를
// 다음 회차까지 남기고(버그45), restarting은 곧 다시 시작하므로 남긴다. 메모리 러너는 onFinish 없이 지우고,
// GPS/FGS 정리는 호출부가 한다.
async function finishTracking(key: string, journeyId: number | undefined, appointmentId: number | undefined, reason: 'arrived' | 'stopped' | 'restarting'): Promise<void> {
  invalidatePollSession(key);
  runnerBridge?.forget(journeyId, appointmentId);
  await cancelStagedAlarms(key).catch(() => {});
  if (reason === 'arrived') {
    const parked = await removeOrParkAlarmNavInfo(key).catch(() => false);
    dlog('POLLING', `key:${key} 추적 종료(ARRIVED) — ${parked ? '반복 여정, nav info 파킹(버그45)' : 'nav info 제거'}`);
  } else if (reason === 'stopped') {
    await removeAlarmNavInfo(key).catch(() => {});
  }
  await removeActiveId(journeyId, appointmentId).catch(() => {});
  await clearFailureStarted(key).catch(() => {});
  await clearDesiredInterval(key).catch(() => {});
  await clearLastCallTime(key).catch(() => {});
  // 폴링이 지오펜스보다 먼저 결론을 낸 경우 남아 있을 수 있는 지오펜스(그룹 MOVING 보조 등)를 해제한다.
  await Promise.all([
    exitReadyGeofenceMode(key).catch(() => {}),
    exitDepartingGeofenceMode(key).catch(() => {}),
    exitMovingGeofenceMode(key).catch(() => {}),
    exitNearDestGeofenceMode(key).catch(() => {}),
  ]);
}

// 삭제·추방처럼 알람 자체를 버릴 때. 앱 화면 없이도 끝까지 기다릴 수 있다.
export async function abandonTracking(key: string): Promise<void> {
  const { journeyId, appointmentId } = parseTrackingKey(key);
  await finishTracking(key, journeyId, appointmentId, 'stopped');
  await syncTrackingResources().catch(() => {});
}

// 일정이 바뀌어 다시 시작하기 직전의 정리 — nav info는 남기고, GPS/FGS는 이어지는 시작이 맞춘다.
export async function releaseTracking(key: string): Promise<void> {
  const { journeyId, appointmentId } = parseTrackingKey(key);
  await finishTracking(key, journeyId, appointmentId, 'restarting');
}

// 도착이 확정된 알람의 정리 — 지오펜스 도착, 도착 확인 버튼, auto_arrived FCM 공용.
export async function completeArrival(key: string): Promise<void> {
  const { journeyId, appointmentId } = parseTrackingKey(key);
  await finishTracking(key, journeyId, appointmentId, 'arrived');
  emitAlarmLocationUpdate({ journeyId, appointmentId, status: 'ARRIVED', departureAlarmTime: null });
  // 마지막 알람이었으면 GPS 구독과 FGS도 끈다
  await syncTrackingResources().catch(() => {});
}

export async function completeArrivalsFromPush(data: Record<string, unknown>): Promise<void> {
  const keys = [
    ...parseIdList(data.journey_ids).map((id) => `j_${id}`),
    ...parseIdList(data.appointment_ids).map((id) => `a_${id}`),
  ];
  await Promise.all(keys.map((key) => completeArrival(key)
    .catch((e) => dlog('POLLING', `key:${key} 도착 정리 실패: ${e?.message ?? e}`))));
}

// keep: 폴링 유지 / handedOff: 지오펜스로 이관 / finished: 추적 종료 / paused: 권한 부족으로 재시도 안 함
// busy: 다른 호출이 진행 중 / sessionExpired: 세션 만료(정리는 세션 만료 처리가 담당)
type PollOutcome = 'keep' | 'handedOff' | 'finished' | 'paused' | 'busy' | 'sessionExpired';

// /location 1회 호출 + 응답 처리. 구독 틱과 즉시 폴링(pollOnceNow)이 공유하는 유일한 경로다.
async function pollKey(key: string, lat: number, lng: number, force = false): Promise<PollOutcome> {
  const { journeyId, appointmentId } = parseTrackingKey(key);
  if (journeyId == null && appointmentId == null) return 'finished';
  const label = trackingLabel(journeyId, appointmentId);
  if (force) invalidatePollSession(key);
  // 첫 await 전에 읽어야 호출 표시를 잡는 동안의 중지도 걸러진다
  const isStale = captureTrackingSession(key);
  const callToken = await tryBeginLocationCall(key, force);
  if (callToken == null) {
    dlog('POLLING', `[폴링] ${label} 이미 진행 중 — 중복 스킵`);
    return 'busy';
  }
  try {
    await setLastCallTime(key, Date.now());
    const path = journeyId != null
      ? `/api/journeys/${journeyId}/location`
      : `/api/appointments/${appointmentId}/participants/location`;
    dlog('POLLING', `[폴링] /location 호출 — ${label} (${lat.toFixed(5)}, ${lng.toFixed(5)}) (${appStateLabel()})`);
    const res = await patchLocation(path, lat, lng);
    if (isStale()) {
      dlog('POLLING', `[폴링] ${label} 호출 중 알람이 중지/재시작됨 — 응답 버림`);
      return 'busy';
    }
    await clearFailureStarted(key);
    if (!res?.data) {
      dlog('POLLING', `[폴링] /location 응답 data 없음 — ${label} 폴링 유지`);
      return 'keep';
    }
    return await applyLocationResponse(key, journeyId, appointmentId, lat, lng, res.data, isStale);
  } catch (e: any) {
    if (isStale()) return 'busy';
    return await handlePollFailure(key, journeyId, appointmentId, label, e);
  } finally {
    await releaseLocationCall(key, callToken);
  }
}

// /location 응답을 앱 상태(후보 카드 저장소·떠 있는 목록 화면·메모리 러너)에 반영 — 폴링과 지오펜스 태스크 공용.
// 지오펜스 쪽이 이걸 안 하면 화면을 켜둔 채 전이돼도 목록이 옛 상태로 남는다.
export function reflectLocationResponse(key: string, journeyId: number | undefined, appointmentId: number | undefined, d: any): void {
  if (!d) return;
  const isGroup = appointmentId != null;
  const status: JourneyStatus | undefined = isGroup ? d.participant_status : d.journey_status;
  // store는 AsyncStorage에 영속화되므로 헤드리스에서 갱신해도 다음에 앱을 열 때 최신값이 보인다.
  useRouteCandidatesStore.getState().setCandidates(key, d.candidates, d.no_candidates_reason, d.origin_name ?? null);
  if (!status) return;
  emitAlarmLocationUpdate(isGroup
    ? { appointmentId, status, departureAlarmTime: d.departure_alarm_time ?? null }
    : { journeyId, status, departureAlarmTime: d.departure_alarm_time ?? null });
  runnerBridge?.onLocationResponse(key, {
    status,
    preparationTime: d.preparation_time ?? 0,
    departureAlarmTime: d.departure_alarm_time,
  });
}

async function applyLocationResponse(
  key: string,
  journeyId: number | undefined,
  appointmentId: number | undefined,
  lat: number,
  lng: number,
  d: any,
  isStale: () => boolean,
): Promise<PollOutcome> {
  const isGroup = appointmentId != null;
  const label = trackingLabel(journeyId, appointmentId);
  const status: JourneyStatus | undefined = isGroup ? d.participant_status : d.journey_status;
  const nav = await getAlarmNavInfo(key);
  const alarmType: AlarmType = isGroup ? 'group' : nav?.isLastMode ? 'lastTransit' : 'personal';
  const interval: number | null | undefined = d.interval;

  dlog('POLLING', `[폴링] /location 응답 — ${label} status:${status} interval:${interval} which_station:${d.which_station} departure_alarm_time:${d.departure_alarm_time} no_candidates_reason:${d.no_candidates_reason} origin_name:${d.origin_name}`);
  if (d.candidates && d.candidates.length > 0) {
    dlog('POLLING', `[폴링] candidates — ${summarizeCandidatesForLog(d.candidates)}`);
  }
  reflectLocationResponse(key, journeyId, appointmentId, d);
  if (interval != null && interval !== (await getDesiredIntervalSec(key))) {
    // 서버가 매 MOVING 폴링마다 주기를 보내므로(60/15초) 값이 바뀔 때만 반영한다.
    dlog('POLLING', `[폴링] interval 갱신 — ${label} → ${interval}s`);
    await setDesiredInterval(key, interval);
  }
  sendDebugNotification(`GPS 호출 완료(${appStateLabel()})`, `${label} status:${status} interval: ${interval != null ? interval : '유지'}`).catch(() => {});

  // departure_alarm_time이 null이어도(NO_ROUTE 확정) 호출해야 이전에 예약된 로컬 알람이 취소된다.
  if (status === 'READY' || status === 'DEPARTING' || status === 'NEARDEST') {
    await syncStagedAlarms(key, alarmType, d.dest_name ?? nav?.destination, journeyId, appointmentId, d.preparation_time ?? 0, d.departure_alarm_time, nav?.destLat, nav?.destLng, nav?.transportMode, nav?.isLastMode, isStale);
  }
  if (isStale()) return 'busy';

  // 목적지 150m 안에서 지오펜스를 걸면 등록 즉시 울려 핑퐁한다 — DEPARTING·MOVING은 그 안에서 폴링으로 확인한다.
  const destLat = nav?.destLat;
  const destLng = nav?.destLng;
  const farEnough = destLat != null && destLng != null
    && isFarEnoughForDestGeofence({ latitude: lat, longitude: lng }, { latitude: destLat, longitude: destLng });

  switch (status) {
    case 'ARRIVED':
      dlog('POLLING', `[폴링] ARRIVED — ${label} 추적 종료`);
      await finishTracking(key, journeyId, appointmentId, 'arrived');
      return 'finished';
    case 'SCHEDULED':
      // 오늘 일정이 아니게 됐다(수정 등) — 새벽 5시 READY 전환 FCM이 다시 시작시킨다.
      dlog('POLLING', `[폴링] SCHEDULED — ${label} 추적 종료`);
      await finishTracking(key, journeyId, appointmentId, 'stopped');
      return 'finished';
    case 'NEARDEST':
      // READY 지오펜스가 남아 있을 수 있다(departing_transition 재확인 중 목적지 근처까지 온 경우 등).
      await exitReadyGeofenceMode(key).catch(() => {});
      await enterNearDestGeofenceMode(key, nav?.destLat, nav?.destLng, nav?.destination, isStale);
      await removeActiveId(journeyId, appointmentId);
      dlog('NEARDEST', `[폴링] ${label} 지오펜스로 전환`);
      return 'handedOff';
    case 'DEPARTING':
      await exitReadyGeofenceMode(key).catch(() => {});
      if (!farEnough) {
        dlog('DEPARTING', `[폴링] ${label} 폴링 유지(${destLat == null ? '목적지 좌표 없음' : '목적지 근처'})`);
        return 'keep';
      }
      // 이번 호출에 보낸 좌표를 앵커 근사치로 쓴다(근거는 enterDepartingGeofenceMode 주석).
      await enterDepartingGeofenceMode(key, lat, lng, destLat, destLng, isStale);
      await removeActiveId(journeyId, appointmentId);
      dlog('DEPARTING', `[폴링] ${label} 지오펜스로 전환 — 앵커(${lat.toFixed(6)}, ${lng.toFixed(6)})`);
      return 'handedOff';
    case 'READY':
      // 목적지를 지나쳐 NEARDEST에서 돌아온 경우의 도착 확인 알림 정리
      await exitNearDestGeofenceMode(key).catch(() => {});
      await enterReadyGeofenceMode(key, lat, lng, nav?.destLat, nav?.destLng, d.departure_alarm_time != null, isStale);
      await removeActiveId(journeyId, appointmentId);
      dlog('READY', `[폴링] ${label} 지오펜스로 전환 — 앵커(${lat.toFixed(6)}, ${lng.toFixed(6)})`);
      return 'handedOff';
    case 'MOVING': {
      await cancelStagedAlarms(key).catch(() => {});
      if (isGroup) {
        // 그룹은 대시보드 진행률용으로 폴링을 유지하고, 지오펜스는 빠른 도착 감지용 보조다.
        if (farEnough) await enterMovingGeofenceMode(key, destLat, destLng, isStale);
        dlog('POLLING', `[폴링] MOVING — ${label} 폴링 유지${farEnough ? ', 보조 지오펜스 확인/등록' : '(목적지 근처라 보조 지오펜스 생략)'}`);
        return 'keep';
      }
      // 개인/막차는 MOVING도 목적지 100m ENTER 지오펜스만으로 도착을 감지한다.
      if (farEnough) {
        await enterMovingGeofenceMode(key, destLat, destLng, isStale);
        await removeActiveId(journeyId, appointmentId);
        dlog('MOVING', `[폴링] ${label} 지오펜스로 전환`);
        return 'handedOff';
      }
      dlog('POLLING', `[폴링] MOVING — ${label} 폴링 유지(${destLat == null ? '목적지 좌표 없음' : '목적지 근처'})`);
      return 'keep';
    }
    default:
      return 'keep';
  }
}

async function handlePollFailure(key: string, journeyId: number | undefined, appointmentId: number | undefined, label: string, e: any): Promise<PollOutcome> {
  // 세션 만료는 알람 삭제가 아니다 — 알람 데이터는 건드리지 않고 정리는 세션 만료 처리에 맡긴다.
  if (e instanceof SessionExpiredError) {
    dlog('POLLING', `[폴링] ${label} 세션 만료 — 추적 중단`);
    return 'sessionExpired';
  }
  const status = e?.status as number | undefined;
  if (isPermanentLocationFailure(e)) {
    dlog('POLLING', `[폴링] ${label} 서버 거부(${status}, code:${e?.code}) — 추적 종료`);
    await stopTrackingOnPermanentFailure(key, journeyId, appointmentId, e);
    return 'finished';
  }
  // "항상 허용"이 아니면 재시도하지 않는다(이 서비스는 항상 허용 없이 성립하지 않음). 추적 목록에선 빼지 않아
  // 권한이 돌아오면 다시 시도된다.
  if ((await getLocationAlwaysStatus()) !== 'granted') {
    dlog('POLLING', `[폴링] ${label} 위치 권한이 "항상 허용"이 아님 — 일시정지`);
    return 'paused';
  }
  // 권한은 정상인데 지오펜스 등록만 실패한 드문 경우 — 권한 문제가 아니라 빠른 재시도 없이 정상 간격 유지.
  if (e?.isGeofenceRegistrationError) {
    dlog('POLLING', `[폴링] ${label} 지오펜스 등록 실패(권한은 정상) — 정상 간격으로 폴링 유지 error:${e?.message}`);
    return 'keep';
  }
  dlog('POLLING', `[폴링] ${label} 호출 실패(status:${status}) — 빠른 재시도 error:${e?.message ?? e}`);
  await markFailureStarted(key);
  return 'keep';
}

// 구독의 첫 위치는 timeInterval 뒤에야 올 수 있어, 알람 시작·수동 재확인처럼 지금 바로 계산해야 할 때
// 직접 1회 측정해 호출한다. 결과가 "폴링 유지"면 추적 목록에 넣어 이후는 구독이 이어받는다.
// 측정·호출이 수 초 걸리므로, isCancelled가 참이 되면(그 사이 알람 중지) 아무것도 되살리지 않는다.
export async function pollOnceNow(key: string, reason: string, isCancelled: () => boolean = () => false): Promise<void> {
  const { journeyId, appointmentId } = parseTrackingKey(key);
  if (journeyId == null && appointmentId == null) return;
  dlog('POLLING', `[즉시 폴링] key:${key} 사유:${reason} (${appStateLabel()})`);
  let coords: { latitude: number; longitude: number };
  try {
    coords = await getAccurateCurrentPosition('즉시 폴링');
  } catch (e: any) {
    const permission = await getLocationAlwaysStatus();
    if (permission !== 'granted') {
      dlog('POLLING', `[즉시 폴링] key:${key} GPS 실패 + 위치 권한 "항상 허용" 아님(${permission}) — 중단`);
      return;
    }
    if (isCancelled()) {
      dlog('POLLING', `[즉시 폴링] key:${key} 그 사이 알람 중지 — 중단`);
      return;
    }
    dlog('POLLING', `[즉시 폴링] key:${key} GPS 실패 — 구독이 빠른 재시도로 이어받음 error:${e?.message ?? e}`);
    await addActiveId(journeyId, appointmentId);
    await markFailureStarted(key);
    await syncTrackingResources().catch(() => {});
    return;
  }
  if (isCancelled()) {
    dlog('POLLING', `[즉시 폴링] key:${key} 위치 측정 중 알람 중지 — 호출하지 않음`);
    return;
  }
  const outcome = await pollKey(key, coords.latitude, coords.longitude, true);
  dlog('POLLING', `[즉시 폴링] key:${key} 결과:${outcome}`);
  // busy: 다른 호출이 이번 응답을 대체해 버렸다 — 구독의 다음 틱이 이어받게 한다.
  if (!isCancelled() && (outcome === 'keep' || outcome === 'busy')) await addActiveId(journeyId, appointmentId);
  await syncTrackingResources().catch(() => {});
}

// 지오펜스가 실패했거나(markFailure) 목적지 경계처럼 지오펜스를 다시 걸 수 없을 때 이 key를 폴링으로 넘긴다.
// 바로 호출하지 않고 구독에 맡긴다 — 실패 직후 즉시 재시도는 같은 결과일 가능성이 높고, 실패면 처음 3분은
// 빠른 주기로 구독이 재시도한다.
export async function resumeKeyPolling(journeyId?: number, appointmentId?: number, markFailure = true, isStale: () => boolean = () => false): Promise<void> {
  const key = journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  await addActiveId(journeyId, appointmentId, isStale);
  if (isStale()) return;
  if (markFailure) await markFailureStarted(key);
  dlog('POLLING', `key:${key} 폴링으로 전환${markFailure ? '(실패 폴백, 빠른 재시도)' : ''} (${appStateLabel()})`);
  await startGpsPolling().catch((e) => {
    dlog('POLLING', `key:${key} 폴링 구독 시작 실패: ${e?.message ?? e}`);
  });
}

let _taskRunning = false;

TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  const ts = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  dlog('POLLING', `[BackgroundLocation] 태스크 발화 @ ${ts} (${appStateLabel()})`);
  if (error) {
    dlog('POLLING', `[BackgroundLocation] 에러: ${JSON.stringify(error)}`);
    return;
  }
  if (_taskRunning) {
    dlog('POLLING', '[BackgroundLocation] 이전 태스크 실행 중 — skip');
    return;
  }
  _taskRunning = true;
  try {
    // init() 완료 전이면 이전 세션 데이터가 남아있을 수 있으므로 skip
    const sessionReady = await AsyncStorage.getItem(SESSION_READY_KEY);
    if (sessionReady !== '1') {
      dlog('POLLING', '[BackgroundLocation] 세션 미준비 — init() 완료 전 skip');
      return;
    }
    const { locations } = data as { locations: Location.LocationObject[] };
    const loc = locations?.[0];
    if (!loc) {
      dlog('POLLING', '[BackgroundLocation] 위치 데이터 없음 — skip');
      return;
    }
    const { latitude: lat, longitude: lng } = loc.coords;
    const keys = await getActiveKeys();
    dlog('POLLING', `[BackgroundLocation] GPS (${lat.toFixed(5)}, ${lng.toFixed(5)}) 폴링 대상:${keys}`);

    const now = Date.now();
    await Promise.all(keys.map(async (key) => {
      const [failureStartedAt, desiredSec, lastCall] = await Promise.all([
        getFailureStartedAt(key),
        getDesiredIntervalSec(key),
        getLastCallTime(key),
      ]);
      const intervalMs = resolveRetryIntervalSec(desiredSec, failureStartedAt, now) * 1000;
      const elapsed = now - lastCall;
      if (elapsed < intervalMs * INTERVAL_GATE_RATIO) {
        dlog('POLLING', `[BackgroundLocation] key:${key} interval 미달 (${Math.round(elapsed / 1000)}s / ${Math.round(intervalMs / 1000)}s) — skip`);
        return;
      }
      const outcome = await pollKey(key, lat, lng);
      dlog('POLLING', `[BackgroundLocation] key:${key} 결과:${outcome}`);
    }));

    // 폴링 대상이 소진됐으면 구독을 끄고, 실패 재시도 구간이 시작·종료됐으면 구독 주기를 다시 맞춘다.
    await syncTrackingResources();
  } finally {
    _taskRunning = false;
  }
});
