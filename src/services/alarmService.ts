import { useLocationPermissionStore } from '@/src/store/locationPermissionStore';
import { getLocationAlwaysStatus } from '@/src/utils/permissions';
import type { DefinitionDetail, JourneyStatus, RouteCandidate } from '@/src/api/journeys';
import { createJourneysApi } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { createAlarmsApi, AlarmItem } from '@/src/api/alarms';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { useCalendarStore } from '@/src/store/calendarStore';
import { syncAlarmListWithServer } from '@/src/services/alarmEvents';
import {
  syncStagedAlarms,
  cancelStagedAlarms,
  cancelAllStagedAlarms,
  getStagedAlarmKeys,
  AlarmType,
} from '@/src/utils/notifications';
import {
  startAlarmForegroundService,
  stopBackgroundLocationUpdates,
  stopGpsPolling,
  saveAlarmNavInfo,
  removeAlarmNavInfo,
  removeParkedDefinition,
  parkAlarmDefinition,
  pruneOrphanNavEntries,
  getAllAlarmNavInfo,
  abandonTracking,
  clearAlarmNavInfo,
  clearLastCallTimes,
  hasAnyTrackedAlarm,
  hasAlarmNavInfo,
  findTrackedJourneyIds,
  isRepeatingJourney,
  addActiveId,
  removeActiveId,
  clearActiveIds,
  maybeSyncGpsPolling,
  isKeyActivelyTracked,
  pollOnceNow,
  invalidatePollSession,
  invalidateAllPollSessions,
  resetPollingState,
  setAlarmRunnerBridge,
} from '@/src/tasks/backgroundLocationTask';
import { exitDepartingGeofenceMode, reconcileDepartingGeofences, reregisterDepartingGeofences } from '@/src/tasks/departingGeofenceTask';
import { exitMovingGeofenceMode, reconcileMovingGeofences, reregisterMovingGeofences } from '@/src/tasks/movingGeofenceTask';
import { exitReadyGeofenceMode, reconcileReadyGeofences, reregisterReadyGeofences } from '@/src/tasks/readyGeofenceTask';
import { dlog } from '@/src/utils/deviceLogger';
import { findGoneAlarmKeys } from '@/src/utils/navInfoParking';
import type { KakaoMapTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';

// stop() 직후 이 시간 안에는 startReadyAlarms()의 재조정 로직이 재시작을 시도해도 건너뛴다 —
// 서버가 상태 변경을 반영하는 데 걸리는 시간보다 넉넉하게 잡음(AlarmManager.wasRecentlyStopped() 참고).
const RECENTLY_STOPPED_WINDOW_MS = 15000;

const TRACKABLE_STATUSES: JourneyStatus[] = ['READY', 'DEPARTING', 'MOVING'];

interface AlarmTarget {
  alarmType: AlarmType;
  destination: string;
  journeyId?: number;
  // 개인/막차 전용 — 규칙 ID. 반복 알람의 파킹 마커 키이자 "같은 규칙의 어제 회차" 판별 기준.
  definitionId?: number;
  appointmentId?: number;
  destLat?: number;
  destLng?: number;
  // 카카오맵 딥링크 by= 값 — DRIVING/TRANSIT 공통 지원(단일 딥링크 설계,
  // docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고)
  transportMode?: KakaoMapTransportMode;
  // lastTransit 타입 전용 — 3·4단계 알람 문구 분기용(버그30, 항상 true로 전달됨)
  isLastMode?: boolean;
  // 개인/막차(Journey) 전용 — 반복 요일 비트마스크(0/undefined면 반복 없음). 그룹은 항상
  // undefined. ARRIVED 도달 시 nav info를 파킹할지 판단하는 근거(버그45).
  repeatDays?: number;
}

// 알람 하나의 세션(목적지 정보·알람 스위치·단계 알람 재등록용 최근 값)을 들고 있는 객체 — 폴링 자체는
// backgroundLocationTask.ts의 네이티브 구독이 포그라운드/백그라운드 구분 없이 전담한다.
class AlarmRunner {
  private target: AlarmTarget | null = null;
  lastPreparationTime = 0;
  lastDepartureAlarmTime: string | null | undefined = undefined;
  // 마지막으로 본 /location 응답 상태. 지오펜스 태스크가 처리한 전이는 반영되지 않는다.
  status: JourneyStatus = 'SCHEDULED';
  private onFinish?: () => void;

  setOnFinish(cb: () => void): void {
    this.onFinish = cb;
  }

  async start(target: AlarmTarget): Promise<void> {
    const id = target.journeyId ?? `apt${target.appointmentId}`;
    dlog('FOREGROUND', `[alarmService.start] 시작 — type:${target.alarmType} id:${id} dest:${target.destination} repeatDays:${target.repeatDays ?? 0}`);
    this.target = target;
    this.status = 'SCHEDULED';
    this.lastPreparationTime = 0;
    this.lastDepartureAlarmTime = undefined;
    const navKey = this.currentKey();
    if (!navKey) return;
    // 아래 await 사이에 stop()되면 이어서 진행하지 않는다
    const stopped = () => this.target !== target;
    // 폴링·지오펜스 태스크가 읽어가므로 첫 호출 전에 기록을 끝낸다.
    await saveAlarmNavInfo(navKey, {
      destLat: target.destLat,
      destLng: target.destLng,
      destination: target.destination,
      transportMode: target.transportMode,
      isLastMode: target.isLastMode,
      repeatDays: target.repeatDays,
      definitionId: target.definitionId,
    });
    // 같은 key로 여정이 재시작될 때 이전 세션의 미처리 지오펜스가 남아있을 수 있어 방어적으로 정리
    await exitDepartingGeofenceMode(navKey).catch(() => {});
    await exitMovingGeofenceMode(navKey).catch(() => {});
    await exitReadyGeofenceMode(navKey).catch(() => {});
    if (stopped()) return;
    await resetPollingState(navKey);

    // OS 권한 팝업은 여기서 띄우지 않는다("항상 허용" 선택지가 없음) — 알람 생성 시점에 이미
    // checkCoreAlarmPermissions()가 유도하므로 상태만 확인하고, 부족하면 상단 배지(버그23)가 안내한다.
    const status = await getLocationAlwaysStatus();
    if (status !== 'granted') {
      dlog('FOREGROUND', `[alarmService.start] 위치 권한이 "항상 허용"이 아님(${status}) — 폴링 시작 불가`);
      return;
    }
    if (stopped()) return;
    dlog('FOREGROUND', `[alarmService.start] 완료 — id:${id} 첫 위치 즉시 호출`);
    await pollOnceNow(navKey, 'start', stopped);
  }

  // preserveNavInfo=true면 nav info는 호출부가 처리한다(도착 정리의 파킹 판단, 버그45)
  stop(preserveNavInfo = false): void {
    if (this.target) {
      const id = this.target.journeyId ?? `apt${this.target.appointmentId}`;
      dlog('FOREGROUND', `[alarmService.stop] 종료 — type:${this.target.alarmType} id:${id} 마지막상태:${this.status} preserveNavInfo:${preserveNavInfo}`);
    }
    this.cancelRemainingStages();
    const navKey = this.currentKey();
    if (navKey) {
      invalidatePollSession(navKey);
      if (preserveNavInfo) {
        dlog('FOREGROUND', `[alarmService.stop] nav info 유지(preserveNavInfo=true) key:${navKey}`);
      } else {
        removeAlarmNavInfo(navKey).catch(() => {});
      }
      exitDepartingGeofenceMode(navKey).catch(() => {});
      exitMovingGeofenceMode(navKey).catch(() => {});
      exitReadyGeofenceMode(navKey).catch(() => {});
    }
    this.target = null;
    const cb = this.onFinish;
    this.onFinish = undefined;
    cb?.();
  }

  currentKey(): string | null {
    const journeyId = this.target?.journeyId;
    const appointmentId = this.target?.appointmentId;
    return journeyId != null ? `j_${journeyId}` : appointmentId != null ? `a_${appointmentId}` : null;
  }

  getDefinitionId(): number | undefined {
    return this.target?.definitionId;
  }

  cancelRemainingStages(): void {
    const key = this.currentKey();
    if (key) cancelStagedAlarms(key).catch(() => {});
  }

  // departureAlarmTime을 기준으로 단계별 알람을 동기화(변경 없으면 내부에서 스킵).
  async syncStages(preparationTime: number, departureAlarmTime: string | null | undefined): Promise<void> {
    const key = this.currentKey();
    if (!key || !this.target) return;
    await syncStagedAlarms(key, this.target.alarmType, this.target.destination, this.target.journeyId, this.target.appointmentId, preparationTime, departureAlarmTime, this.target.destLat, this.target.destLng, this.target.transportMode, this.target.isLastMode);
  }

  // 지오펜스 전담 구간이어도 지금 위치로 서버 상태를 다시 확인해야 할 때(FCM 재확인, 후보 카드 탭, 권한 복구).
  pollNow(reason: string): Promise<void> {
    const key = this.currentKey();
    const target = this.target;
    return key ? pollOnceNow(key, reason, () => this.target !== target) : Promise.resolve();
  }

  // 폴링 응답(포그라운드/백그라운드 공통)을 반영 — 후보 카드 탭·알람 스위치 ON이 재폴링 없이 단계별 알람을
  // 다시 등록할 때 이 값을 쓴다.
  applyLocationResponse(res: { status: JourneyStatus; preparationTime: number; departureAlarmTime?: string | null }): void {
    this.status = res.status;
    if (res.status === 'READY' || res.status === 'DEPARTING') {
      this.lastPreparationTime = res.preparationTime;
      if (res.departureAlarmTime) this.lastDepartureAlarmTime = res.departureAlarmTime;
    }
  }
}

class AlarmManager {
  private runners = new Map<string, AlarmRunner>();
  // 권한이 off→on으로 "복구되는 순간"을 감지하기 위한 플래그(checkLocationPermission() 참고).
  private permissionWasOff = false;
  // key별 진행 중인 시작. 중지하면 지워 곧바로 다시 켤 수 있고, 옛 시작은 자기 항목만 정리한다.
  private starting = new Map<string, symbol>();
  // stop() 직후 짧은 시간 안에 _layout.tsx의 startReadyAlarms()(포그라운드 복귀 시 서버 재조회 →
  // "안 돌고 있는데 아직 활성 상태면 재시작") 재조정 로직과 경쟁하는 문제 방지용 — 먼저 나간 목록 조회가
  // 옛 상태를 읽어와서 방금 끝낸 알람을 도로 살려버릴 수 있다. key별 마지막 stop() 시각만 기록.
  private recentlyStoppedAt = new Map<string, number>();
  // 규칙 ID별 가장 최근 켜기 요청. 응답을 기다리는 동안 끄거나 삭제하면 지워져 뒤늦게 시작하지 않는다.
  private pendingResumes = new Map<number, symbol>();

  private key(journeyId?: number, appointmentId?: number): string {
    return journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  }

  async start(target: AlarmTarget): Promise<void> {
    const k = this.key(target.journeyId, target.appointmentId);
    dlog('FOREGROUND', `[AlarmManager.start] 진입 — key:${k} type:${target.alarmType}`);
    if (this.starting.has(k)) {
      dlog('FOREGROUND', `[AlarmManager.start] 이미 시작 중 — key:${k} skip`);
      return;
    }
    const request = Symbol();
    this.starting.set(k, request);
    try {
      this.stopSiblingRunners(k, target.definitionId);
      if (this.runners.has(k)) {
        dlog('FOREGROUND', `[AlarmManager.start] 기존 runner 교체 — key:${k}`);
        const old = this.runners.get(k)!;
        old.setOnFinish(() => {});
        old.stop();
        this.runners.delete(k);
      }
      const runner = new AlarmRunner();
      runner.setOnFinish(() => {
        this.runners.delete(k);
        dlog('FOREGROUND', `[AlarmManager] runner 제거 — key:${k} 남은 runners:${this.runners.size}`);
        // removeActiveId()가 AsyncStorage에 반영된 뒤에 폴링 필요 여부를 재판단해야 하므로
        // await로 순서를 보장한다 — fire-and-forget이면, 남은 runner가 전부 지오펜스 감시 중일 때
        // 알람 삭제 후에도 GPS 폴링이 계속 돈다.
        (async () => {
          await removeActiveId(target.journeyId, target.appointmentId);
          await this.reconcileGpsAfterRunnerGone(`key:${k} onFinish`);
        })().catch(() => {});
      });
      this.runners.set(k, runner);
      // 폴링 구독이 "추적할 게 있는지" 판단하는 근거라 runner 등록과 동시에 기록한다. await하지 않는다 —
      // 콜드 스타트 직후 이 await가 영영 안 풀려 알람 시작 자체가 멈춘 실기기 사례가 있었다. 첫 호출
      // (pollOnceNow)은 추적 목록을 보지 않으므로 이 저장을 기다릴 필요가 없다.
      addActiveId(target.journeyId, target.appointmentId)
        .then(() => dlog('FOREGROUND', `[AlarmManager.start] addActiveId 완료 — key:${k}`))
        .catch((e) => dlog('FOREGROUND', `[AlarmManager.start] addActiveId 실패 — key:${k} error:${e}`));
      dlog('FOREGROUND', `[AlarmManager.start] runners 등록 — key:${k} 총:${this.runners.size}개`);
      await runner.start(target);
      dlog('FOREGROUND', `[AlarmManager.start] runner.start() 완료 — key:${k}`);
      // 대부분의 호출부가 start() 뒤에 FGS/구독 동기화를 따로 안 부르므로 여기서 한다.
      await this.syncForegroundService();
    } finally {
      if (this.starting.get(k) === request) this.starting.delete(k);
    }
  }

  // 삭제·스위치 OFF·SCHEDULED 복귀처럼 추적을 버릴 때 부른다. 도착은 completeArrival()이 처리한다.
  stop(journeyId?: number, appointmentId?: number): void {
    const k = this.key(journeyId, appointmentId);
    dlog('FOREGROUND', `[AlarmManager.stop] 요청 — key:${k} 현재runners:${this.runners.size}`);
    this.starting.delete(k);
    // 러너가 없어도(지오펜스 태스크만 처리 중) 진행 중인 응답 적용을 무효화한다
    invalidatePollSession(k);
    const runner = this.runners.get(k);
    if (runner) {
      // runner.stop()이 내부적으로 onFinish를 호출하고, 거기서 이미 hasActivePolling() 기준으로
      // FGS 필요 여부를 재점검한다 — 여기서 같은 체크를 또 하면 stopBackgroundLocationUpdates가
      // 중복 호출된다(실기기에서 실제로 관측됨).
      runner.stop();
      this.runners.delete(k);
    } else {
      // 러너가 이미 없는 key — 반복 여정이 ARRIVED로 파킹돼 다음 회차를 기다리는 중일 수
      // 있다(버그45). 이 상태에서 명시적으로(삭제/비활성화 의도로) stop()이 호출됐다는 건
      // "파킹 취소" 의도이므로, onFinish가 못 하는 nav info/지오펜스 정리를 여기서 직접 해준다 —
      // 안 하면 nav info가 영구히 안 지워져 FGS가 계속 켜진 채 남는다.
      (async () => {
        // 애초에 이 key가 한 번도 시작된 적 없으면(예: SCHEDULED 상태에서 토글 OFF) 지울 것도
        // 없다 — 지오펜스 해제/cancelStagedAlarms/FGS·GPS 재확인을 매번 도는 낭비를 막는다.
        if (!(await hasAlarmNavInfo(k))) {
          dlog('FOREGROUND', `[AlarmManager.stop] 러너 없음, 추적된 적도 없는 key — key:${k} 정리 생략`);
          return;
        }
        dlog('FOREGROUND', `[AlarmManager.stop] 러너 없음(파킹 상태로 추정) — key:${k} nav info/지오펜스 방어적 정리`);
        removeAlarmNavInfo(k).catch(() => {});
        exitDepartingGeofenceMode(k).catch(() => {});
        exitMovingGeofenceMode(k).catch(() => {});
        exitReadyGeofenceMode(k).catch(() => {});
        cancelStagedAlarms(k).catch(() => {});
        await removeActiveId(journeyId, appointmentId);
        await this.reconcileGpsAfterRunnerGone(`[AlarmManager.stop] 파킹 정리 후 — key:${k}`);
      })().catch(() => {});
    }
    this.markStopped(k);
  }

  private markStopped(k: string): void {
    this.recentlyStoppedAt.set(k, Date.now());
    setTimeout(() => this.recentlyStoppedAt.delete(k), RECENTLY_STOPPED_WINDOW_MS);
  }

  // 같은 규칙의 어제 회차 러너가 아직 남아 있으면 정리한다(회차 ID가 매일 바뀌는 모델 대비) — 오늘 회차가
  // 시작되는 시점에 어제 키의 폴링·지오펜스·nav info를 남겨 두면 추적 대상이 둘로 갈라진다.
  private stopSiblingRunners(newKey: string, definitionId?: number): void {
    if (definitionId == null) return;
    this.runners.forEach((runner, key) => {
      if (key === newKey || runner.getDefinitionId() !== definitionId) return;
      dlog('FOREGROUND', `[AlarmManager.start] 같은 규칙(definitionId:${definitionId})의 이전 회차 러너 정리 — key:${key}`);
      runner.setOnFinish(() => {});
      runner.stop();
      this.runners.delete(key);
      this.starting.delete(key);
      removeActiveId(Number(key.slice(2)), undefined).catch(() => {});
    });
  }

  // 알람 관리(삭제·OFF) 지점 전용. 반복 알람이 ARRIVED로 파킹돼 있으면(회차 러너가 없음) 규칙 마커를 지우고,
  // 남은 알람이 없으면 FGS까지 내린다. journeyId가 있으면 그 회차 추적도 함께 멈춘다.
  stopDefinition(definitionId: number | undefined, journeyId?: number): void {
    if (journeyId != null) this.stop(journeyId);
    if (definitionId == null) return;
    this.pendingResumes.delete(definitionId);
    // 목록이 새 회차가 생기기 전에 로드됐다면 journeyId가 비어 있을 수 있어 규칙 ID로도 러너를 찾아 멈춘다
    const siblingJourneyIds = [...this.runners.entries()]
      .filter(([key, runner]) => key.startsWith('j_') && runner.getDefinitionId() === definitionId)
      .map(([key]) => Number(key.slice(2)));
    siblingJourneyIds.forEach((id) => { if (id !== journeyId) this.stop(id); });
    (async () => {
      const handled = [journeyId, ...siblingJourneyIds];
      // stop()이 nav info를 읽은 뒤에 아래 마커 제거가 지우도록 순서를 지킨다
      (await findTrackedJourneyIds(definitionId)).filter((id) => !handled.includes(id)).forEach((id) => this.stop(id));
      const removed = await removeParkedDefinition(definitionId);
      dlog('FOREGROUND', `[AlarmManager.stopDefinition] definitionId:${definitionId} journeyId:${journeyId ?? '없음'} 마커제거:${removed}`);
      if (removed) await this.reconcileGpsAfterRunnerGone(`[AlarmManager.stopDefinition] 파킹 마커 제거 후 — definitionId:${definitionId}`);
    })().catch(() => {});
  }

  // 개인·막차 스위치의 서버 저장과 추적 시작·중지. 저장에 실패하면 false이고 화면이 스위치를 되돌린다.
  async toggleDefinition(definitionId: number, journeyId: number | undefined, enabled: boolean): Promise<boolean> {
    const saved = createJourneysApi().toggleActive(definitionId, enabled);
    let tracking = Promise.resolve();
    if (enabled) tracking = this.resumeDefinition(definitionId, saved);
    else this.stopDefinition(definitionId, journeyId);
    try {
      await saved;
      return true;
    } catch (e: any) {
      dlog('FOREGROUND', `[AlarmManager.toggleDefinition] 저장 실패 — definitionId:${definitionId} enabled:${enabled} reason:${e?.message ?? e}`);
      // 서버는 아직 ON이라 멈춘 추적을 되살린다
      if (!enabled) await this.resumeDefinition(definitionId, Promise.resolve());
      return false;
    } finally {
      await tracking;
      useCalendarStore.getState().bumpAlarmVersion();
    }
  }

  // 알람 스위치를 켤 때 호출한다. 목록을 연 뒤 새벽 5시가 지나면 카드의 회차 ID는 어제 것이라,
  // 저장이 끝난 뒤 서버의 오늘 회차를 읽어 추적을 시작한다.
  async resumeDefinition(definitionId: number, saved: Promise<unknown>): Promise<void> {
    const request = Symbol();
    this.pendingResumes.set(definitionId, request);
    try {
      await saved;
      const { data } = await createJourneysApi().getDefinition(definitionId);
      if (this.pendingResumes.get(definitionId) !== request) return;
      this.pendingResumes.delete(definitionId);
      const today = data.today;
      if (!data.is_active || !today || !TRACKABLE_STATUSES.includes(today.journey_status)) {
        dlog('FOREGROUND', `[AlarmManager.resumeDefinition] 추적할 회차 없음 — definitionId:${definitionId} status:${today?.journey_status ?? '없음'}`);
        await this.applyParking(data);
        return;
      }
      const isLastMode = data.journey_type === 'LAST_TRANSIT';
      dlog('FOREGROUND', `[AlarmManager.resumeDefinition] 시작 — definitionId:${definitionId} journeyId:${today.journey_id}`);
      await this.start({ alarmType: isLastMode ? 'lastTransit' : 'personal', destination: data.dest_name, journeyId: today.journey_id, definitionId, destLat: data.dest_lat, destLng: data.dest_lng, transportMode: toTransportMode(data.transport_type === 'DRIVING'), isLastMode, repeatDays: data.repeat_days });
    } catch (e: any) {
      dlog('FOREGROUND', `[AlarmManager.resumeDefinition] 실패 — definitionId:${definitionId} reason:${e?.message ?? e}`);
    }
  }

  // 저장 뒤 바로 추적을 시작하지 않을 때 호출한다 — 서버의 규칙 상태에 맞춰 파킹 마커를 만들거나 지운다.
  async syncParkedDefinition(definitionId: number): Promise<void> {
    const request = Symbol();
    this.pendingResumes.set(definitionId, request);
    try {
      const { data } = await createJourneysApi().getDefinition(definitionId);
      if (this.pendingResumes.get(definitionId) !== request) return;
      this.pendingResumes.delete(definitionId);
      await this.applyParking(data);
    } catch (e: any) {
      dlog('FOREGROUND', `[AlarmManager.syncParkedDefinition] 실패 — definitionId:${definitionId} reason:${e?.message ?? e}`);
    }
  }

  // 추적할 회차가 없는 반복 알람은 파킹 마커가 있어야 FGS가 유지돼 다음 회차를 백그라운드에서 시작할 수 있다(버그45).
  private async applyParking(data: DefinitionDetail): Promise<void> {
    const { definition_id: definitionId, today } = data;
    if (!data.is_active || !isRepeatingJourney(data.repeat_days)) {
      if (await removeParkedDefinition(definitionId)) await this.reconcileGpsAfterRunnerGone(`[AlarmManager.applyParking] 파킹 마커 제거 후 — definitionId:${definitionId}`);
      return;
    }
    if (today && today.journey_status !== 'ARRIVED') return;
    const isLastMode = data.journey_type === 'LAST_TRANSIT';
    dlog('FOREGROUND', `[AlarmManager.applyParking] 다음 회차 대기 — definitionId:${definitionId} status:${today?.journey_status ?? '회차 없음'}`);
    await parkAlarmDefinition(definitionId, { destLat: data.dest_lat, destLng: data.dest_lng, destination: data.dest_name, transportMode: toTransportMode(data.transport_type === 'DRIVING'), isLastMode, repeatDays: data.repeat_days });
    await this.syncForegroundService();
  }

  // runner가 방금 사라진(onFinish) 또는 애초에 없었던(stop()의 파킹 방어 분기) 시점에 공통으로
  // 쓰는 GPS/FGS 재확인 로직 — 두 호출부가 독립적으로 이 3단계 판단을 복제해 관리하면 정책이
  // 바뀔 때(버그45가 정확히 이 케이스였다) 한쪽만 고치고 다른 쪽을 놓칠 위험이 있어 한 곳으로
  // 모았다.
  private async reconcileGpsAfterRunnerGone(logPrefix: string): Promise<void> {
    if (this.hasActivePolling()) {
      // 남은 runner가 전부 지오펜스 감시 중이면 GPS 폴링은 이제 필요 없을 수 있음 —
      // ACTIVE_JOURNEYS_KEY/ACTIVE_APPOINTMENTS_KEY 기준으로 다시 확인(FGS는 안 건드림)
      dlog('FOREGROUND', `${logPrefix} — runners:${this.runners.size}(남은 알람 있음) → FGS 유지, GPS 폴링만 재확인`);
      await maybeSyncGpsPolling();
    } else if (await hasAnyTrackedAlarm()) {
      // runners는 0이지만 ALARM_NAV_INFO_KEY엔 엔트리가 남아있음 — 반복 여정이 ARRIVED로
      // 파킹돼 다음 회차를 기다리는 중(버그45). GPS만 끄고 FGS는 유지 — 백그라운드 상태로
      // 다음 회차 진입 시점을 맞으면 FGS를 다시 못 켜기 때문에 여기서 미리 지켜야 한다.
      dlog('FOREGROUND', `${logPrefix} — runners:0이지만 파킹된 알람 존재(버그45) → FGS 유지, GPS만 중단`);
      await stopGpsPolling();
    } else {
      dlog('FOREGROUND', `${logPrefix} — runners:0(남은 알람 없음) → FGS 종료 시도`);
      await stopBackgroundLocationUpdates();
    }
  }

  // _layout.tsx의 startReadyAlarms()가 재시작 여부를 판단하기 직전에 호출 — 방금(수 초 이내)
  // stop()된 key라면, 서버가 아직 옛 상태를 돌려주고 있을 뿐이라고 보고 재시작을
  // 건너뛰게 한다.
  wasRecentlyStopped(journeyId?: number, appointmentId?: number): boolean {
    const k = this.key(journeyId, appointmentId);
    return this.recentlyStoppedAt.has(k);
  }

  // 후보 카드 탭(새 선택 즉시 반영), departing_transition FCM(READY 지오펜스 구간의 DEPARTING 재확인)처럼
  // 다음 폴링/지오펜스 트리거를 기다리지 않고 지금 서버 상태를 다시 확인해야 할 때. 추적 중인 알람만 대상이다.
  pollNow(journeyId?: number, appointmentId?: number, reason = 'pollNow'): void {
    const k = this.key(journeyId, appointmentId);
    const runner = this.runners.get(k);
    if (runner) {
      dlog('FOREGROUND', `[AlarmManager.pollNow] 즉시 재폴링 — key:${k} 사유:${reason}`);
      runner.pollNow(reason).catch(() => {});
    } else {
      dlog('FOREGROUND', `[AlarmManager.pollNow] 러너 없음 — key:${k}(지오펜스 감시 구간 종료 또는 이미 정리됨)`);
    }
  }

  noteLocationResponse(key: string, res: Parameters<AlarmRunner['applyLocationResponse']>[0]): void {
    this.runners.get(key)?.applyLocationResponse(res);
  }

  // 후보 알림 카드 탭 → journeysApi.selectPriority()/appointmentsApi.selectParticipantPriority()
  // 성공 직후 호출용(journeyId/appointmentId 중 하나만 넘기면 됨, this.key()와 동일한 관례).
  // 서버 재계산(재폴링) 없이 이미 화면에 보여주고 있던 값으로 즉시 단계별 알람을 재등록한다.
  // 러너가 이미 없으면(예: ARRIVED로 종료됨) 조용히 no-op.
  applyPrioritySelection(journeyId: number | undefined, appointmentId: number | undefined, departureAlarmTime: string): void {
    const k = this.key(journeyId, appointmentId);
    const runner = this.runners.get(k);
    if (!runner) {
      dlog('FOREGROUND', `[AlarmManager.applyPrioritySelection] 러너 없음 — key:${k}`);
      return;
    }
    // 러너가 이번 세션에서 실제 폴링에 한 번도 성공 못 했으면 status가 start()의 초기값
    // 'SCHEDULED' 그대로다 — 이 상태에서는 lastPreparationTime도 아직 진짜 값이 아니라
    // start()가 넣어둔 기본값 0이라(콜드스타트 직후, 서버에서 복원한 후보
    // 카드를 첫 폴링이 끝나기 전에 곧바로 탭하면 재현됨), 그대로
    // syncStages를 돌리면 준비시간 0분으로 잘못 예약된다. 서버엔 이미 selectPriority가
    // departureAlarmTime을 반영했으니, 로컬 재등록은 다음 실제 폴링(곧 온다)에 맡기고
    // 여기서는 건너뛴다.
    if (runner.status === 'SCHEDULED') {
      dlog('FOREGROUND', `[AlarmManager.applyPrioritySelection] 러너가 아직 실제 폴링 전(status=SCHEDULED) — 로컬 재등록 스킵, key:${k}`);
      return;
    }
    runner.lastDepartureAlarmTime = departureAlarmTime;
    dlog('FOREGROUND', `[AlarmManager.applyPrioritySelection] 즉시 단계별 알람 재등록 — key:${k} departureAlarmTime:${departureAlarmTime}`);
    runner.syncStages(runner.lastPreparationTime, departureAlarmTime).catch(() => {});
  }

  // 폴링·지오펜스·알림 쪽에서 추적을 끝낸 뒤 메모리 러너를 지운다. nav info와 FGS는 호출부가 처리하므로
  // onFinish를 끄고 preserveNavInfo로 멈춘다.
  forgetIfExists(journeyId?: number, appointmentId?: number): void {
    const k = this.key(journeyId, appointmentId);
    // 먼저 나간 목록 조회가 옛 상태를 보고 다시 시작할 수 있다
    this.markStopped(k);
    const runner = this.runners.get(k);
    if (!runner) return;
    runner.setOnFinish(() => {});
    runner.stop(true);
    this.runners.delete(k);
    this.starting.delete(k);
    dlog('FOREGROUND', `[AlarmManager.forgetIfExists] 러너 정리 — key:${k}`);
  }

  // 로그아웃 등 "전부 한 번에" 종료하는 지점 전용. runner.stop()을 그냥 forEach로 돌리면 각
  // runner의 onFinish가 개별적으로 hasActivePolling()을 재확인해서 stopBackgroundLocationUpdates가
  // 최대 N번 중복 호출된다(stop() 단건의 comment에 적힌 것과 같은 문제가 N배로 커짐) — 전체
  // 종료 상황에선 "남은 알람이 있는지" 재확인 자체가 무의미하므로, onFinish를 개별적으로 태우지
  // 않고 여기서 한 번만 정리한다.
  async stopAll(): Promise<void> {
    dlog('FOREGROUND', `[AlarmManager.stopAll] 전체 종료 — runners:${this.runners.size}개`);
    invalidateAllPollSessions();
    this.runners.forEach((r) => {
      r.setOnFinish(() => {});
      r.stop();
    });
    this.runners.clear();
    this.starting.clear();
    this.pendingResumes.clear();
    // 후보 카드 캐시(routeCandidatesStore)는 이 함수의 호출부(ProfileSettingsScreen.tsx의
    // 로그아웃, client.ts의 401 재발급 실패 자동 로그아웃)가 stopAll() 직후 각자
    // clearAll()을 호출해서 비운다 — journeyId/appointmentId가 회원과 무관한
    // 전역 시퀀스라, 안 비우면 다음 계정 로그인 직후 이전 계정의 후보 카드가 잠깐 보일 수
    // 있어서다. "지우면 재로그인 직후 카드가 비어보인다"는 예전 UX 우려보다 이 오표시
    // 위험을 더 우선했다 — stopAll() 자체는 그 정리를 하지 않는다(호출부 책임).
    await clearActiveIds();
    // runners.forEach는 "지금 실행 중인" 러너만 정리한다 — 반복 여정이 ARRIVED로 파킹돼
    // runners에서 이미 빠진 상태였다면(버그45) 위 루프로는 안 닦인다. 로그아웃은 "전부 한 번에"
    // 정리하는 지점이라 파킹 엔트리까지 통째로 비워야, 다른 계정으로 로그인해도 이전 계정의
    // 파킹 엔트리가 새 FGS 판단에 섞여 들어가지 않는다.
    dlog('FOREGROUND', '[AlarmManager.stopAll] 파킹된 nav info까지 포함해 전체 초기화(버그45)');
    await clearAlarmNavInfo();
    await clearLastCallTimes();
    // 위 루프는 메모리의 runner만 닿아서, runner가 비어 있는 헤드리스(백그라운드 세션 만료)에서는
    // OS에 등록된 지오펜스와 예약된 출발 알람이 남아 로그아웃 뒤에도 울릴 수 있다 — 키와 무관하게 통째로 지운다.
    await Promise.all([
      reconcileReadyGeofences([]),
      reconcileDepartingGeofences([]),
      reconcileMovingGeofences([]),
    ]).catch((e) => dlog('FOREGROUND', `[AlarmManager.stopAll] 지오펜스 전체 해제 실패: ${String(e)}`));
    await cancelAllStagedAlarms().catch(() => {});
    await stopBackgroundLocationUpdates();
  }

  // 포그라운드 복귀 시 _layout.tsx가 호출. 폴링은 구독이 앱 상태와 무관하게 이어가므로 권한만 재확인한다.
  async onAppForeground(): Promise<void> {
    dlog('FOREGROUND', `[AlarmManager.onAppForeground] 포그라운드 복귀 — runners:${this.runners.size}개, 위치 권한 재확인`);
    await this.checkLocationPermission();
  }

  // 버그23 — 지오펜스는 권한이 꺼지면 OS가 등록을 내부적으로 무효화해서 콜백 자체가 다시는 안
  // 오고, 폴링은 권한이 없으면 /location까지 도달도 못 해 서버 쪽 신호(sendErrorAlarm)가 없다.
  // 콜백/서버 응답 어디에도 의존할 수 없어서, 유저가 앱을 열 때(포그라운드 복귀)마다 직접
  // 조회하는 방식만이 둘 다 확실하게 잡는다. 알람 존재 여부와 무관하게 항상 확인해서 상단
  // 배지에 그대로 반영한다 — Alert 팝업은 안 쓴다(진입 시점마다 떴다 안 떴다 하는 것보다, 상태를
  // 그대로 보여주는 배지 하나가 더 단순하고 예측 가능함).
  private async checkLocationPermission(): Promise<void> {
    // getForegroundPermissionsAsync()만 보면 "앱 사용 중에만 허용"도 granted로 나와서 구분이
    // 안 된다 — 백그라운드 권한까지 같이 확인하는 getLocationAlwaysStatus()(permissions.ts,
    // PermissionSetupScreen.tsx가 이미 쓰는 것과 동일한 기준)를 써야 "사용 중에만 허용"을
    // 정확히 "아직 부족함"으로 잡아낸다.
    const status = await getLocationAlwaysStatus();
    dlog('FOREGROUND', `[AlarmManager.checkLocationPermission] 위치 권한 상태:${status} (이전에 꺼져있었음:${this.permissionWasOff})`);
    useLocationPermissionStore.getState().setStatus(status);
    if (status !== 'granted') {
      this.permissionWasOff = true;
      return;
    }
    if (this.permissionWasOff) {
      this.permissionWasOff = false;
      dlog('FOREGROUND', '[AlarmManager.checkLocationPermission] 권한 복구 감지 — 지오펜스 상태 runner 재확인 시작');
      // 권한이 꺼져 있던 동안 지오펜스 전담 구간은 OS가 등록을 무효화했을 수 있어 자동으로 복구되지 않는다 —
      // 폴링 중인 key는 구독이 이어받으므로, 그 외 key만 한 번 재확인시켜 서버 응답 기준으로 지오펜스를 다시 건다.
      // 재확인 응답이 같은 상태면 각 enter*가 "이미 등록"으로 건너뛰므로, 저장된 영역을 먼저 네이티브에 다시 등록한다.
      await Promise.all([
        reregisterReadyGeofences(),
        reregisterDepartingGeofences(),
        reregisterMovingGeofences(),
      ].map((p) => p.catch((e) => dlog('FOREGROUND', `[AlarmManager] 위치 권한 복구 — 지오펜스 재등록 실패: ${e?.message ?? e}`))));
      for (const [key, runner] of this.runners) {
        if (!(await isKeyActivelyTracked(key))) {
          dlog('FOREGROUND', `[AlarmManager] 위치 권한 복구 — 지오펜스 상태였던 key:${key} 강제 재확인`);
          runner.pollNow('permission_restored').catch(() => {});
        } else {
          dlog('FOREGROUND', `[AlarmManager] 위치 권한 복구 — key:${key}는 폴링 중(구독이 처리) — skip`);
        }
      }
      await maybeSyncGpsPolling().catch(() => {});
    }
  }

  isRunning(journeyId?: number, appointmentId?: number): boolean {
    return this.runners.has(this.key(journeyId, appointmentId));
  }

  // FGS는 "알람이 하나라도 있으면 상시 유지" — 백그라운드에서 FGS를 새로 켜는 게 안드로이드 정책상
  // 불가능해서, 지오펜스 감시 중이라고 잠깐 껐다가 다시 못 켜는 위험이 배터리 이득보다 크다.
  // 그래서 runner 상태와 무관하게 하나라도 있으면 true.
  hasActivePolling(): boolean {
    return this.runners.size > 0;
  }

  // FGS 필요 여부가 바뀔 수 있는 모든 지점(포그라운드 재진입, 알람 복원 완료 등)에서 공통으로 호출 — start/stopAlarmForegroundService 둘 다
  // 내부적으로 "이미 그 상태면 skip"하므로, 실제로 상태가 바뀔 때만 FGS가 토글된다.
  // GPS 폴링은 FGS와 별개로 maybeSyncGpsPolling()이 ACTIVE_JOURNEYS_KEY/ACTIVE_APPOINTMENTS_KEY
  // 기준으로 판단한다 — 예전엔 여기서 무조건 startBackgroundLocationUpdates()(FGS+GPS 묶음)를
  // 불러서, 추적 중인 알람이 전부 지오펜스 전용이어도 포그라운드 복귀할 때마다
  // GPS 폴링이 불필요하게 다시 켜지는 버그가 있었음.
  async syncForegroundService(): Promise<void> {
    if (this.hasActivePolling()) {
      await startAlarmForegroundService().catch(() => {});
      await maybeSyncGpsPolling().catch(() => {});
    } else if (await hasAnyTrackedAlarm()) {
      // 실행 중인 runner는 없지만 파킹된 반복 알람이 남아있음(버그45) — FGS는 유지, GPS만 정리.
      dlog('FOREGROUND', '[AlarmManager.syncForegroundService] runners:0이지만 파킹된 알람 존재(버그45) → FGS 유지, GPS만 중단');
      await startAlarmForegroundService().catch(() => {});
      await stopGpsPolling().catch(() => {});
    } else {
      await stopBackgroundLocationUpdates().catch(() => {});
    }
  }

  cancelRemainingStages(journeyId?: number, appointmentId?: number): void {
    const k = this.key(journeyId, appointmentId);
    this.runners.get(k)?.cancelRemainingStages();
  }
}

export const alarmService = new AlarmManager();

setAlarmRunnerBridge({
  onLocationResponse: (key, res) => alarmService.noteLocationResponse(key, res),
  forget: (journeyId, appointmentId) => alarmService.forgetIfExists(journeyId, appointmentId),
});

// 인메모리 routeCandidatesStore에 이미 있거나(이번 앱 실행 중 폴링이 채운 경우) 이미 한 번
// 시도했는데 서버에도 후보가 없었으면 다시 부르지 않는다 — 앱을 새로 켜면 저장소가 비어 있어
// 서버 캐시로 채워진다.
async function hydrateCandidatesFromServer(
  key: string,
  fetchCache: () => Promise<{ candidates?: RouteCandidate[] | null; noCandidatesReason?: string | null; originName?: string | null } | null>,
): Promise<void> {
  const store = useRouteCandidatesStore.getState();
  if (store.getCandidates(key) || store.hydrateTried[key]) return;
  try {
    const cache = await fetchCache();
    if (!cache) return;
    await store.setCandidates(key, cache.candidates ?? null, cache.noCandidatesReason ?? null, cache.originName ?? null);
    if (!useRouteCandidatesStore.getState().getCandidates(key)) store.markHydrateTried(key);
  } catch (e: any) {
    dlog('FOREGROUND', `[restoreReadyAlarms] 후보 캐시 복원 실패 — key:${key}, reason:${e?.message ?? e}`);
  }
}

async function hydrateCandidatesForAlarm(a: AlarmItem): Promise<void> {
  if (a.alarm_type === 'GROUP' && a.appointment_id != null) {
    await hydrateCandidatesFromServer(`a_${a.appointment_id}`, async () => {
      const detail = await createAppointmentsApi().getAppointment(a.appointment_id!);
      if (!detail.data) return null;
      return { candidates: detail.data.my_candidates, noCandidatesReason: detail.data.my_no_candidates_reason, originName: detail.data.my_origin_name };
    });
  } else if (a.journey_id != null) {
    await hydrateCandidatesFromServer(`j_${a.journey_id}`, async () => {
      const detail = await createJourneysApi().getJourney(a.journey_id!);
      if (!detail.data) return null;
      return { candidates: detail.data.candidates, noCandidatesReason: detail.data.no_candidates_reason, originName: detail.data.origin_name };
    });
  }
}

// 알람 복원 공용 함수 — 앱 콜드스타트/포그라운드 복귀(_layout.tsx)와 로그인 성공 직후
// (LoginScreen.tsx) 두 지점이 거의 동일한 로직을 따로 구현하고 있던 걸 하나로 합쳤다
// (중복 구현이 지오펜스 reconcile 호출 누락 같은 드리프트를 만들었던 전례가 있음).
//
// 알람 목록은 날짜(?date=) 대신 타입(?type=) 3종으로 가져온다 — 복원의 목적은 "오늘 날짜의
// 알람"이 아니라 "지금 활성 추적 중인 알람"을 찾는 것인데, ?date=는 calendar_date로 매칭돼서
// target_time이 자정 근처라 달력 날짜와 서비스데이가 어긋나는 알람을 놓친다
// (실기기에서 재현된 버그 — 약속이 이미 DEPARTING까지 진행됐는데도 날짜 조회에 안 걸려서
// 복원 자체가 안 됨). my_status 필터로 이미 "활성 상태"만 거르고 있으므로 날짜 필터는
// 애초에 불필요했다. 반환값은 LoginScreen.tsx의 파킹된 반복 여정 복원이 같은 목록을
// 재사용하도록 전체 알람 목록을 그대로 돌려준다.
export async function restoreReadyAlarms(): Promise<AlarmItem[]> {
  const alarmsApi = createAlarmsApi();
  // 서버 조회보다 먼저 읽는다 — 조회하는 사이 새로 시작한 알람은 목록에 없어도 지우면 안 된다
  const stagedKeys = await getStagedAlarmKeys().catch(() => []);
  const trackedBefore = await getAllAlarmNavInfo().catch(() => ({}));

  let allAlarms: AlarmItem[];
  try {
    const [personalRes, groupRes, lastTransitRes] = await Promise.all([
      alarmsApi.getAlarmsByType('PERSONAL'),
      alarmsApi.getAlarmsByType('GROUP'),
      alarmsApi.getAlarmsByType('LAST_TRANSIT'),
    ]);
    allAlarms = [...(personalRes.data ?? []), ...(groupRes.data ?? []), ...(lastTransitRes.data ?? [])];
  } catch (e: any) {
    dlog('FOREGROUND', `[restoreReadyAlarms] getAlarmsByType 실패: ${e?.message ?? e}`);
    return [];
  }
  if (syncAlarmListWithServer(allAlarms)) dlog('FOREGROUND', '[restoreReadyAlarms] 목록 화면 갱신');

  const validDefinitionIds = new Set(allAlarms.flatMap((a) => (a.definition_id != null ? [a.definition_id] : [])));
  const validAppointmentIds = new Set(allAlarms.flatMap((a) => (a.appointment_id != null ? [a.appointment_id] : [])));
  for (const key of findGoneAlarmKeys(trackedBefore, validDefinitionIds, validAppointmentIds)) {
    dlog('FOREGROUND', `[restoreReadyAlarms] 서버에서 사라진 알람 정리 — key:${key}`);
    await abandonTracking(key).catch(() => {});
  }
  if (await pruneOrphanNavEntries(validDefinitionIds) > 0) await alarmService.syncForegroundService();

  // 그룹 스위치는 다른 참가자 도착 알림만 끄므로 OFF여도 추적 대상이다 — 개인/막차 OFF는 추적 자체가 멈춘 상태.
  const readyItems = allAlarms.filter((a) =>
    TRACKABLE_STATUSES.includes(a.my_status) && (a.alarm_type === 'GROUP' || a.is_active));
  dlog('FOREGROUND', `[restoreReadyAlarms] 전체:${allAlarms.length} 추적대상:${readyItems.length}`);

  // 서버 기준 최신 활성 목록과 등록된 지오펜스를 대조해 orphan 정리(저비용 안전망)
  const activeKeys = readyItems.map((a) =>
    a.alarm_type === 'GROUP' ? `a_${a.appointment_id}` : `j_${a.journey_id}`
  );
  reconcileDepartingGeofences(activeKeys).catch(() => {});
  reconcileMovingGeofences(activeKeys).catch(() => {});
  reconcileReadyGeofences(activeKeys).catch(() => {});
  // 앱 밖에서 사라진 알람의 출발 알림은 예약이 남아 있으면 그대로 울린다
  for (const key of stagedKeys.filter((k) => !activeKeys.includes(k))) {
    dlog('FOREGROUND', `[restoreReadyAlarms] 추적 대상이 아닌 예약 알림 취소 — key:${key}`);
    cancelStagedAlarms(key).catch(() => {});
  }

  for (const a of readyItems) {
    if (a.alarm_type === 'GROUP' && a.appointment_id != null) {
      await hydrateCandidatesForAlarm(a);
      if (alarmService.isRunning(undefined, a.appointment_id)) {
        dlog('FOREGROUND', `[restoreReadyAlarms] appointmentId:${a.appointment_id} 이미 실행 중 — start() 스킵`);
        continue;
      }
      if (alarmService.wasRecentlyStopped(undefined, a.appointment_id)) {
        dlog('FOREGROUND', `restoreReadyAlarms — appointmentId:${a.appointment_id} 방금 stop()됨(서버 반영 전 stale 응답으로 추정) — 재시작 스킵`);
        continue;
      }
      dlog('FOREGROUND', `[restoreReadyAlarms] appointmentId:${a.appointment_id} start() 호출`);
      alarmService.start({ alarmType: 'group', destination: a.dest_name, appointmentId: a.appointment_id, destLat: a.dest_lat, destLng: a.dest_lng, transportMode: toTransportMode(a.transport_type === 'DRIVING') });
    } else if (a.alarm_type === 'LAST_TRANSIT' && a.journey_id != null) {
      await hydrateCandidatesForAlarm(a);
      if (alarmService.isRunning(a.journey_id)) {
        dlog('FOREGROUND', `[restoreReadyAlarms] journeyId:${a.journey_id}(LAST_TRANSIT) 이미 실행 중 — start() 스킵`);
        continue;
      }
      if (alarmService.wasRecentlyStopped(a.journey_id)) {
        dlog('FOREGROUND', `restoreReadyAlarms — journeyId:${a.journey_id}(LAST_TRANSIT) 방금 stop()됨(서버 반영 전 stale 응답으로 추정) — 재시작 스킵`);
        continue;
      }
      dlog('FOREGROUND', `[restoreReadyAlarms] journeyId:${a.journey_id}(LAST_TRANSIT) start() 호출`);
      alarmService.start({ alarmType: 'lastTransit', destination: a.dest_name, journeyId: a.journey_id, definitionId: a.definition_id ?? undefined, destLat: a.dest_lat, destLng: a.dest_lng, transportMode: toTransportMode(a.transport_type === 'DRIVING'), isLastMode: true, repeatDays: a.repeat_days ?? undefined });
    } else if (a.alarm_type === 'PERSONAL' && a.journey_id != null) {
      await hydrateCandidatesForAlarm(a);
      if (alarmService.isRunning(a.journey_id)) {
        dlog('FOREGROUND', `[restoreReadyAlarms] journeyId:${a.journey_id}(PERSONAL) 이미 실행 중 — start() 스킵`);
        continue;
      }
      if (alarmService.wasRecentlyStopped(a.journey_id)) {
        dlog('FOREGROUND', `restoreReadyAlarms — journeyId:${a.journey_id}(PERSONAL) 방금 stop()됨(서버 반영 전 stale 응답으로 추정) — 재시작 스킵`);
        continue;
      }
      dlog('FOREGROUND', `[restoreReadyAlarms] journeyId:${a.journey_id}(PERSONAL) start() 호출`);
      alarmService.start({ alarmType: 'personal', destination: a.dest_name, journeyId: a.journey_id, definitionId: a.definition_id ?? undefined, destLat: a.dest_lat, destLng: a.dest_lng, transportMode: toTransportMode(a.transport_type === 'DRIVING'), repeatDays: a.repeat_days ?? undefined });
    }
  }

  // alarmService.start()는 runner를 map에 동기적으로 등록하므로, 위 루프 직후 시점에 이미
  // 새로 복원된 알람들이 반영돼있음 — 여기서 FGS 필요 여부 재점검
  alarmService.syncForegroundService().catch(() => {});

  // 추적이 꺼진(스위치 OFF) 알람도 서버에 후보 캐시가 남아 있으므로 경로 화면에서 볼 수 있게 채운다.
  const untrackedWithCandidates = allAlarms.filter((a) =>
    TRACKABLE_STATUSES.includes(a.my_status) && !readyItems.includes(a));
  await Promise.all(untrackedWithCandidates.map((a) => hydrateCandidatesForAlarm(a)));

  return allAlarms;
}
