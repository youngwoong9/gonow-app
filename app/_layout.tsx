import '../global.css';
import '@/src/config/cssInteropSetup';
import { setupNotificationCategories, AlarmType, ARRIVAL_EXPECTED_CHANNEL_IDS, sendDebugNotification, secondAlarmKeyFromNotificationData, handleSecondAlarmLifecycle, acknowledgeSecondAlarm, PREVIEW_ALARM_KEY } from '@/src/utils/notifications';
import { serviceDayOf } from '@/src/utils/serviceDay';
import { toDateKey } from '@/src/utils/repeatDates';
import { setPendingCandidatesTarget } from '@/src/utils/pendingCandidatesDeepLink';
import { resetToMainTabs } from '@/src/navigation/useAppNavigation';
import { alarmService, restoreReadyAlarms } from '@/src/services/alarmService';
import * as Notifications from 'expo-notifications';
import { BACKGROUND_ALARM_TASK } from '@/src/tasks/backgroundAlarmTask';
import { SESSION_READY_KEY } from '@/src/tasks/backgroundLocationTask';
import { handlePushEvent } from '@/src/services/pushEvents';
import { handleArrivalAnswer } from '@/src/services/arrivalAnswer';
import { dlog } from '@/src/utils/deviceLogger';
import { loadSession, useAuthStore } from '@/src/store/authStore';
import { useCalendarStore } from '@/src/store/calendarStore';
import { createMembersApi } from '@/src/api/members';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import * as Updates from 'expo-updates';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import 'react-native-reanimated';

import notifee, { EventType } from '@notifee/react-native';
import { useIsDarkMode } from '@/src/hooks/useThemeColors';
import { AppointmentGoneNotice } from '@/src/components/common/AppointmentGoneNotice';
export const unstable_settings = {
  initialRouteName: 'index' as const,
};

// FGS(백그라운드 위치추적)가 "모두 닫기" 스와이프에도 살아남게 설계돼 있어서, 알람이
// 하나라도 살아있으면 스와이프로는 안드로이드 프로세스 자체가 안 죽는다 — 그래서
// expo-updates의 "재시작 두 번 걸쳐 다운로드→적용" 자연스러운 흐름이 실제로는 거의 안 탄다.
// JS 레벨 재시작(reloadAsync)은 네이티브 서비스를 안 건드리므로, 앱을 한 번만 열어도
// 그 자리에서 최신 번들을 받아 즉시 적용한다.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)),
  ]);
}

async function checkAndApplyUpdate(): Promise<void> {
  // EXPO_PUBLIC_API_BASE_URL이 설정된 로컬 테스트 빌드(.env.local)에서는 OTA 체크를 건너뛴다 —
  // 안 그러면 preview 채널의 예전 번들(gonow-api.uk 하드코딩)이 로컬 빌드를 그 자리에서 덮어써서
  // 로컬 서버를 보고 있는 줄 알았는데 실제로는 EC2를 보고 있는 혼란이 생긴다.
  if (__DEV__ || !Updates.isEnabled || process.env.EXPO_PUBLIC_API_BASE_URL) {
    dlog('FOREGROUND', `[expo-updates] 체크 스킵 — __DEV__:${__DEV__} isEnabled:${Updates.isEnabled} localOverride:${!!process.env.EXPO_PUBLIC_API_BASE_URL}`);
    return;
  }
  try {
    const result = await withTimeout(Updates.checkForUpdateAsync(), 5000);
    dlog('FOREGROUND', `[expo-updates] 체크 완료 — isAvailable:${result.isAvailable}`);
    if (!result.isAvailable) return;
    await sendDebugNotification('업데이트 발견', '새 번들 다운로드 중...');
    await withTimeout(Updates.fetchUpdateAsync(), 15000);
    await sendDebugNotification('업데이트 적용', '재시작합니다');
    dlog('FOREGROUND', '[expo-updates] reloadAsync() 호출 직전 — 이 로그 이후 JS가 재시작되면 "Running main"이 다시 찍힘');
    await Updates.reloadAsync();
  } catch (e: any) {
    dlog('FOREGROUND', `[expo-updates] 체크/적용 실패, 기존 번들로 계속: ${e?.message ?? e}`);
  }
}

export default function RootLayout() {
  const isDarkMode = useIsDarkMode();

  useEffect(() => {
    // 2026-08-14(진단용 로그, 힘든 콜드스타트 버그 재검토): useEffect가 여러 번 마운트되면(예:
    // Activity 재생성 시 React 트리가 완전히 재마운트되지 않고 이전 인스턴스가 살아남는 경우)
    // AppState 리스너가 중복 등록될 수 있다는 의심이 있어, 인스턴스를 구분할 수 있게 마킹해둔다.
    const instanceId = Math.random().toString(36).slice(2, 8);
    dlog('FOREGROUND', `[_layout] useEffect 마운트 — instanceId:${instanceId}`);
    let cleanup = () => {};

    const init = async () => {
      dlog('FOREGROUND', `[_layout] init() 시작 — instanceId:${instanceId}`);
      // 이 아래 초기화보다 먼저 — 업데이트가 있으면 여기서 즉시 재시작되므로 나머지 초기화는
      // 새 번들에서 다시 실행된다(리로드 시 현재 함수 실행은 중단됨)
      await checkAndApplyUpdate();
      dlog('FOREGROUND', `[_layout] checkAndApplyUpdate() 통과 — instanceId:${instanceId}`);

      // 앱 시작 시 이전 세션 유령 ID 초기화 (await 필수 — 완료 전 startReadyAlarms 실행 방지)
      // SESSION_READY_KEY를 먼저 '0'으로 초기화 → backgroundLocationTask가 init() 완료 전 발화해도 skip
      await AsyncStorage.setItem(SESSION_READY_KEY, '0');
      // (예전엔 여기서 무조건 stopBackgroundLocationUpdates()를 호출했음 — "매번 진짜 콜드스타트"라는
      // 잘못된 가정이었음. 스와이프+재실행은 FGS가 이미 정상적으로 켜져 있는 상태에서 JS만 다시
      // 시작되는 경우가 많아서, 이 무조건 호출이 멀쩡히 켜져있던 FGS를 껐다가 아래에서 다시 켜는
      // 불필요한 깜빡임을 만들었다. 이제는 아래 "이미 active 상태" 체크와 AppState 리스너가
      // syncForegroundService()로 실제 필요 여부에 맞게만 토글하므로, 여기서 미리 끌 필요가 없다.
      //
      // 같은 이유로 ACTIVE_JOURNEYS_KEY/ACTIVE_APPOINTMENTS_KEY도 여기서 더 이상 비우지 않는다.
      // 지금은 alarmService.start()/종료 시점마다 addActiveId/removeActiveId가 항상 최신으로
      // 맞춰주고 있어서(백그라운드 틱과 동일한 잠금 큐를 탐), 여기서 미리 비웠다가 알람이 다시
      // 등록되기 전 그 짧은 틈에 헤드리스 배경 태스크가 하필 발화하면 "추적할 게 없다"고 오판할
      // 여지가 있었다. 로그아웃(ProfileSettingsScreen.tsx)이 이미 명시적으로 비워주고, 방치된
      // 유령 ID가 남아있어도 다음 폴링에서 서버가 404를 주면 자동으로 정리되므로 안전하다.
      // DESIRED_INTERVALS_KEY도 비우지 않는다 — 폴링 게이트가 이 저장값으로 주기를 판단해서, 활성 key의 값을
      // 지우면 서버가 내려준 주기(60/15초)가 기본값(30초)으로 되돌아간다. 비활성 key의 값은
      // getMinDesiredIntervalMs()가 읽지 않아 무해하다.

      // 알림 권한 요청은 더 이상 여기서 자동으로 안 함 — PermissionSetupScreen(회원가입 직후/설정 화면)에서
      // 맥락 설명과 함께 요청하도록 이동함
      setupNotificationCategories();

      // registerTaskAsync는 앱 초기화 완료 후 호출해야 함 (너무 이르면 NullPointerException)
      // 재시도 로직: 실패하면 3초 후 재시도
      const registerBackgroundTask = (retryCount = 0) => {
        Notifications.registerTaskAsync(BACKGROUND_ALARM_TASK)
          .then(() => dlog('FOREGROUND', '[BACKGROUND_ALARM_TASK] 등록 성공'))
          .catch((e) => {
            dlog('FOREGROUND', `[BACKGROUND_ALARM_TASK] 등록 실패 (시도 ${retryCount + 1}): ${e}`);
            if (retryCount < 5) {
              setTimeout(() => registerBackgroundTask(retryCount + 1), 3000);
            }
          });
      };
      setTimeout(() => registerBackgroundTask(), 2000);

      let lastStartReadyAlarmsAt = 0;
      // 복원 로직 본체는 alarmService.ts의 restoreReadyAlarms()로 공용화돼 있다(LoginScreen.tsx와
      // 공유) — 로컬 후보 캐시가 비어있으면 상세조회로 서버 캐시를 복원하는 것까지 포함한다.
      const doStartReadyAlarms = () => {
        restoreReadyAlarms().catch((e: any) => dlog('FOREGROUND', `[startReadyAlarms] 복원 실패: ${e?.message ?? e}`));
      };
      const startReadyAlarms = () => {
        if (!useAuthStore.getState().refreshToken) {
          dlog('FOREGROUND', '[startReadyAlarms] 로그인 세션 없음 — skip');
          return;
        }
        const now = Date.now();
        if (now - lastStartReadyAlarmsAt < 10000) {
          dlog('FOREGROUND', '[startReadyAlarms] 10초 내 중복 — skip');
          return;
        }
        lastStartReadyAlarmsAt = now;
        doStartReadyAlarms();
      };

      // init() 완료 — backgroundLocationTask가 이 시점부터 정상 동작 가능
      await AsyncStorage.setItem(SESSION_READY_KEY, '1');

      const session = await loadSession().catch((e) => {
        dlog('FOREGROUND', `[_layout] 세션 복원 실패: ${e}`);
        return null;
      });
      if (session?.refreshToken) {
        try {
          const profileRes = await createMembersApi().getMyProfile();
          if (profileRes.data?.nickname) useAuthStore.getState().setNickname(profileRes.data.nickname);
        } catch (e) {
          dlog('FOREGROUND', `[_layout] 닉네임 조회 실패: ${e}`);
        }
        try {
          const tokenData = await Notifications.getDevicePushTokenAsync();
          await createMembersApi().registerFcmToken(tokenData.data);
        } catch (e) {
          dlog('FOREGROUND', `[_layout] FCM 토큰 등록 실패: ${e}`);
        }
      }

      // AppState 감지 → active/background 3초 디바운스로 중복 발화 방지. 반대 방향 이벤트를 처리할 때마다
      // 상대쪽 타임스탬프를 리셋해, 같은 방향 연타만 거르고 짧은 왕복(background→active→background)은 놓치지 않는다.
      let lastForegroundAt = 0;
      let lastBackgroundAt = 0;
      let lastSeenServiceDay = toDateKey(serviceDayOf(new Date()));
      const appStateSub = AppState.addEventListener('change', async (nextState) => {
        dlog('FOREGROUND', `[AppState] 상태 변경(instanceId:${instanceId}): ${nextState}`);
        if (nextState === 'active') {
          const now = Date.now();
          if (now - lastForegroundAt < 3000) {
            dlog('FOREGROUND', `[AppState] active 3초 내 중복 — skip (instanceId:${instanceId})`);
            return;
          }
          lastForegroundAt = now;
          lastBackgroundAt = 0;
          // 백그라운드에서 새벽 5시를 넘기면 포그라운드 핸들러가 FCM을 못 받아 목록이 어제 상태로 남는다
          const serviceDay = toDateKey(serviceDayOf(new Date()));
          if (serviceDay !== lastSeenServiceDay) {
            dlog('FOREGROUND', `[AppState] 서비스데이 변경 ${lastSeenServiceDay} → ${serviceDay} — 알람 목록 갱신`);
            lastSeenServiceDay = serviceDay;
            useCalendarStore.getState().bumpAlarmVersion();
          }
          dlog('FOREGROUND', `[AppState] active → startReadyAlarms 호출 (instanceId:${instanceId})`);
          startReadyAlarms();
          // 기존 runner들 기준으로 FGS/GPS 구독 필요 여부 재점검(실제로 바뀔 때만 토글됨) — FGS는 백그라운드에서
          // 켤 수 없어 포그라운드 복귀가 켤 기회다. 새로 복원하는 알람은 doStartReadyAlarms() 안에서 재점검함.
          await alarmService.syncForegroundService();
          alarmService.onAppForeground();
        } else if (nextState === 'background') {
          const nowBg = Date.now();
          if (nowBg - lastBackgroundAt < 3000) {
            return;
          }
          lastBackgroundAt = nowBg;
          lastForegroundAt = 0;
          // 폴링 구독은 앱 상태와 무관하게 이미 돌고 있다 — 혹시 꺼져 있었을 경우만 대비한 재점검이다.
          await alarmService.syncForegroundService();
        }
      });

      // 위 리스너가 감지하는 건 "앞으로 일어날" active 전환뿐이다. 네이티브 Activity는 앱이
      // 열리는 즉시 active 상태가 되는데, 여기 도달하기까지 checkAndApplyUpdate/토큰 복원 등
      // 여러 비동기 단계를 거치는 동안 그 전환이 이미 끝나있을 수 있다 — 그러면 리스너는 영원히
      // 안 불려서 알람 복원이 누락된다(실기기에서 스와이프 종료 후 재실행 시 실제로 재현됨).
      // lastForegroundAt을 여기서도 갱신해야 하는 이유: 이 직접 호출 직후 "진짜" active
      // 이벤트가 뒤이어 들어올 수 있는데(놓치지 않고 정상적으로 감지되는 경우), 리스너의 3초
      // 디바운스가 이걸 모르면 syncForegroundService()가 두 번 겹쳐 호출된다 — 이 시점엔 아직
      // getAlarms 응답 전이라 runners가 비어있어서, 둘 다 "끌 필요 있음"으로 판단해
      // stopBackgroundLocationUpdates가 중복 호출되는 게 실기기에서 실제로 관측됨(기능상
      // 해는 없지만 불필요한 네이티브 서비스 토글). 여기서 갱신해두면 리스너 쪽이 자연히 skip한다.
      if (AppState.currentState === 'active') {
        dlog('FOREGROUND', `[init] 이미 active 상태 — startReadyAlarms 직접 호출 (instanceId:${instanceId})`);
        lastForegroundAt = Date.now();
        startReadyAlarms();
        await alarmService.syncForegroundService();
        // 리스너의 'active' 분기와 동일하게 권한 재확인 — 이 분기에선 그 이벤트가 다시 안 온다.
        alarmService.onAppForeground();
      } else {
        dlog('FOREGROUND', `[init] active 상태 아님(AppState:${AppState.currentState}) — 리스너가 감지할 때까지 대기 (instanceId:${instanceId})`);
      }

    // FCM 서버 푸시 수신 → 해당하는 알람 모두 동시 시작
    const fcmSub = Notifications.addNotificationReceivedListener(async (notification) => {
      const data = notification.request.content.data as Record<string, unknown>;
      const title = notification.request.content.title;
      const body = notification.request.content.body;
      dlog('FOREGROUND', `[FCM] 수신 — data keys:${Object.keys(data ?? {})} title:${title ?? '(없음)'}`);

      if (await handlePushEvent(data ?? {}, true)) return;

      // FCM Notification 메시지 (그룹 도착 알람 등) → 포그라운드에서 notifee로 직접 표시
      // channel_id는 스프링이 data에 함께 실어 보냄(백그라운드용 AndroidConfig의 channelId와 동일 값) —
      // 포그라운드에서 어느 채널로 재표시할지 이 값으로 판단. 없으면 도착예정 채널로 폴백.
      if (title && body) {
        const channelId = typeof data?.channel_id === 'string' ? data.channel_id : ARRIVAL_EXPECTED_CHANNEL_IDS.sound;
        dlog('FOREGROUND', `[FCM] Notification 포그라운드 표시 — title:${title} channelId:${channelId}`);
        await notifee.displayNotification({
          title,
          body,
          android: {
            channelId,
            pressAction: { id: 'default' },
          },
        });
      }
    });

    // 포그라운드 알림 버튼 처리 — 아래 콜드부팅 처리(getInitialNotification)와 로직 공유
    const handleNotificationActionPress = async (actionId: string | undefined, notifId: string | undefined, data: Record<string, any> | undefined) => {
      // 진단용(2026-09-21) — 2차 알림 탭이 실제로 이 함수까지 도달하는지, data가 어떤
      // 모양으로 오는지 분기 조건과 무관하게 항상 남긴다. 원인 파악 후 정리할 것.
      dlog('FOREGROUND', `[알람] handleNotificationActionPress 진입 — actionId:${actionId} notifId:${notifId} data:${JSON.stringify(data)}`);

      const journeyId = data?.journeyId ? Number(data.journeyId) : undefined;
      const appointmentId = data?.appointmentId ? Number(data.appointmentId) : undefined;

      if (actionId === 'arrival-yes' || actionId === 'arrival-no') {
        if (notifId) await handleArrivalAnswer(actionId, notifId, data);
        return;
      }

      // 출발 알람(1차/2차) — data.stage가 있어야 도착 알림 등 다른 알림과 안 섞인다.
      const stage = data?.stage as string | undefined;
      const alarmType = data?.alarmType as AlarmType | undefined;
      if (stage != null && alarmType != null) {
        const id = alarmType === 'group' ? appointmentId : journeyId;

        if (stage === '1' && actionId === 'default' && id != null) {
          // 1차 탭 — 바로 카드 화면으로
          dlog('FOREGROUND', `[알람] 1차 알림 탭 — ${alarmType}:${id} → 카드 화면 이동`);
          if (notifId) notifee.cancelNotification(notifId);
          await setPendingCandidatesTarget({ kind: alarmType, id });
          resetToMainTabs();
        }

        if (stage === '4' && actionId === 'view-route' && id != null) {
          // 화면이 켜진 채로 헤드업 배너로 뜬 경우의 "경로 보기" 버튼 — 잠금화면 자동실행
          // 경로는 이 JS 레이어를 전혀 거치지 않고 DepartureAlarmActivity.kt가 네이티브로
          // 직접 처리한다.
          dlog('FOREGROUND', `[알람] 2차 경로보기 버튼 — ${alarmType}:${id} → 카드 화면 이동`);
          const key = alarmType === 'group' ? `a_${appointmentId}` : `j_${journeyId}`;
          if (notifId) notifee.cancelNotification(notifId, key);
          await acknowledgeSecondAlarm(key);
          await setPendingCandidatesTarget({ kind: alarmType, id });
          resetToMainTabs();
        }

        if (stage === '4' && actionId === 'close') {
          dlog('FOREGROUND', `[알람] 2차 닫기 버튼 — ${alarmType}:${id}`);
          const key = secondAlarmKeyFromNotificationData(data) ?? PREVIEW_ALARM_KEY;
          if (notifId) notifee.cancelNotification(notifId, key);
          // 프로세스를 종료하지 않는다 — 같은 프로세스의 백그라운드 위치 추적까지 죽는다
          await acknowledgeSecondAlarm(key);
        }
      }
    };

    const notifSub = notifee.onForegroundEvent(async ({ type, detail }) => {
      // 진단용(2026-09-21) — 필터링 전에 원본 이벤트 타입을 전부 남긴다. 2차 풀스크린이
      // 잠금화면에서 자동 실행될 때 이 리스너가 아예 안 타는지, 아니면 PRESS/ACTION_PRESS가
      // 아닌 다른 EventType으로 오는지 확인하기 위함. 원인 파악 후 정리할 것.
      dlog('FOREGROUND', `[알람] onForegroundEvent 수신 — type:${type} pressActionId:${detail.pressAction?.id} notifId:${detail.notification?.id}`);
      await handleSecondAlarmLifecycle(type, detail);
      if (type === EventType.ACTION_PRESS || type === EventType.PRESS) {
        await handleNotificationActionPress(detail.pressAction?.id, detail.notification?.id, detail.notification?.data);
      }
    });

    // 앱이 완전 종료된 상태에서 알림 액션(예: 도착확인 YES)을 눌러 콜드부팅된 경우, onForegroundEvent/
    // onBackgroundEvent는 "이 리스너가 등록된 이후에 발생하는 새 이벤트"만 잡으므로, 콜드부팅을
    // 유발한 바로 그 액션 자체는 두 핸들러 어디에도 안 걸린다 — getInitialNotification()으로
    // 별도 확인해야 한다. 안 하면 앱이 완전 종료된 상태에서 알림 버튼을 눌러도(재실행은 되는데)
    // 실제 처리(/arrive 호출, FGS 정리 등)가 통째로 누락되는 버그가 생긴다
    // (2026-08-17 실기기로 확인 — dlog에 "도착확인 YES버튼" 로그 자체가 안 남는 것으로 발견).
    const initial = await notifee.getInitialNotification();
    // 진단용(2026-09-21) — initial이 null인 경우도 남겨서, 잠금화면 자동실행이 애초에
    // getInitialNotification()에 안 잡히는 케이스인지 확인. 원인 파악 후 정리할 것.
    dlog('FOREGROUND', `[알람] getInitialNotification() 결과 — ${initial ? `actionId:${initial.pressAction?.id} data:${JSON.stringify(initial.notification?.data)}` : 'null(콜드부팅 원인 알림 없음)'}`);
    if (initial) {
      dlog('FOREGROUND', `[알람] 콜드부팅 유발 알림 액션 처리 — actionId:${initial.pressAction?.id}`);
      await handleNotificationActionPress(initial.pressAction?.id, initial.notification?.id, initial.notification?.data);
    }

      cleanup = () => {
        dlog('FOREGROUND', `[_layout] cleanup 실행 — appStateSub 해제 (instanceId:${instanceId})`);
        fcmSub.remove();
        notifSub();
        appStateSub.remove();
      };
      dlog('FOREGROUND', `[_layout] init() 완료 — 리스너 등록 완료 (instanceId:${instanceId})`);
    };

    init();
    return () => {
      dlog('FOREGROUND', `[_layout] useEffect 언마운트 — instanceId:${instanceId}`);
      cleanup();
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={isDarkMode ? DarkTheme : DefaultTheme}>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" options={{ animation: 'none' }} />
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="year-calendar" options={{ animation: 'fade' }} />
          <Stack.Screen name="home-address" />
          <Stack.Screen name="profile-settings" />
          <Stack.Screen name="change-nickname" />
          <Stack.Screen name="permission-setup" />
          <Stack.Screen name="alarm-test" options={{ animation: 'slide_from_bottom' }} />
          <Stack.Screen name="personal-alarm-edit" />
          <Stack.Screen name="group-alarm-edit" />
          <Stack.Screen name="last-transit-alarm-edit" />
          <Stack.Screen name="personal-all-alarm-edit" />
          <Stack.Screen name="group-all-alarm-edit" />
          <Stack.Screen name="last-transit-all-alarm-edit" />
          <Stack.Screen name="route-candidates" />
          <Stack.Screen name="route-driving-map" />
          <Stack.Screen name="route-map-detail" />
        </Stack>
        <AppointmentGoneNotice />
        <StatusBar style={isDarkMode ? 'light' : 'dark'} />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}