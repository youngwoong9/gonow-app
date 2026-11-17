import * as Notifications from 'expo-notifications';

import type { LoginTokens } from '@/src/api/auth';
import { createMembersApi } from '@/src/api/members';
import { restoreReadyAlarms } from '@/src/services/alarmService';
import { useAuthStore } from '@/src/store/authStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { isRepeatingJourney, saveAlarmNavInfo, startAlarmForegroundService } from '@/src/tasks/backgroundLocationTask';
import { dlog } from '@/src/utils/deviceLogger';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';

// 로그인(기존 회원)과 가입 완료가 공유하는 로그인 후처리. 화면 이동은 호출부가 한다.
// 토큰 저장 외의 단계는 실패해도 로그인 자체는 성공으로 두고 로그만 남긴다.
export async function startLoginSession(tokens: LoginTokens, options: { restoreAlarms: boolean }): Promise<void> {
  const auth = useAuthStore.getState();
  auth.setToken(tokens.access_token);
  auth.setRefreshToken(tokens.refresh_token);
  auth.setMemberId(tokens.member_id);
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
