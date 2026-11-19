import notifee, {
  AndroidCategory,
  AndroidImportance,
  AndroidNotificationSetting,
  AndroidStyle,
  AndroidVisibility,
  AuthorizationStatus,
  EventType,
  TimestampTrigger,
  TriggerType,
} from '@notifee/react-native';
import { Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import type { KakaoMapTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { formatAmPmClock } from '@/src/utils/timeFormat';
import { dlog } from '@/src/utils/deviceLogger';
import DepartureAlarmNative from '@/modules/departure-alarm-native';
import { emitSecondAlarmDelivered } from '@/src/services/alarmEvents';

// 예전엔 1~4단계였으나 2·3단계를 폐기하고 1차(인지)/2차(행동, 풀스크린) 2단계로 단순화함.
// 채널ID·번들 사운드(stage1/stage4)·기존 유저의 소리 설정(AsyncStorage)을 그대로 재사용하기
// 위해 내부 식별자는 1·4를 유지 — UI 라벨만 "1차"/"2차"로 노출.
export type AlarmStage = 1 | 4;
export type AlarmType = 'personal' | 'group' | 'lastTransit';

// 도착 예정/완료는 FCM이라 앱이 완전히 꺼진 상태에서도 OS가 직접 채널ID로 표시함 — 그래서
// 로컬 AsyncStorage 토글이 아니라 스프링(MemberSetting.arrivalExpectedSoundMode/
// arrivalCompleteSoundMode, PATCH /api/members/me/arrival-sound)이 선호도를 들고 있다가
// 발송 시점에 알맞은 채널ID를 골라 보낸다. 채널ID 문자열은 스프링 ArrivalChannel.getChannelId()
// 조합 결과와 반드시 일치해야 함 — 절대 임의로 바꾸지 말 것.
export const ARRIVAL_EXPECTED_CHANNEL_IDS: Record<ArrivalCheckSoundMode, string> = {
  sound: 'gonow-arrival-expected-sound',
  vibrate: 'gonow-arrival-expected-vibrate',
  silent: 'gonow-arrival-expected-silent',
};
export const ARRIVAL_COMPLETE_CHANNEL_IDS: Record<ArrivalCheckSoundMode, string> = {
  sound: 'gonow-arrival-complete-sound',
  vibrate: 'gonow-arrival-complete-vibrate',
  silent: 'gonow-arrival-complete-silent',
};
export const CHANNEL_SILENT = 'gonow-silent';
// GPS 호출/FGS 켜짐·꺼짐 등 임시 디버그 알림(sendDebugNotification) 전용 채널 — 도착
// 여부 확인(소리)과 같은 arrived.wav를 쓰면 실기기 테스트 중 둘이 구분이 안 돼서 분리함.
// 완전 무음(소리/진동 없음, 팝업만 뜸) — 실제 도착 알람 테스트 중 방해되지 않게. 사용자에게
// 노출될 일도 없는 개발용 채널(TODO 삭제 예정과 함께 제거될 것). 채널ID를 'gonow-debug'에서
// 바꾼 이유: 기존 채널이 이미 sound:'default'로 생성된 적 있어서(안드로이드 채널 불변
// 특성상) 같은 ID로는 무음으로 못 바꿈 — 새 ID를 발급해야 새 설정이 적용됨.
const DEBUG_CHANNEL_ID = 'gonow-debug-silent';
// /location 폴링이 서버 오류(4xx)로 영구 중단될 때 사용자에게 알리는 채널(버그25) — 반복
// 알람이 아니라 1회성 안내라 sound/vibrate/silent 3종 분리 없이 하나로 충분.
const ERROR_CHANNEL_ID = 'gonow-polling-error';

// 채널 목록을 세션 중 한 번만 실제로 생성하기 위한 플래그. ensureChannels()는 알람을
// 보낼 때마다(하루 여러 번) 호출되는데, notifee.createChannel()이 이미 존재하는
// 채널엔 no-op이라도 매번 네이티브 브리지를 여러 번 왕복하는 건 낭비라 이 플래그로 건너뜀.
let channelsEnsured = false;

// 미리듣기/테스트용 2차(sendAlarm)는 여정 ID가 없어 이 키로 따로 관리한다 — 실제 알람의 소리·풀스크린을 건드리지 않게
export const PREVIEW_ALARM_KEY = 'preview';

export function alarmKeyFromNotificationData(data: Record<string, unknown> | undefined): string | null {
  if (data?.journeyId) return `j_${data.journeyId}`;
  if (data?.appointmentId) return `a_${data.appointmentId}`;
  return null;
}

// 2차 소리·풀스크린을 다룰 알람 키 — data 자체가 유실된 알림이면 null(어느 알람인지 모름)
export function secondAlarmKeyFromNotificationData(data: Record<string, unknown> | undefined): string | null {
  return alarmKeyFromNotificationData(data) ?? (data?.stage === '4' ? PREVIEW_ALARM_KEY : null);
}

// 어느 알람인지 모르는 2차를 끌 때 — 소리가 영영 안 멈추는 것보다 전부 끄는 편이 낫다
export function stopSecondAlarmSound(key: string | null, closeFullscreen: boolean): void {
  if (key) DepartureAlarmNative.stopAlarmSound(key, closeFullscreen);
  else DepartureAlarmNative.stopAllAlarmSounds();
}

// 알람별로 저장 항목을 따로 둔다 — 한 항목에 모든 알람을 담으면 서로 다른 알람이 동시에
// 읽고 덮어쓸 때 상대 알람의 기록이 사라진다(같은 알람끼리는 withStagingLock이 직렬화).
const TRIGGER_IDS_PREFIX = 'gonow_trigger_ids:'; // + 'j_N' | 'a_N' → string[]
const STAGING_FINGERPRINT_PREFIX = 'gonow_staging_fingerprint:'; // + key → StagingFingerprint
const LEGACY_STORAGE_KEYS = ['gonow_trigger_ids', 'gonow_staging_fingerprint'];

async function loadTriggerIds(key: string): Promise<string[]> {
  const raw = await AsyncStorage.getItem(TRIGGER_IDS_PREFIX + key);
  return raw ? JSON.parse(raw) : [];
}

async function saveTriggerIds(key: string, ids: string[]): Promise<void> {
  try {
    const prev = await loadTriggerIds(key);
    await AsyncStorage.setItem(TRIGGER_IDS_PREFIX + key, JSON.stringify([...prev, ...ids]));
    dlog('NEARDEST', `[trigger] 저장 완료 — key:${key} ids:${ids}`);
  } catch (e) {
    dlog('NEARDEST', `[trigger] 저장 실패 — key:${key} ${e}`);
  }
}

// keepFingerprint: true — 사용자가 2차를 명시적으로 확인(경로 보기/닫기/스와이프)한
// 경우에 쓴다. 지문을 지우면 안 되는 이유: DEPARTING/NEARDEST 구간엔 GPS 폴링이 계속
// 돌고 있어서, 지문이 사라진 채로 다음 폴링이 (변화 없는) 동일한 departureAlarmTime을
// 다시 받으면 "새로운 값"으로 오판해 2차를 곧바로 재등록해버린다 — "닫기를 눌렀는데
// 몇 초 뒤 알림이 다시 뜨는" 버그의 원인이었다(2026-09-21 실기기 확인). 지문을 그대로
// 두면 다음 폴링에서 동일한 값이 와도 "지문 동일, 재등록 스킵"으로 자연스럽게 처리된다.
export async function cancelStagedAlarms(key: string, keepFingerprint = false): Promise<void> {
  return cancelAndRemoveTriggerIds(key, keepFingerprint);
}

async function cancelAndRemoveTriggerIds(key: string, keepFingerprint = false): Promise<void> {
  // 경로 재계산으로 2차가 재등록되거나(syncStagedAlarms) 여정이 삭제/도착 처리될 때, 이 알람의
  // 2차 소리가 아직 울리고 있다면 같이 정리한다 — 다른 알람의 소리는 건드리지 않는다.
  DepartureAlarmNative.stopAlarmSound(key, false);
  DepartureAlarmNative.clearPendingAlarm(key);
  try {
    const ids = await loadTriggerIds(key);
    // 비어 있으면(NO_ROUTE가 이어지는 동안 폴링마다 호출되는 경우 등) 쓰기를 건너뛴다.
    // return이 아니라 if인 이유 — 아래 fingerprint 정리는 그대로 실행돼야 한다.
    if (ids.length > 0) {
      dlog('NEARDEST', `[trigger] 취소 시도 — key:${key} ids:${ids}`);
      // cancelTriggerNotification()은 "아직 안 울린 예약"만 취소한다 — 이미 발송돼 상단바에
      // 떠 있는 알림(예: 2차가 이미 울린 뒤 "닫기"를 누른 경우)은 지워지지 않고 그대로 남아서,
      // 사용자가 그 알림을 다시 탭하면 선택 화면이 또 뜨는 버그가 있었다(2026-09-21 실기기
      // 확인). 두 상태 중 어느 쪽이든 확실히 지우기 위해 cancelNotification도 함께 호출 —
      // 대상이 그 상태가 아니면 조용히 무시되므로 항상 같이 불러도 안전하다.
      // 진단용(2026-09-21) — 알림 패널에서 [닫기]를 눌러도 알림이 그대로 남는 사례가 보고돼,
      // 이 취소 호출 자체가 실패하는지 확인하기 위해 성공/실패를 명시적으로 남긴다. 원인
      // 파악 후 정리할 것.
      // 2차 알림은 tag(=key)를 달고 표시되므로 tag까지 맞춰야 지워진다(1차는 tag 없음)
      const cancelCalls = ['cancelTriggerNotification', 'cancelNotification', 'cancelNotification(tag)'] as const;
      const results = await Promise.allSettled(ids.flatMap(id => [
        notifee.cancelTriggerNotification(id),
        notifee.cancelNotification(id),
        notifee.cancelNotification(id, key),
      ]));
      results.forEach((r, i) => {
        if (r.status === 'rejected') {
          const id = ids[Math.floor(i / cancelCalls.length)];
          dlog('NEARDEST', `[trigger] ${cancelCalls[i % cancelCalls.length]} 실패 — id:${id} ${r.reason}`);
        }
      });
      await AsyncStorage.removeItem(TRIGGER_IDS_PREFIX + key);
      dlog('NEARDEST', `[trigger] 취소 완료 — key:${key}`);
    } else {
      dlog('NEARDEST', `[trigger] 취소 시도 — key:${key} 저장된 예약 없음`);
    }
  } catch (e) {
    dlog('NEARDEST', `[trigger] 취소 처리 실패 — key:${key} ${e}`);
  }
  // keepFingerprint가 아니면 지문(fingerprint)도 무효화 — syncStagedAlarms()가 재등록
  // 직전에 호출하는 경우엔 바로 뒤에서 새 지문을 다시 씀, 완전히 정리하는
  // 경우(MOVING/ARRIVED/stop())엔 다음 등록 때 "기록 없음"으로 자연스럽게 처리됨.
  // keepFingerprint인 경우(사용자가 명시적으로 확인한 경우)엔 지문을 남기는 것만으로는
  // 부족하다 — syncStagedAlarms가 "이 지문으로 이미 등록된 게 시스템에 남아있는지"를 함께
  // 봐서 재등록 여부를 판단하는데, 사용자가 방금 지운 직후라 시스템엔 아무것도 안 남아있어서
  // 그 기준만으론 "예약이 유실됐다"와 구분이 안 된다. acknowledged로 "사용자가 이미 확인해서
  // 의도적으로 비어있는 것"임을 명시해야 재등록을 막을 수 있다.
  if (keepFingerprint) {
    await markFingerprintAcknowledged(key);
  } else {
    await clearStagingFingerprint(key);
  }
}

// 단계별 알람 "스테이징 지문" — departureAlarmTime+whichStation 조합을 기억해뒀다가 동일하면
// 재등록을 건너뜀. 포그라운드(alarmService.ts)와 백그라운드(backgroundLocationTask.ts)가 각자
// 독립적으로 취소·재등록을 반복하며 중복 발송/메시지 고착을 일으키던 문제의 근본 수정 — 두 경로가
// 이 AsyncStorage 기반 지문 하나를 공유해서 "이미 이 데이터로 등록했는지"를 판단함(syncStagedAlarms 참고).
type StagingFingerprint = {
  departureAlarmTime: string;
  whichStation: string | null;
  // 사용자가 2차를 명시적으로 확인(닫기/경로보기/스와이프)한 지문이면 true — 이 지문인 동안은
  // 시스템에 예약/알림이 하나도 안 남아있어도(사용자가 지운 게 당연하므로) 재등록하지 않는다.
  acknowledged?: boolean;
};

// DEPARTING/NEARDEST 구간엔 폴링(짧으면 10~30초)마다 읽는데 대부분 "변경 없음"으로 끝나므로
// 메모리에 캐싱한다. null은 "저장된 지문 없음"을 확인했다는 뜻(다시 읽지 않음).
const stagingFingerprintCache = new Map<string, StagingFingerprint | null>();

async function loadStagingFingerprint(key: string): Promise<StagingFingerprint | null> {
  if (stagingFingerprintCache.has(key)) return stagingFingerprintCache.get(key)!;
  let fingerprint: StagingFingerprint | null = null;
  try {
    const raw = await AsyncStorage.getItem(STAGING_FINGERPRINT_PREFIX + key);
    fingerprint = raw ? JSON.parse(raw) : null;
  } catch (e) {
    dlog('NEARDEST', `[fingerprint] 읽기 실패 — key:${key} ${e}`);
  }
  stagingFingerprintCache.set(key, fingerprint);
  return fingerprint;
}

async function saveStagingFingerprint(key: string, fingerprint: StagingFingerprint): Promise<void> {
  stagingFingerprintCache.set(key, fingerprint);
  try {
    await AsyncStorage.setItem(STAGING_FINGERPRINT_PREFIX + key, JSON.stringify(fingerprint));
  } catch (e) {
    dlog('NEARDEST', `[fingerprint] 저장 실패 — key:${key} ${e}`);
  }
}

async function clearStagingFingerprint(key: string): Promise<void> {
  if (!(await loadStagingFingerprint(key))) return;
  stagingFingerprintCache.set(key, null);
  try {
    await AsyncStorage.removeItem(STAGING_FINGERPRINT_PREFIX + key);
  } catch (e) {
    dlog('NEARDEST', `[fingerprint] 삭제 실패 — key:${key} ${e}`);
  }
}

async function markFingerprintAcknowledged(key: string): Promise<void> {
  const fingerprint = await loadStagingFingerprint(key);
  if (!fingerprint) return;
  await saveStagingFingerprint(key, { ...fingerprint, acknowledged: true });
}

// key에 저장된 trigger id들(1차/2차 통틀어) 중 하나라도 시스템에 아직 살아있는지(예약
// 대기 중이거나 이미 표시된 채로 남아있음) 확인한다. 앱이 완전 종료된 뒤 백그라운드 위치추적
// headless task가 실행될 때마다 새 JS 프로세스가 뜨면서 메모리 캐시(예전엔
// forcedReregistrationKeys)가 초기화돼, 지문이 그대로인데도 "이번이 첫 호출"로 오인해 매
// 폴링마다 2차를 강제로 다시 발송하던 버그가 있었다(2026-09-21 실기기 로그로 확인 — 2차
// 풀스크린이 폴링 주기마다 계속 재발동). 판단 기준을 JS 세션이 아니라 시스템의 실제 상태로
// 바꿔서, 진짜로 예약이 유실된 경우(재설치/재부팅)에만 재등록하도록 한다.
async function isAnyTriggerIdAlive(key: string): Promise<boolean> {
  try {
    const ids = await loadTriggerIds(key);
    if (ids.length === 0) return false;
    const [triggerIds, displayed] = await Promise.all([
      notifee.getTriggerNotificationIds(),
      notifee.getDisplayedNotifications(),
    ]);
    const displayedIds = displayed.map(n => n.id).filter((id): id is string => !!id);
    return ids.some(id => triggerIds.includes(id) || displayedIds.includes(id));
  } catch {
    return false;
  }
}

// 백그라운드 이벤트 핸들러 (모듈 레벨 등록 필수)
notifee.onBackgroundEvent(async ({ type, detail }) => {
  // 진단용(2026-09-21) — 필터링 전에 원본 이벤트를 전부 남긴다. 앱이 완전히 종료된 상태에서
  // 2차 풀스크린이 잠금화면 자동실행될 때 이 헤드리스 핸들러가 타는지, EventType이 뭔지
  // 확인하기 위함. 원인 파악 후 정리할 것.
  dlog('NEARDEST', `[알람] onBackgroundEvent 수신 — type:${type} pressActionId:${detail.pressAction?.id} notifId:${detail.notification?.id} data:${JSON.stringify(detail.notification?.data)}`);

  // 2차 알림이 실제로 발송된 순간(잠금 자동실행/헤드업 배너/즉시발송 전부 포함) — 이 notifee
  // 알림 자체는 절대 건드리지 않고(취소·재생성 둘 다 fullScreenIntent 자동실행을 깨뜨렸다,
  // 2026-09-21 실기기로 확인) 소리/진동만 별도 서비스(DepartureAlarmSoundService)가
  // 시작한다 — 그 서비스는 알림을 만들지 않는다.
  if (type === EventType.DELIVERED && detail.notification?.data?.stage === '4') {
    const mode = await getDepartureSoundMode(4);
    DepartureAlarmNative.startAlarmSound(mode, secondAlarmKeyFromNotificationData(detail.notification.data) ?? PREVIEW_ALARM_KEY);
    // _layout.tsx의 onForegroundEvent와 동일한 이유(RouteCandidatesView 참고) — 헤드리스
    // 경로에서 이 이벤트가 온 경우에도 후보 카드 화면이 열려 있을 수 있어 똑같이 신호를 보낸다.
    const deliveredKey = alarmKeyFromNotificationData(detail.notification.data);
    if (deliveredKey) emitSecondAlarmDelivered(deliveredKey);
  }

  // 사용자가 [닫기] 버튼이 아니라 알림 패널에서 스와이프로 지우거나 "지우기"(전체 삭제)를
  // 눌러도 [닫기]와 동일하게 소리를 멈춰야 한다(사용자 요청, 2026-09-21) — ongoing:true를
  // 걸어도 일부 기기/경로(전체 지우기 등)에서는 여전히 지워질 수 있어, "알림이 실제로
  // 사라졌다"는 이 이벤트 자체를 신호로 삼는 게 가장 확실하다. data.stage가 dismiss
  // 이벤트에서 유실되는 경우를 대비해 channelId(2차 전용 무음 채널)도 함께 확인한다 —
  // 둘 중 하나만 맞아도 2차로 판단.
  const channelId = detail.notification?.android?.channelId;
  const isStage4Notification = detail.notification?.data?.stage === '4' || channelId === SECOND_ALARM_CHANNEL_ID;
  if (type === EventType.DISMISSED && isStage4Notification) {
    dlog('NEARDEST', `[알람] 2차 알림 DISMISSED(백그라운드) — channelId:${channelId} data:${JSON.stringify(detail.notification?.data)}`);
    stopSecondAlarmSound(secondAlarmKeyFromNotificationData(detail.notification?.data), false);
    const storageKey = alarmKeyFromNotificationData(detail.notification?.data);
    if (storageKey) await cancelAndRemoveTriggerIds(storageKey, true);
  }

  if (type === EventType.ACTION_PRESS) {
    const actionId = detail.pressAction?.id;
    const notifId = detail.notification?.id;
    const data = detail.notification?.data;

    const journeyId = data?.journeyId ? Number(data.journeyId) : undefined;
    const appointmentId = data?.appointmentId ? Number(data.appointmentId) : undefined;
    const storageKey = alarmKeyFromNotificationData(data);

    // 2차 알림은 tag(=알람 키)를 달고 표시돼 tag까지 맞춰야 지워진다
    if (notifId) await notifee.cancelNotification(notifId, data?.stage === '4' ? secondAlarmKeyFromNotificationData(data) ?? undefined : undefined);

    if (actionId === 'arrival-yes') {
      dlog('NEARDEST', `도착확인 YES버튼(백그라운드) — key:${storageKey}`);
      if (storageKey) {
        await cancelAndRemoveTriggerIds(storageKey);
        // 아직 EXIT 콜백이 안 뜬 상태(100m 안)로 도착 확인을 누른 경우, 지오펜스 region이
        // 정리 안 된 채 남을 수 있어 여기서도 명시적으로 정리 — 정상 플로우에서 흔히 일어남
        const { exitNearDestGeofenceMode } = await import('@/src/tasks/nearDestGeofenceTask');
        await exitNearDestGeofenceMode(storageKey).catch(() => {});
      }
      if (data?.journeyId) {
        const { createJourneysApi } = await import('@/src/api/journeys');
        await createJourneysApi().arrive(Number(data.journeyId));
      }
      if (data?.appointmentId) {
        const { createAppointmentsApi } = await import('@/src/api/appointments');
        await createAppointmentsApi().arriveParticipant(Number(data.appointmentId));
      }
      // 포그라운드 경로(alarmService.stop())와 달리 여기는 alarmService의 인메모리 러너 목록에
      // 기대면 안 된다 — 앱이 완전 종료된 헤드리스 컨텍스트에서는 그 목록이 항상 비어있는
      // 새 인스턴스라, "다른 알람 없음"으로 잘못 판단해 FGS를 오판할 위험이 있다. 대신
      // backgroundLocationTask.ts가 이미 쓰는 영속 저장소(ALARM_NAV_INFO_KEY) 기준 판단을
      // 그대로 재사용한다 — 이 알람을 지우고, 남은 알람이 없을 때만 FGS를 끈다.
      if (storageKey) {
        // 프로세스가 살아있는 경우(스와이프만 하고 완전 종료는 아니었던 경우 — 2026-08-17
        // 실기기로 확인된 대로 흔한 케이스) alarmService의 러너가 좀비로 메모리에 남는 것을
        // 방지 — FGS는 위에서 이미 별도로 정리하므로 onFinish(중복 재확인) 없이 순수하게
        // 메모리에서만 지운다. 진짜 헤드리스면 러너가 애초에 없어 조용히 no-op.
        const { alarmService } = await import('@/src/services/alarmService');
        alarmService.forgetIfExists(journeyId, appointmentId);
        const { removeOrParkAlarmNavInfo, hasAnyTrackedAlarm, stopAlarmForegroundService } = await import('@/src/tasks/backgroundLocationTask');
        // 반복 여정이면 nav info를 지우지 않고 다음 회차까지 파킹한다(버그45) — 삭제가 아니라
        // ARRIVED 의미이므로 항상 지우던 기존 동작은 반복 알람의 FGS를 여기서도 꺼뜨렸었다.
        const parked = await removeOrParkAlarmNavInfo(storageKey);
        if (parked) {
          dlog('NEARDEST', `key:${storageKey} 도착 처리 완료 — 반복 여정, 다음 회차까지 nav info 파킹(버그45) → FGS 유지`);
        } else if (await hasAnyTrackedAlarm()) {
          dlog('NEARDEST', `key:${storageKey} 도착 처리 완료 — 남은 알람 있어 FGS 유지`);
        } else {
          await stopAlarmForegroundService();
          dlog('NEARDEST', `key:${storageKey} 도착 처리 완료 — 남은 알람 없어 FGS 종료`);
        }
      }
    }

    if (actionId === 'view-route' && storageKey) {
      // 헤드업 배너의 "경로 보기" — 앱이 이미 백그라운드/종료 상태였다면 이 헤드리스
      // 경로로 온다(_layout.tsx의 포그라운드 핸들러는 안 불림). launchActivity가 항상
      // MainActivity를 태스크에 올리므로, 카드 화면까지 이어지려면 MainCalendarScreen이
      // 읽을 pending target을 여기서 반드시 써둬야 한다.
      dlog('NEARDEST', `2차 알람 경로보기(백그라운드) — key:${storageKey}`);
      DepartureAlarmNative.stopAlarmSound(storageKey, true);
      await cancelAndRemoveTriggerIds(storageKey, true);
      const kind = data?.alarmType as AlarmType | undefined;
      const id = journeyId ?? appointmentId;
      if (kind && id != null) {
        const { setPendingCandidatesTarget } = await import('@/src/utils/pendingCandidatesDeepLink');
        await setPendingCandidatesTarget({ kind, id });
      }
    }

    if (actionId === 'close' && storageKey) {
      // 2차 알람의 "닫기" — MainActivity가 열리는 것 자체는 막을 수 없지만, pending
      // target을 안 남기므로 카드 화면으로 넘어가지 않고 마지막 화면 그대로 뜬다.
      dlog('NEARDEST', `2차 알람 닫기(백그라운드) — key:${storageKey}`);
      DepartureAlarmNative.stopAlarmSound(storageKey, true);
      await cancelAndRemoveTriggerIds(storageKey, true);
      // notifee의 액션 처리 자체가 부작용으로 MainActivity를 띄우는데(launchActivity 유무와
      // 무관, 이 세션에서 실기기로 반복 확인), 이 이벤트가 헤드리스 경로로 온 시점에 RN이
      // 실제로 foreground였을 리 없으므로(그랬다면 onForegroundEvent로 갔을 것) 유저가
      // 원래 보던 화면(유튜브 등)으로 안전하게 돌려보낸다 — exitApp()과 달리 프로세스는
      // 안 죽여서 백그라운드 GPS 추적 서비스에 영향이 없다.
      DepartureAlarmNative.moveMainActivityToBack();
    }
  }
});

const STAGE_CONFIG = {
  1: { title: '경로 갱신 알림' },
  4: { title: '출발 준비 알림' },
};


// 장소 이름에 <, & 등이 있으면 notifee의 HTML 해석에 깨지므로 글자 그대로 보이게 한다
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// 목적지는 제목 옆에 둔다 — 알람이 여러 개일 때 어느 알람의 알림인지 구분하는 유일한 단서이고,
// 접힌 알림(헤드업 배너 포함)은 본문 첫 줄만 보여줘 본문에 두면 내용이 가려진다.
function withDestination(title: string, destination: string | undefined): string {
  return destination ? `${title} · ${escapeHtml(destination)}` : title;
}

// 접힌 알림은 본문이 길면 잘리므로, 펼쳤을 때는 전체가 보이게 한다
function bigTextStyle(text: string) {
  return { type: AndroidStyle.BIGTEXT, text } as const;
}

const ARRIVAL_SOUND_RAW_NAME = 'arrived';
const ARRIVAL_CHECK_MESSAGE = '목적지에 진입했습니다. 도착하셨나요?';

// 도착 여부 확인은 100% 로컬 트리거(지오펜싱 태스크가 직접 호출)라 OS 채널 설정 화면 대신
// 앱 자체 소리/진동/무음 3-way 토글로 대체함 — MediaStore 등록(버그27) 없이 번들 raw
// 사운드만으로 충분함(어차피 OS "직접 설정" 화면으로 안 보낼 거라 시스템 사운드 목록에
// 노출시킬 필요가 없고, 그만큼 사용자가 실수로 지울 위험도 없음). 채널 3개를 미리 다 만들어
// 두고 실제 발송 시점에 저장된 모드에 맞는 채널ID만 골라 쓰는 방식 — 안드로이드 채널은
// 한 번 만들면 sound/vibration을 다시 못 바꾸므로, "바뀔 필요 없는" 채널 3개를 준비해두는 것.
export type ArrivalCheckSoundMode = 'sound' | 'vibrate' | 'silent';
const ARRIVAL_CHECK_CHANNEL_IDS: Record<ArrivalCheckSoundMode, string> = {
  sound: 'gonow-arrival-check-sound',
  vibrate: 'gonow-arrival-check-vibrate',
  silent: 'gonow-arrival-check-silent',
};
const ARRIVAL_CHECK_MODE_KEY = 'gonow_arrival_check_sound_mode';
const DEFAULT_ARRIVAL_CHECK_MODE: ArrivalCheckSoundMode = 'sound';

export async function getArrivalCheckSoundMode(): Promise<ArrivalCheckSoundMode> {
  try {
    const raw = await AsyncStorage.getItem(ARRIVAL_CHECK_MODE_KEY);
    if (raw === 'sound' || raw === 'vibrate' || raw === 'silent') return raw;
    dlog('NEARDEST', `[도착여부확인 소리] getArrivalCheckSoundMode — 저장된 값 없음/비정상값(raw:${raw}) → 기본값(${DEFAULT_ARRIVAL_CHECK_MODE}) 사용`);
  } catch (e) {
    dlog('NEARDEST', `[도착여부확인 소리] getArrivalCheckSoundMode 읽기 실패 ${e} → 기본값(${DEFAULT_ARRIVAL_CHECK_MODE}) 사용`);
  }
  return DEFAULT_ARRIVAL_CHECK_MODE;
}

export async function setArrivalCheckSoundMode(mode: ArrivalCheckSoundMode): Promise<void> {
  dlog('NEARDEST', `[도착여부확인 소리] setArrivalCheckSoundMode — mode:${mode}`);
  await AsyncStorage.setItem(ARRIVAL_CHECK_MODE_KEY, mode);
}

// 출발 알람(1차/2차)도 도착 여부 확인과 동일한 이유(100% 로컬 트리거)로 OS 채널 설정 화면
// 대신 앱 자체 소리/진동/무음 토글로 대체 — 1차/2차 독립된 값을 저장해서 예를 들어
// 2차만 소리 켜두고 1차는 무음으로 두는 것도 가능함.
export type DepartureSoundMode = 'sound' | 'vibrate' | 'silent';
const DEPARTURE_MODE_KEY_PREFIX = 'gonow_departure_sound_mode_';
const DEFAULT_DEPARTURE_MODE: DepartureSoundMode = 'sound';

// 번들 사운드 파일을 alarm_first로 개명하면서 채널ID도 같이 바꿨다 — 안드로이드 채널은 한 번
// 만들면 sound를 못 바꾸므로, 기존 채널ID를 그대로 쓰면 새 사운드 파일이 이미 설치된 기기에는
// 반영되지 않는다. 옛 채널ID는 ensureChannels()의 레거시 정리 목록으로 넘긴다.
const FIRST_ALARM_CHANNEL_IDS: Record<DepartureSoundMode, string> = {
  sound: 'gonow-alarm-first-sound',
  vibrate: 'gonow-alarm-first-vibrate',
  silent: 'gonow-alarm-first-silent',
};
const FIRST_ALARM_SOUND_RAW_NAME = 'alarm_first';
const FIRST_ALARM_VIBRATE_PATTERN = [100, 250, 250, 250];

// 2차는 사용자 소리 설정과 무관하게 항상 이 무음 채널로 보낸다 — 소리/진동은 DepartureAlarmSoundService가
// 직접 내므로, 채널이 소리를 내면 두 소리가 겹친다. DepartureAlarmState.kt의 SECOND_ALARM_CHANNEL_ID와 같은 값.
export const SECOND_ALARM_CHANNEL_ID = 'gonow-alarm-second-silent';

export async function getDepartureSoundMode(stage: AlarmStage): Promise<DepartureSoundMode> {
  try {
    const raw = await AsyncStorage.getItem(`${DEPARTURE_MODE_KEY_PREFIX}${stage}`);
    if (raw === 'sound' || raw === 'vibrate' || raw === 'silent') return raw;
  } catch {}
  return DEFAULT_DEPARTURE_MODE;
}

export async function setDepartureSoundMode(stage: AlarmStage, mode: DepartureSoundMode): Promise<void> {
  await AsyncStorage.setItem(`${DEPARTURE_MODE_KEY_PREFIX}${stage}`, mode);
}

async function ensureChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (channelsEnsured) return;

  // 앱 내 토글로만 고르므로(OS 설정 화면 노출 없음) MediaStore 등록(ensureChannelWithCustomSound)
  // 불필요 — 번들 raw 사운드만으로 충분(파일관리자 노출/실수 삭제 위험도 없앰)
  const departureChannelPromises = [
    notifee.createChannel({
      id: FIRST_ALARM_CHANNEL_IDS.sound,
      name: 'GoNow 알람 (1차·소리)',
      importance: AndroidImportance.HIGH,
      sound: FIRST_ALARM_SOUND_RAW_NAME,
      vibration: false,
    }),
    notifee.createChannel({
      id: FIRST_ALARM_CHANNEL_IDS.vibrate,
      name: 'GoNow 알람 (1차·진동)',
      importance: AndroidImportance.HIGH,
      vibration: true,
      vibrationPattern: FIRST_ALARM_VIBRATE_PATTERN,
    }),
    notifee.createChannel({
      id: FIRST_ALARM_CHANNEL_IDS.silent,
      name: 'GoNow 알람 (1차·무음)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),
    // 중요도는 HIGH여야 무음이어도 헤드업 배너와 잠금화면 풀스크린이 뜬다
    notifee.createChannel({
      id: SECOND_ALARM_CHANNEL_ID,
      name: 'GoNow 알람 (2차)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),
  ];

  // 더 이상 안 쓰는 채널 — 옛 1~4단계 채널과, 2차 소리를 서비스로 옮긴 뒤 남은 2차 소리/진동 채널.
  // 재빌드만으로는 기존 설치 기기에서 안 사라지고(안드로이드 채널은 앱이 명시적으로 지우기 전까지
  // 시스템 설정에 남음), 없는 채널을 지워도 무시되므로 신규 설치에도 안전하다.
  const legacyChannelIds = [
    ...['1', '2', '3', '4'].flatMap((stage) =>
      (['sound', 'vibrate', 'silent'] as DepartureSoundMode[]).map((mode) => `gonow-alarm-${stage}-${mode}`),
    ),
    'gonow-alarm-second-sound',
    'gonow-alarm-second-vibrate',
  ];
  const legacyChannelCleanup = legacyChannelIds.map((id) => notifee.deleteChannel(id).catch(() => {}));

  await Promise.all([
    ...departureChannelPromises,
    ...legacyChannelCleanup,

    notifee.createChannel({
      id: ARRIVAL_CHECK_CHANNEL_IDS.sound,
      name: 'GoNow 도착 여부 확인 (소리)',
      importance: AndroidImportance.HIGH,
      sound: ARRIVAL_SOUND_RAW_NAME,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_CHECK_CHANNEL_IDS.vibrate,
      name: 'GoNow 도착 여부 확인 (진동)',
      importance: AndroidImportance.HIGH,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_CHECK_CHANNEL_IDS.silent,
      name: 'GoNow 도착 여부 확인 (무음)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),

    notifee.createChannel({
      id: ARRIVAL_EXPECTED_CHANNEL_IDS.sound,
      name: 'GoNow 도착 예정 알림 (소리)',
      importance: AndroidImportance.HIGH,
      sound: ARRIVAL_SOUND_RAW_NAME,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_EXPECTED_CHANNEL_IDS.vibrate,
      name: 'GoNow 도착 예정 알림 (진동)',
      importance: AndroidImportance.HIGH,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_EXPECTED_CHANNEL_IDS.silent,
      name: 'GoNow 도착 예정 알림 (무음)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),

    notifee.createChannel({
      id: ARRIVAL_COMPLETE_CHANNEL_IDS.sound,
      name: 'GoNow 도착 완료 알림 (소리)',
      importance: AndroidImportance.HIGH,
      sound: ARRIVAL_SOUND_RAW_NAME,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_COMPLETE_CHANNEL_IDS.vibrate,
      name: 'GoNow 도착 완료 알림 (진동)',
      importance: AndroidImportance.HIGH,
      vibration: true,
    }),
    notifee.createChannel({
      id: ARRIVAL_COMPLETE_CHANNEL_IDS.silent,
      name: 'GoNow 도착 완료 알림 (무음)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),

    notifee.createChannel({
      id: CHANNEL_SILENT,
      name: 'GoNow 알람 실행 중 (위치 추적)',
      importance: AndroidImportance.LOW,
      vibration: false,
    }),

    notifee.createChannel({
      id: 'gonow',
      name: 'GoNow 알람 실행 중 (알림)',
      importance: AndroidImportance.LOW,
      vibration: false,
    }),

    notifee.createChannel({
      id: DEBUG_CHANNEL_ID,
      name: 'GoNow 디버그(GPS/FGS)',
      importance: AndroidImportance.HIGH,
      vibration: false,
    }),

    notifee.createChannel({
      id: ERROR_CHANNEL_ID,
      name: 'GoNow 알람 오류 안내',
      importance: AndroidImportance.HIGH,
      vibration: true,
    }),
  ]);

  channelsEnsured = true;
}

// 팝업 없이 현재 알림 권한 상태만 확인 (PermissionSetupScreen 상태 표시용)
export async function getNotificationPermissionGranted(): Promise<boolean> {
  const settings = await notifee.getNotificationSettings();
  return settings.authorizationStatus >= AuthorizationStatus.AUTHORIZED;
}

// 팝업 없이 현재 "정확한 알람"(Exact Alarm) 권한 상태만 확인 (PermissionSetupScreen 상태 표시용)
// Android 12 미만이면 항상 true(제약 자체가 없음)
export async function getExactAlarmGranted(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const settings = await notifee.getNotificationSettings();
  return settings.android.alarm !== AndroidNotificationSetting.DISABLED;
}

// "앱 정보"보다 한 단계 더 들어간 "앱 알림" 설정 화면(마스터 토글 + 채널 목록)으로 바로
// 이동 — openChannelSettings()와 같은 인텐트 계열이지만 특정 채널이 아니라 앱 전체
// 알림 화면으로 감. OS 팝업이 막힌 경우, 사용자가 앱 정보에서 한 번 더 "알림" 항목을
// 찾아 들어가야 하는 수고를 덜어줌. PermissionSetupScreen.tsx의 "설정으로 이동" 버튼
// 액션으로 쓰이므로 export.
export function openAppNotificationSettings(): void {
  if (Platform.OS !== 'android') {
    Linking.openSettings().catch(() => {});
    return;
  }
  const packageName = Constants.expoConfig?.android?.package ?? 'com.hyeongwon.gonow';
  Linking.sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [
    { key: 'android.provider.extra.APP_PACKAGE', value: packageName },
  ]).catch(() => {
    // 일부 기기/OS 버전에는 해당 화면이 없을 수 있음 — 앱 정보로라도 보냄
    Linking.openSettings().catch(() => {});
  });
}

const NOTIFICATION_DENIAL_COUNT_KEY = 'gonow_notification_denial_count'; // number(문자열로 저장)

export interface RequestNotificationResult {
  granted: boolean;
  // false면 안드로이드가 반복 거부로 OS 팝업 자체를 더 이상 안 띄우는 상태 — 이때는 우리가
  // 직접 안내해야 함(requestLocationAlways()의 canAskAgain과 동일한 의미로 이름을 맞춤).
  canAskAgain: boolean;
}

// OS 네이티브 권한 팝업을 요청한다. expo-location의 requestForegroundPermissionsAsync()와
// 달리 notifee.requestPermission()은 canAskAgain을 안 줘서, 팝업이 실제로 떴다가 거부된
// 것인지(자연스러운 흐름 — 뒤로가기와 다를 바 없음, 우리가 또 안내할 필요 없음) 아니면
// 반복 거부로 팝업 자체가 막혀서 조용히 거부로 돌아온 것인지(이땐 우리가 안내하지 않으면
// 사용자는 "허용하기"를 눌러도 아무 일도 안 일어나는 것처럼 보임) 결과만으로는 구분이
// 안 된다. 안드로이드는 2번 거부 후부터 팝업을 막으므로(실기기로 확인), 거부 횟수를
// AsyncStorage에 직접 세어서 같은 방식으로 판단한다 — 승인되면 리셋.
export async function requestNotificationPermission(): Promise<RequestNotificationResult> {
  const raw = await AsyncStorage.getItem(NOTIFICATION_DENIAL_COUNT_KEY);
  const priorDenials = raw ? Number(raw) : 0;
  const isAlreadyBlocked = priorDenials >= 2;

  const settings = await notifee.requestPermission();
  const granted = settings.authorizationStatus >= AuthorizationStatus.AUTHORIZED;

  if (granted) {
    await AsyncStorage.setItem(NOTIFICATION_DENIAL_COUNT_KEY, '0');
    return { granted: true, canAskAgain: true };
  }

  // 이미 막혀있던 상태였다면(반복 거부) 카운트를 더 올릴 필요 없음 — 계속 막힌 채로 유지
  if (!isAlreadyBlocked) {
    await AsyncStorage.setItem(NOTIFICATION_DENIAL_COUNT_KEY, String(priorDenials + 1));
  }

  // 채널 생성은 앱 시작 시(setupNotificationCategories) + 각 발송 함수 자체에서
  // 이미 보장되므로, 권한 확인/요청만 하는 이 함수에서 또 호출할 필요 없음
  return { granted: false, canAskAgain: !isAlreadyBlocked };
}

// 앱 시작 시 채널을 미리 만들어둬야, 사용자가 실제 알람을 한 번도 받기 전에도
// 시스템 설정의 알림 카테고리 화면에서 바로 커스터마이징할 수 있음
export function setupNotificationCategories(): void {
  ensureChannels().catch(() => {});
}

// TODO: 실기기 지오펜싱 실측 테스트 완료 후 이 함수와 모든 호출부를 삭제할 것(임시 디버그용).
// EXIT 콜백/FGS 온오프 등 백그라운드 동작을 로그 없이(폰 들고 밖에 나가서) 눈으로 확인하기 위한
// 용도. 전용 디버그 채널(DEBUG_CHANNEL_ID, 완전 무음) 사용 — 원래 시스템 기본음이었으나
// 실제 도착 알람 테스트 중 계속 같이 울려서 방해된다는 피드백으로 무음으로 변경.
export async function sendDebugNotification(title: string, body: string): Promise<void> {
  try {
    await ensureChannels();
    await notifee.displayNotification({
      title: `🧪 ${title}`,
      body,
      android: { channelId: DEBUG_CHANNEL_ID, importance: AndroidImportance.HIGH, pressAction: { id: 'default' } },
    });
  } catch {}
}

// "N분 M초" — 부호는 호출부가 문구로 표현(남음/지남)하므로 여기선 절댓값만 다룬다.
export function formatMinSec(totalSec: number): string {
  const abs = Math.round(Math.abs(totalSec));
  return `${Math.floor(abs / 60)}분 ${abs % 60}초`;
}

// notifee는 문구를 HTML로 해석해 \n이 공백이 되므로 줄바꿈은 <br>로 쓴다. 접힌 알림에서는 한 줄로만 보인다
function buildAlarmBody(stage: AlarmStage, prepStartTime: number | undefined, deadlineTime: number | undefined): string {
  if (stage === 1) {
    const message = '경로가 다시 계산되었어요.';
    return prepStartTime != null ? `${message}<br>출발 준비 시각: ${formatAmPmClock(new Date(prepStartTime).toISOString())}` : message;
  }
  if (deadlineTime != null) {
    // 상대 시간("N분 남았어요")은 알림이 발송된 뒤 시간이 지나서 다시 보면 이미 틀린 값이라
    // 오해를 부른다 — 절대 시각으로 고정하면 언제 봐도 정확하고, "이미 지났는지"도 사용자가
    // 지금 시각과 비교해서 스스로 바로 판단할 수 있어 별도의 지각 문구 분기도 필요 없다.
    // 실시간으로 줄어드는 카운트다운은 정적 텍스트인 여기가 아니라 실제 화면
    // (DepartureAlarmActivity.kt, 잠금화면 자동실행) 또는 헤드업 배너에서 제공한다.
    return `지금 출발 준비하세요.<br>출발 마감: ${formatAmPmClock(new Date(deadlineTime).toISOString())}`;
  }
  return '지금 출발 준비하세요.';
}

// 설정 화면 미리듣기(AlarmSoundSettingsScreen)/수동 테스트(AlarmTestScreen) 전용 — 둘 다
// "버튼을 누르면 바로 그 느낌으로" 실제 2차 알람을 그대로 재현하는 게 목적이라, 실제 예약
// 경로(scheduleFutureAlarm)를 즉시발송(triggerTimestamp를 과거로)으로 재사용한다. 예전엔
// 이 함수가 자체 androidConfig를 따로 들고 있었는데, 2차를 네이티브 풀스크린
// (DepartureAlarmActivity, 닫기/경로보기 버튼, 무음채널+DepartureAlarmSoundService)으로
// 이관하면서 그쪽만 갱신되고 여기는 안 따라가 "미리듣기가 실제 2차와 다르게 동작하는"
// 드리프트가 생겼었다(2026-09-22 발견 — data.stage가 없어 사운드 서비스가 안 돌고,
// 풀스크린도 네이티브 화면이 아니라 그냥 MainActivity를 띄웠음). 두 호출부 모두 journeyId/
// appointmentId를 안 넘기므로(storageKey=null) trigger ID 저장소에도 안 남아 실제 알람
// 취소/재등록 로직과 섞이지 않는다.
export async function sendAlarm(
  type: AlarmType,
  stage: AlarmStage,
  destination?: string,
  whichStation?: string | null,
  deadlineTime?: number,
  journeyId?: number,
  appointmentId?: number,
  prepStartTime?: number,
): Promise<string[]> {
  return scheduleFutureAlarm(type, stage, destination, Date.now() - 1000, journeyId, appointmentId, whichStation, deadlineTime, undefined, undefined, undefined, undefined, prepStartTime);
}

export async function sendArrivalCheckAlarm(
  destination: string,
  journeyId?: number,
  appointmentId?: number,
): Promise<string> {
  await ensureChannels();
  const mode = await getArrivalCheckSoundMode();
  dlog('NEARDEST', `[도착여부확인 소리] sendArrivalCheckAlarm — mode:${mode} channelId:${ARRIVAL_CHECK_CHANNEL_IDS[mode]} journeyId:${journeyId} appointmentId:${appointmentId}`);
  return notifee.displayNotification({
    title: withDestination('도착 확인 알림', destination),
    body: ARRIVAL_CHECK_MESSAGE,
    data: {
      ...(journeyId != null && { journeyId: String(journeyId) }),
      ...(appointmentId != null && { appointmentId: String(appointmentId) }),
    },
    android: {
      channelId: ARRIVAL_CHECK_CHANNEL_IDS[mode],
      importance: AndroidImportance.HIGH,
      style: bigTextStyle(ARRIVAL_CHECK_MESSAGE),
      pressAction: { id: 'default', launchActivity: 'default' },
      actions: [
        {
          title: '예',
          pressAction: { id: 'arrival-yes', launchActivity: 'default' },
        },
        {
          title: '아니오',
          pressAction: { id: 'arrival-no' },
        },
      ],
    },
  });
}

// 실제 FCM 표시는 스프링이 보낸 채널ID(_layout.tsx의 포그라운드 핸들러)를 그대로 쓰고, 이
// 함수는 설정 화면/디버그 화면의 로컬 미리듣기 전용이라 mode를 인자로 받음(서버 동기화 X).
// 본문은 ParticipantService.java가 보내는 실제 문구와 똑같이 맞춘다.
export async function sendArrivalConfirmAlarm(
  nickname: string,
  arrivalTime: string,
  mode: ArrivalCheckSoundMode = 'sound',
): Promise<string> {
  await ensureChannels();
  return notifee.displayNotification({
    title: '도착 완료 알림',
    body: `${nickname}님이 ${arrivalTime}에 도착했습니다.`,
    android: {
      channelId: ARRIVAL_COMPLETE_CHANNEL_IDS[mode],
      importance: AndroidImportance.HIGH,
      pressAction: { id: 'default', launchActivity: 'default' },
    },
  });
}

export async function sendArrivalAlarm(
  memberName: string,
  arrivalTime: string,
  mode: ArrivalCheckSoundMode = 'sound',
): Promise<void> {
  await ensureChannels();
  await notifee.displayNotification({
    title: '도착 예정 알림',
    body: `${memberName}님이 ${arrivalTime}에 도착 예정입니다.`,
    android: {
      channelId: ARRIVAL_EXPECTED_CHANNEL_IDS[mode],
      importance: AndroidImportance.HIGH,
      pressAction: { id: 'default', launchActivity: 'default' },
    },
  });
}

// /location 폴링이 서버 4xx로 영구 중단될 때 사용자에게 알린다(버그25) — message는 서버가
// 내려준 ApiResult.message를 그대로 쓴다(한국어 사람이 읽는 문구라 가공 없이 바로 노출 가능).
export async function sendErrorAlarm(title: string, message: string): Promise<void> {
  await ensureChannels();
  await notifee.displayNotification({
    title,
    body: message,
    android: {
      channelId: ERROR_CHANNEL_ID,
      importance: AndroidImportance.HIGH,
      pressAction: { id: 'default', launchActivity: 'default' },
    },
  });
}

export async function scheduleFutureAlarm(
  type: AlarmType,
  stage: AlarmStage,
  destination: string | undefined,
  triggerTimestamp: number,
  journeyId?: number,
  appointmentId?: number,
  whichStation?: string | null,
  deadlineTime?: number, // 출발 마감 시각(epoch ms) — 2차 알림 문구 + 풀스크린 카운트다운 기준
  destLat?: number,
  destLng?: number,
  transportMode?: KakaoMapTransportMode,
  isLastMode?: boolean,
  prepStartTime?: number, // 준비 시작 시각(epoch ms) — 1차 알림 문구용
): Promise<string[]> {
  const storageKey = journeyId != null ? `j_${journeyId}` : appointmentId != null ? `a_${appointmentId}` : null;

  // 2차는 notifee의 fullScreenAction으로 예약한다 — 이게 유일하게 실기기로 검증된, 잠금
  // 시 풀스크린 자동실행/화면 켜짐 시 헤드업 배너가 정상 동작하는 방식이다. AlarmManager로
  // Activity나 Service를 직접 트리거하는 시도, notifee 알림을 취소하고 다시 만드는 시도
  // 둘 다 fullScreenIntent 자동 평가 자체가 깨지는 회귀를 냈다(2026-09-21 실기기로 반복
  // 확인) — 그래서 notifee 알림 자체는 절대 건드리지 않는다. 소리만 별도로 분리한다:
  // 알림 채널은 항상 무음이고, 실제 소리/진동은 EventType.DELIVERED 시점에 시작되는
  // DepartureAlarmSoundService(포그라운드 서비스, 알림은 안 만듦)가 전담한다 — 채널
  // 소리/loopSound(FLAG_INSISTENT)는 "알림 패널을 열면 반복이 멈춘다"는 게 공식 동작이라
  // 실제 알람 수준의 "버튼 전까지 절대 안 멈추는 소리"를 만들 수 없었다.
  // alarmTime(준비 시작 시각)은 여러 2차가 겹칠 때 풀스크린에 어느 알람을 띄울지 고르는 기준이다(DepartureAlarmActivity.kt)
  const secondAlarmKey = stage === 4 ? storageKey ?? PREVIEW_ALARM_KEY : null;
  if (secondAlarmKey) {
    const numericId = (type === 'group' ? appointmentId : journeyId) ?? -1;
    DepartureAlarmNative.setPendingAlarm(secondAlarmKey, JSON.stringify({
      kind: type, id: numericId, alarmTime: triggerTimestamp, deadlineTime: deadlineTime ?? 0, destination,
    }));
  }

  await ensureChannels();
  const mode = await getDepartureSoundMode(stage);
  const config = STAGE_CONFIG[stage];
  const isPast = triggerTimestamp <= Date.now();
  const title = withDestination(config.title, destination);
  const body = buildAlarmBody(stage, prepStartTime, deadlineTime);
  const notifData = {
    ...(journeyId != null && { journeyId: String(journeyId) }),
    ...(appointmentId != null && { appointmentId: String(appointmentId) }),
    // 알림 탭/액션 처리(app/_layout.tsx)가 "이게 몇 차 출발 알람인지"를 판별하는 용도 —
    // 도착 알림 등 다른 알림과 섞이지 않게 구분한다.
    stage: String(stage),
    alarmType: type,
  };
  const androidConfig = {
    // 2차는 항상 무음 채널을 강제한다 — 소리는 DepartureAlarmSoundService가 전담.
    channelId: stage === 4 ? SECOND_ALARM_CHANNEL_ID : FIRST_ALARM_CHANNEL_IDS[mode],
    // 네이티브(DepartureAlarmState.cancelSecondAlarmNotification)가 이 tag로 알람 하나의 2차 알림만 골라 지운다
    ...(secondAlarmKey && { tag: secondAlarmKey }),
    style: bigTextStyle(body),
    importance: AndroidImportance.HIGH,
    category: AndroidCategory.ALARM,
    visibility: AndroidVisibility.PUBLIC,
    // 2차는 [닫기] 버튼이나 스와이프로만 지워지게 한다(사용자 요청, 2026-09-21) — 몸통을
    // 탭하기만 해도(pressAction이 없어도) notifee 기본값(autoCancel:true)이 살아있어서
    // 알림이 사라졌던 문제를 명시적으로 끔.
    ...(stage === 4 && { autoCancel: false, ongoing: true }),
    // 풀스크린 인텐트는 2차 전용 — 1차는 조용한 상단바 알림으로 유지. 2차는 MainActivity가
    // 아니라 완전히 분리된 네이티브 DepartureAlarmActivity를 직접 겨냥한다.
    ...(stage === 4 && {
      fullScreenAction: { id: 'default', launchActivity: 'com.hyeongwon.gonow.DepartureAlarmActivity' },
    }),
    // 1차: 탭하면 앱을 열어 해당 알람 카드 화면으로 이동(app/_layout.tsx가 stage:'1' 데이터로 판별).
    // 2차: pressAction 필드 자체를 아예 안 준다 — { id: 'default' }처럼 launchActivity 없이
    // id만 줘도 notifee가 몸통 탭용 PendingIntent를 만들면서 항상 MainActivity를 태스크
    // 백스택에 깔아버리는 것을 실기기 로그로 확인했다(2026-09-21) — pressAction 키 자체가
    // 없어야 몸통 탭이 완전히 무동작한다. [경로 보기]/[닫기]는 아래 actions 배열의
    // 독립된 pressAction이라 영향 없음.
    ...(stage !== 4 && { pressAction: { id: 'default', launchActivity: 'default' } }),
    // 2차 전용 두 버튼. [닫기]는 launchActivity를 투명 릴레이 Activity로 직접 지정한다 —
    // notifee의 액션 프레스 relay(onBackgroundEvent 헤드리스 JS 태스크)가 앱이 일정 시간
    // 백그라운드에 있다가 눌린 경우 트리거 자체가 안 되는 사례를 실기기 로그로 확인해서
    // (2026-09-21, 시스템은 NotificationReceiverActivity 실행까지는 인식했지만 JS가 전혀
    // 반응하지 않음), JS 경유 없이 launchActivity가 그 Activity를 직접 재호출하게 만들고
    // 처리도 그 Activity에서 순수 네이티브로 한다(DepartureAlarmActionRelayActivity.kt 참고)
    // — 풀스크린(DepartureAlarmActivity)이 떠 있으면 그 릴레이가 일부러 아무것도 안 하는데,
    // 이는 "눈앞의 풀스크린을 직접 닫지 않고 상단바만 건드렸다고 알람이 조용히 사라지면
    // 오히려 당황스럽다"는 요구사항 때문이다(2026-09-21) — [경로 보기]는 화면 전환이
    // 필요해 JS(MainActivity)에 계속 의존한다.
    ...(stage === 4 && {
      actions: [
        { title: '📍 경로 보기', pressAction: { id: 'view-route', launchActivity: 'default' } },
        { title: '✕ 닫기', pressAction: { id: 'close', launchActivity: 'com.hyeongwon.gonow.DepartureAlarmActionRelayActivity' } },
      ],
    }),
  };

  let id: string;
  if (isPast) {
    id = await notifee.displayNotification({ title, body, data: notifData, android: androidConfig });
  } else {
    const trigger: TimestampTrigger = { type: TriggerType.TIMESTAMP, timestamp: triggerTimestamp };
    id = await notifee.createTriggerNotification({ title, body, data: notifData, android: androidConfig }, trigger);
  }

  if (storageKey) await saveTriggerIds(storageKey, [id]);
  return [id];
}

// 출발 알람(1차/2차)을 서버 응답 기준으로 등록/재등록. 포그라운드(alarmService.ts)와
// 백그라운드(backgroundLocationTask.ts) 양쪽에서 상태를 폴링할 때마다 호출해도 안전 —
// departureAlarmTime+whichStation이 지난번 등록과 동일하면 즉시 return하므로, 매 폴링마다
// 취소·재등록을 반복하지 않음(이게 예전 중복 발송/메시지 고착 버그의 근본 원인이었음).
const stagingLocks = new Map<string, Promise<void>>();

// 로그아웃 전용 — 알람 관리 객체(runner)가 없는 헤드리스 컨텍스트에서도 남은 예약을 키와 무관하게 전부 지운다
export async function cancelAllStagedAlarms(): Promise<void> {
  let storageKeys: readonly string[] = [];
  try {
    storageKeys = await AsyncStorage.getAllKeys();
  } catch (e) {
    dlog('AUTH', `[cancelAllStagedAlarms] 저장 키 목록 조회 실패 — ${e}`);
  }
  const keys = storageKeys.filter(k => k.startsWith(TRIGGER_IDS_PREFIX)).map(k => k.slice(TRIGGER_IDS_PREFIX.length));
  dlog('AUTH', `[cancelAllStagedAlarms] 예약 알람 전체 취소 — keys:${keys.join(',') || '-'}`);
  for (const key of keys) {
    await withStagingLock(key, () => cancelStagedAlarms(key)).catch(() => {});
  }
  const leftovers = storageKeys.filter(k =>
    k.startsWith(TRIGGER_IDS_PREFIX) || k.startsWith(STAGING_FINGERPRINT_PREFIX) || LEGACY_STORAGE_KEYS.includes(k));
  await AsyncStorage.multiRemove(leftovers).catch(() => {});
  stagingFingerprintCache.clear();
}

// 같은 key로 거의 동시에 여러 번 호출돼도(포그라운드 alarmService.ts와 백그라운드
// backgroundLocationTask.ts가 겹쳐 돌 때 실제로 발생함) 순서대로 하나씩만 처리되도록 직렬화.
// 이게 없으면 두 호출 다 "아직 안 바뀐" 예전 지문을 읽고 둘 다 재등록을 진행해 중복이 생김.
async function withStagingLock(key: string, fn: () => Promise<void>): Promise<void> {
  const prev = stagingLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn); // 이전 호출이 실패했어도 다음 호출은 정상 진행
  stagingLocks.set(key, run.catch(() => {}));
  return run;
}

export async function syncStagedAlarms(
  key: string, // 'j_<journeyId>' | 'a_<appointmentId>'
  type: AlarmType,
  destination: string | undefined,
  journeyId: number | undefined,
  appointmentId: number | undefined,
  preparationTime: number,
  whichStation: string | null | undefined,
  departureAlarmTime: string | null | undefined,
  destLat?: number,
  destLng?: number,
  transportMode?: KakaoMapTransportMode,
  isLastMode?: boolean,
): Promise<void> {
  if (!departureAlarmTime) {
    // 경로가 없어져서(NO_ROUTE 등, JourneyService/ParticipantService의 NoRouteAvailableException
    // 처리 참고) 서버가 departureAlarmTime을 null로 보낸 경우 — 이전에 예약해둔 로컬 1차/2차
    // 알람이 있다면 이제 의미가 없어졌으니 취소해야 한다(2026-09-22). withStagingLock으로
    // 감싸는 이유는 정상 재등록 호출과 순서가 뒤섞이지 않게 하기 위함 — 원래 아무것도 예약된
    // 게 없었다면(계산 전) cancelStagedAlarms는 조용한 no-op.
    return withStagingLock(key, () => cancelStagedAlarms(key));
  }

  return withStagingLock(key, async () => {
    const prev = await loadStagingFingerprint(key);
    // 서버는 이번 폴링에서 플라스크를 실제로 재호출했을 때만 whichStation을 채워서
    // 내려주고, DEPARTING 유지처럼 재계산이 필요 없는 폴링에서는 무조건 null을 돌려줌
    // (JourneyService.updateLocation()의 DEPARTING-유지 분기, ParticipantService도 동일) —
    // 즉 null은 "역 정보가 사라졌다"가 아니라 "이번엔 새로 알려줄 게 없다"는 뜻. 이전에
    // 알던 값을 그대로 유지해야 이 null↔값 흔들림을 진짜 변경으로 오판해서 재등록(및
    // 재발송)을 반복하지 않음 — 이게 "한참 지난 후 4단계가 다시 울리는" 버그의 진짜 원인이었음.
    const normalizedStation = whichStation ?? prev?.whichStation ?? null;
    // 2차 예약은 notifee(트리거 알림)가 관리하는데, 앱을 재설치하거나 headless 위치추적
    // task가(앱 완전 종료 후) 매번 새 JS 프로세스로 뜨는 경우 JS 메모리 캐시만으로는 "예약이
    // 실제로 유실됐는지"를 판단할 수 없다 — 예전엔 "이 JS 세션 첫 호출이면 무조건 재등록"으로
    // 방어했으나, 이게 오히려 headless 재기동마다 매번 첫 호출로 오인돼 지문이 그대로인데도
    // 2차를 계속 중복 재발송하는 버그였다(2026-09-21 실기기 로그로 확인 — 폴링 주기마다 2차
    // 풀스크린이 반복 재발동). acknowledged(사용자가 이미 확인함) 또는 시스템에 그 예약/알림이
    // 실제로 살아있으면 스킵하고, 둘 다 아닐 때만(진짜 유실) 재등록한다.
    const sameFingerprint = !!prev && prev.departureAlarmTime === departureAlarmTime && prev.whichStation === normalizedStation;
    if (sameFingerprint && (prev!.acknowledged || (await isAnyTriggerIdAlive(key)))) {
      dlog('NEARDEST', `[알람] syncStagedAlarms — key:${key} 지문 동일, 재등록 스킵`);
      return;
    }

    const alarmTime = new Date(departureAlarmTime).getTime();
    // 출발 마감 시각 = 준비 시작 시각 + 준비시간(둘 다 서버가 이미 분 단위로 내림해서 주므로
    // 이 값도 자연히 초단위 없이 떨어짐) — 2차 알림엔 이 절대 시각을 고정 표기하고(나중에
    // 다시 봐도 안 틀림), 2차 풀스크린 화면은 여기서 실시간 카운트다운을 뽑아낸다.
    const deadlineTime = alarmTime + preparationTime * 60 * 1000;

    // 기존 예약 취소(지문 삭제 포함)가 끝난 뒤에 새 지문을 써야 방금 쓴 지문이 지워지지 않는다
    await cancelStagedAlarms(key);
    await saveStagingFingerprint(key, { departureAlarmTime, whichStation: normalizedStation });

    dlog('NEARDEST', `[알람] key:${key} 경로 재계산 감지 — 1차 즉시 발송, 2차 예약:${new Date(alarmTime).toLocaleTimeString('ko-KR', { hour12: false })} 마감:${new Date(deadlineTime).toLocaleTimeString('ko-KR', { hour12: false })} whichStation:${normalizedStation}`);

    try {
      // 1차: 이 함수가 (지문이 바뀐 채) 호출됐다는 것 자체가 "경로 재계산" 이벤트라, 스케줄
      // 없이 지금 즉시 조용한 상단바 알림으로 발송한다(triggerTimestamp를 과거로 줘서
      // scheduleFutureAlarm의 isPast 분기를 강제로 태움 — displayNotification 즉시 발송 경로).
      await scheduleFutureAlarm(type, 1, destination, Date.now() - 1000, journeyId, appointmentId, normalizedStation, undefined, destLat, destLng, transportMode, isLastMode, alarmTime);

      // 준비 시작 시각이 이미 지난 채로 여기 들어오면(예: 목표 시각을 촉박하게 잡아서
      // 생성 직후부터 2차 대상인 경우) 1차와 2차가 거의 동시에 즉시 발송되는데, 안드로이드가
      // "같은 앱이 아주 짧은 간격으로 연속 게시한 알림은 뒤의 것 소리를 억제한다"는 동작을
      // 가지고 있어 2차 소리가 아예 안 울리는 문제가 있었다(2026-09-21 실기기로 확인 — 서로
      // 다른 채널을 써도 억제됨). 최소한의 간격을 둬서 회피한다.
      if (alarmTime <= Date.now()) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }

      // 2차: 준비 시작 시각(departureAlarmTime) 그 자체에 풀스크린 — 이미 지난 시각이면
      // scheduleFutureAlarm이 알아서 즉시 발송으로 처리한다. deadlineTime(절대 시각)을 그대로
      // 넘겨서 알림 문구("출발 마감 시각: 오후 N시 M분")와 풀스크린 카운트다운 둘 다에 쓴다.
      const ids = await scheduleFutureAlarm(type, 4, destination, alarmTime, journeyId, appointmentId, normalizedStation, deadlineTime, destLat, destLng, transportMode, isLastMode);
      dlog('NEARDEST', `[알람] syncStagedAlarms 등록 완료 — key:${key} 2차ids:${ids}`);
    } catch (e) {
      dlog('NEARDEST', `[알람] syncStagedAlarms 등록 실패 ${e}`);
    }
  });
}

// 서버 에러 응답 바디(JSON)에서 사용자에게 보여줄 메시지 추출, 실패 시 fallback
export function extractApiErrorMessage(raw: string, fallback: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.message === 'string' && parsed.message.trim()) return parsed.message;
  } catch {}
  return fallback;
}
