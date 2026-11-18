import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Alert, AppState } from 'react-native';

import type { LoginTokens } from '@/src/api/auth';
import { createMembersApi } from '@/src/api/members';
import { alarmService, restoreReadyAlarms } from '@/src/services/alarmService';
import { clearSession, saveSession, useAuthStore } from '@/src/store/authStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { isRepeatingJourney, saveAlarmNavInfo, startAlarmForegroundService } from '@/src/tasks/backgroundLocationTask';
import { dlog } from '@/src/utils/deviceLogger';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { sendErrorAlarm } from '@/src/utils/notifications';

// 로그인(기존 회원)과 가입 완료가 공유하는 로그인 후처리. 화면 이동은 호출부가 한다.
// 토큰 저장 외의 단계는 실패해도 로그인 자체는 성공으로 두고 로그만 남긴다.
export async function startLoginSession(tokens: LoginTokens, options: { restoreAlarms: boolean }): Promise<void> {
  await saveSession({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token, memberId: tokens.member_id });
  const auth = useAuthStore.getState();
  dlog('AUTH', `[loginSession] 세션 시작 — memberId:${tokens.member_id} restoreAlarms:${options.restoreAlarms}`);

  const membersApi = createMembersApi();

  try {
    const profileRes = await membersApi.getMyProfile();
    if (profileRes.data?.nickname) auth.setNickname(profileRes.data.nickname);
    if (profileRes.data) useMemberSettingStore.getState().hydrateFromProfile(profileRes.data);
  } catch (e) {
    dlog('AUTH', `[loginSession] 프로필 조회 실패: ${String(e)}`);
  }

  try {
    const tokenData = await Notifications.getDevicePushTokenAsync();
    await membersApi.registerFcmToken(tokenData.data);
  } catch (e) {
    dlog('AUTH', `[loginSession] FCM 토큰 등록 실패: ${String(e)}`);
  }

  if (options.restoreAlarms) await restoreAlarmsAfterLogin();
}

// goToMainTabs() 전환 시 AppState active가 발화하지 않을 수 있어 직접 복원한다.
async function restoreAlarmsAfterLogin(): Promise<void> {
  try {
    const alarms = await restoreReadyAlarms();

    // 반복 여정의 ARRIVED(다음 회차 대기) 알람 — 로그아웃(stopAll)이 파킹 엔트리까지 지우므로
    // 재로그인 시 nav info를 다시 채우지 않으면 다음 회차에 FGS를 못 켠다(버그45 재발 경로).
    const parkedRepeatItems = alarms.filter((a) => a.my_status === 'ARRIVED' && a.is_active && isRepeatingJourney(a.repeat_days));
    for (const a of parkedRepeatItems) {
      const key = a.alarm_type === 'GROUP' ? `a_${a.appointment_id}` : `j_${a.journey_id}`;
      await saveAlarmNavInfo(key, {
        destLat: a.dest_lat,
        destLng: a.dest_lng,
        destination: a.dest_name,
        transportMode: toTransportMode(a.transport_type === 'DRIVING'),
        isLastMode: a.alarm_type === 'LAST_TRANSIT',
        repeatDays: a.repeat_days ?? undefined,
      });
      dlog('FOREGROUND', `[loginSession] 반복 여정 파킹 복원 — key:${key} repeatDays:${a.repeat_days}`);
    }
    // 파킹만 복원되고 다른 활성 알람이 없으면 restoreReadyAlarms가 FGS를 새로 켜지 않는다
    if (parkedRepeatItems.length > 0) {
      await startAlarmForegroundService().catch(() => {});
    }
  } catch (e) {
    dlog('AUTH', `[loginSession] READY 알람 복구 실패: ${String(e)}`);
  }
}

// 로그아웃·세션 만료 공용 정리. journeyId/appointmentId가 회원 무관 전역 시퀀스라 후보 카드
// 캐시까지 비워야 다음 계정에 이전 계정 카드가 안 섞인다.
export async function endSession(): Promise<void> {
  await alarmService.stopAll().catch((e) => dlog('AUTH', `[endSession] 알람 정리 실패: ${String(e)}`));
  await useRouteCandidatesStore.getState().clearAll().catch(() => {});
  useMemberSettingStore.getState().clear();
  await clearSession();
}

// dismissAll() 없이 replace()만 하면 아래 쌓인 인증 화면이 남아 뒤로가기로 노출된다
export function goToLogin(): void {
  try {
    router.dismissAll();
  } catch {
    // 닫을 화면이 없으면 던질 수 있음
  }
  router.replace('/(auth)/login');
}

let expiring: Promise<void> | null = null;

// 재발급이 확정 실패했을 때 client.ts가 부른다. 동시에 여러 번 불려도 정리는 한 번만 한다.
// hadSession=false(저장된 세션 자체가 없음)면 이미 로그아웃된 상태라 알림 없이 남은 추적만 정리한다.
export function handleSessionExpired(hadSession: boolean, reason: 'expired' | 'otherDevice' = 'expired'): Promise<void> {
  if (expiring) return expiring;
  expiring = (async () => {
    dlog('AUTH', `[sessionExpired] 정리 시작 — hadSession:${hadSession} reason:${reason} appState:${AppState.currentState}`);
    // 저장소 삭제가 실패해도 안내/이동은 해야 한다(메모리 세션은 client.ts가 이미 비움)
    await endSession().catch((e) => dlog('AUTH', `[sessionExpired] 정리 일부 실패: ${String(e)}`));
    if (AppState.currentState === 'active') {
      goToLogin();
      if (reason === 'otherDevice') Alert.alert('로그아웃됐어요', '다른 기기에서 로그인해서 이 기기는 로그아웃됐어요.');
    } else if (hadSession) {
      const [title, body] = reason === 'otherDevice'
        ? ['다른 기기에서 로그인했어요', '이 기기는 로그아웃됐어요. 다시 쓰려면 앱을 열어 로그인해 주세요.']
        : ['로그인이 만료됐어요', '앱을 열어 다시 로그인해야 출발 알림을 받을 수 있어요.'];
      await sendErrorAlarm(title, body).catch(() => {});
    }
  })()
    .catch((e) => dlog('AUTH', `[sessionExpired] 정리 실패: ${String(e)}`))
    .finally(() => {
      expiring = null;
    });
  return expiring;
}
