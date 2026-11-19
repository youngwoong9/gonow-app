import Constants from 'expo-constants';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import { Alert, Linking, Platform } from 'react-native';

import AppSettingsModule from '@/modules/app-settings';
import BatteryOptimizationModule from '@/modules/battery-optimization';
import FullScreenIntentModule from '@/modules/full-screen-intent';
import UnusedAppRestrictionsModule from '@/modules/unused-app-restrictions';
import WifiScanStatusModule from '@/modules/wifi-scan-status';
import { ROUTES } from '@/src/navigation/routes';
import { getNotificationPermissionGranted } from '@/src/utils/notifications';

/**
 * 안드로이드가 런타임 팝업으로 자동 승인해주지 않는 필수 설정(위치 항상 허용, 정확한 알람,
 * 배터리 최적화 제외, 사용하지 않는 앱 관리, Wi-Fi 찾기) 중 위치 관련 확인/요청 + 각종
 * 설정화면 이동을 담당하는 헬퍼. iOS는 해당 제약이 없어 위치 권한만 의미가 있다.
 * (정확한 알람의 상태 "확인"은 notifee를 쓰는 `src/utils/notifications.ts`의
 * `getExactAlarmGranted()`에 있음 — 배터리/사용하지 않는 앱 관리/Wi-Fi 찾기 상태 확인은
 * 각각 로컬 네이티브 모듈(`modules/battery-optimization`, `modules/unused-app-restrictions`,
 * `modules/wifi-scan-status`) 사용, 재빌드 필요)
 *
 * 정확한 알람/배터리는 앱 하나만 바로 찾아가는 화면이 있긴 하지만(각각 별도 매니페스트
 * 권한 선언 + 네이티브 모듈 필요, 배터리는 추가로 스토어 심사 리스크까지) 그 정도 편의
 * 향상 대비 부담이 커서, 전체 목록 화면으로 이동만 시키고 사용자가 직접 gonow를 찾게 하는
 * 가장 단순하고 안전한 방식을 쓴다. 순수 RN 코어 Linking만 사용 — 추가 패키지/재빌드 불필요.
 * (반면 사용하지 않는 앱 관리는 구글이 공식 제공하는 앱 전용 딥링크라 이 리스크가 없어서
 * 네이티브 모듈로 바로 앱 화면까지 이동시킨다 — 아래 `openUnusedAppRestrictionsSettings` 참고)
 */

export type LocationAlwaysStatus = 'granted' | 'foregroundOnly' | 'denied';

// 위치 권한이 "항상 허용" 상태인지 확인 (foreground + background 둘 다 필요)
export async function getLocationAlwaysStatus(): Promise<LocationAlwaysStatus> {
  const fg = await Location.getForegroundPermissionsAsync();
  if (fg.status !== 'granted') return 'denied';
  const bg = await Location.getBackgroundPermissionsAsync();
  if (bg.status !== 'granted') return 'foregroundOnly';
  return 'granted';
}

// 기기 전체의 위치(GPS) 서비스 자체가 켜져 있는지 확인 — 앱별 권한("항상 허용")과는
// 별개 개념. 권한이 있어도 기기 위치 서비스(상단바 GPS 토글)가 꺼져 있으면 좌표를 못
// 가져옴(비행기 모드를 켜면 대부분 같이 꺼짐).
export async function getLocationServicesEnabled(): Promise<boolean> {
  return Location.hasServicesEnabledAsync();
}

// 기기 전체의 위치(GPS) 서비스 켜기/끄기 화면으로 바로 이동.
export function openLocationServiceSettings(): void {
  if (Platform.OS !== 'android') return;
  Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(() => {
    // 일부 기기/OS 버전에는 해당 화면이 없을 수 있음 — 앱 설정 화면으로라도 보냄
    Linking.openSettings().catch(() => {});
  });
}

// "위치 서비스"(Wi-Fi/블루투스 찾기 등 정확도 향상 옵션) 화면으로 바로 이동 시도.
// LOCATION_SCANNING_SETTINGS는 AOSP 소스에 실존하지만 @hide(비공개 API)라 기기/OS
// 버전에 따라 없을 수 있음 — 실패하면 기존처럼 "위치" 최상위 화면으로 폴백(그 안에서
// 한 단계 더 들어가야 함, 일부 제조사 UI는 이마저도 필요할 수 있음).
export function openLocationScanningSettings(): void {
  if (Platform.OS !== 'android') return;
  Linking.sendIntent('android.settings.LOCATION_SCANNING_SETTINGS').catch(() => {
    openLocationServiceSettings();
  });
}

export interface RequestLocationResult {
  status: LocationAlwaysStatus;
  // 둘 다 false면 안드로이드가 반복 거부로 인해 팝업 자체를 더 이상 안 띄우는 상태 —
  // 이때는 설정 화면으로 안내해야 함 (버튼을 눌러도 아무 반응 없는 것처럼 보이는 원인)
  canAskAgain: boolean;
}

// 위치 권한 요청 (foreground 먼저, 그다음 background) — 안드로이드는 background 요청 시
// OS가 직접 설정 화면으로 보낼 수도 있음(기기/버전에 따라 팝업으로 안 뜰 수 있음)
export async function requestLocationAlways(): Promise<RequestLocationResult> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (fg.status !== 'granted') return { status: 'denied', canAskAgain: fg.canAskAgain };
  const bg = await Location.requestBackgroundPermissionsAsync();
  return {
    status: bg.status === 'granted' ? 'granted' : 'foregroundOnly',
    canAskAgain: bg.canAskAgain,
  };
}

// 알람 생성/수정 시점에 확인하는 핵심 권한 2가지 — 위치(항상 허용)와 알림. 이 둘이 없으면
// 알람이 절대 작동할 수 없음(완전 무음)이라, 저장 직전에 막고 유도한다. 위치 서비스(GPS
// 토글)는 일부러 여기 포함 안 함 — 배터리 아끼려고 자주 껐다 켜는 값이라 "지금 꺼져있음"이
// "알람 실행 시점에도 꺼져있을 것"을 의미하지 않기 때문(실행 시점에 alarmService.ts가
// 별도로 재확인함). 위치 권한/알림 권한은 한 번 꺼지면 웬만해선 계속 꺼져있는 안정적인
// 상태라 생성 시점 체크가 의미 있음.
//
// 여기서 직접 OS 권한 팝업을 띄우지 않고 조회만 한다(getNotificationPermissionGranted/
// getLocationAlwaysStatus 둘 다 팝업 없이 현재 상태만 확인). "저장" 버튼을 누르자마자
// 맥락 없이 시스템 다이얼로그가(위치는 심하면 다이얼로그 → 시스템 설정 화면 자동 이동까지)
// 튀어나오는 게 사용자 입장에서 뜬금없고, 알림/위치가 둘 다 꺼져있으면 하나 고칠 때마다
// 저장을 다시 눌러야 하는 문제도 있었다. 대신 뭐가 꺼져있든 항상 같은 안내 Alert 하나만
// 띄우고 "필수 권한 설정" 화면(PermissionSetupScreen)으로 보내서, 이미 있는 상태 배지 +
// 개별 허용 버튼으로 몇 개가 꺼져있든 한 번에 다 고치게 한다.
export async function checkCoreAlarmPermissions(): Promise<boolean> {
  const notificationGranted = await getNotificationPermissionGranted();
  const locationStatus = await getLocationAlwaysStatus();

  if (notificationGranted && locationStatus === 'granted') return true;

  Alert.alert(
    '필수 권한 필요',
    '알람이 정확히 울리려면 알림·위치 권한이 모두 켜져 있어야 해요. 필수 권한 설정 화면에서 확인해주세요.',
    [
      { text: '취소', style: 'cancel' },
      { text: '권한 설정으로 이동', onPress: () => router.push(ROUTES.permissionSetup) },
    ],
  );
  return false;
}

// 앱 정보 화면에서 반짝일 줄 — 안드로이드 설정 앱의 줄 키(비공식). 갤럭시에서 셋 다 실기기 확인
const APP_INFO_ROW = { permissions: 'permission_settings', battery: 'battery', unusedApps: 'hibernation_switch' } as const;
const APP_DETAILS_ACTION = 'android.settings.APPLICATION_DETAILS_SETTINGS';

// gonow 앱 정보 화면을 열고 그 줄을 반짝인다 — 일반 앱은 그 다음 단계 화면(권한·위치 등)을 직접 열 수 없다
function openAppInfoRow(row: keyof typeof APP_INFO_ROW): boolean {
  return AppSettingsModule.open(APP_DETAILS_ACTION, APP_INFO_ROW[row]);
}

// 위치 권한 팝업이 반복 거부로 더 이상 안 뜰 때 — 앱 정보의 "권한" 줄을 반짝여 준다
export function openAppPermissionSettings(): void {
  if (Platform.OS === 'android' && openAppInfoRow('permissions')) return;
  Linking.openSettings().catch(() => {});
}

// "정확한 알람" 설정 화면(gonow 전용)으로 이동 — 상태 확인 API는 없어서 이동만 제공.
export function openExactAlarmSettings(): void {
  if (Platform.OS !== 'android') return;
  if (AppSettingsModule.open('android.settings.REQUEST_SCHEDULE_EXACT_ALARM', null)) return;
  // sendIntent는 Promise를 반환 — await 없이 fire-and-forget하려면 반드시 .catch로
  // 받아야 함(안 그러면 일부 기기에서 해당 화면이 없을 때 Unhandled Promise Rejection 발생)
  Linking.sendIntent('android.settings.REQUEST_SCHEDULE_EXACT_ALARM').catch(() => {
    // 일부 기기/OS 버전에는 해당 화면이 없을 수 있음 — 무시
  });
}

// gonow 앱 정보의 "배터리" 줄로 이동 — 전체 앱 목록에서 gonow를 찾지 않아도 된다. 바로 허용 팝업
// (REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)은 플레이 심사 대상 권한이 필요해 쓰지 않는다.
export function openBatteryOptimizationSettings(): void {
  if (Platform.OS !== 'android') return;
  if (openAppInfoRow('battery')) return;
  Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS').catch(() => {
    // 일부 기기/OS 버전에는 해당 화면이 없을 수 있음 — 무시
  });
}

// 배터리 최적화 제외 상태 확인 — 로컬 네이티브 모듈(modules/battery-optimization)이
// PowerManager.isIgnoringBatteryOptimizations()를 감싸서 제공. iOS는 해당 개념이
// 없어 항상 true(제약 없음으로 간주).
export function getBatteryOptimizationIgnored(): boolean {
  if (Platform.OS !== 'android') return true;
  try {
    return BatteryOptimizationModule.isIgnoringBatteryOptimizations();
  } catch {
    // 재빌드 전(네이티브 모듈 미연결) 등 예외 상황 — 미확인 상태를 false로 취급
    return false;
  }
}

// "Wi-Fi 찾기"(Wi-Fi가 꺼져 있어도 위치 정확도를 위해 스캔) 상태 확인 — 로컬 네이티브
// 모듈(modules/wifi-scan-status)이 WifiManager.isScanAlwaysAvailable()을 감싸서 제공.
// 전용 딥링크 화면은 따로 없어 기존 위치 서비스 설정 화면(openLocationServiceSettings)을
// 그대로 재사용 — 거기서 "정확도 향상" 섹션까지 한 단계만 더 들어가면 됨. iOS는 해당 개념 없음.
export function getWifiScanAlwaysAvailable(): boolean {
  if (Platform.OS !== 'android') return true;
  try {
    return WifiScanStatusModule.isScanAlwaysAvailable();
  } catch {
    // 재빌드 전(네이티브 모듈 미연결) 등 예외 상황 — 미확인 상태를 false로 취급
    return false;
  }
}

// "사용하지 않는 앱 관리"(미사용 시 권한 자동 삭제) 상태 확인 — 로컬 네이티브 모듈
// (modules/unused-app-restrictions)이 androidx PackageManagerCompat.
// getUnusedAppRestrictionsStatus()를 감싸서 제공.
export async function getUnusedAppRestrictionsDisabled(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const enabled = await UnusedAppRestrictionsModule.isRestrictionEnabled();
    return !enabled;
  } catch {
    // 재빌드 전(네이티브 모듈 미연결) 등 예외 상황 — 미확인 상태를 false로 취급
    return false;
  }
}

// "사용하지 않는 앱 관리" 스위치로 이동 — 안드로이드 12+에서는 그 스위치가 앱 정보 화면 아래쪽에
// 있어 그 줄까지 스크롤·반짝인다. 그 미만은 androidx가 버전별 전용 화면을 골라 주는 모듈로 연다.
export function openUnusedAppRestrictionsSettings(): void {
  if (Platform.OS !== 'android') return;
  if (Number(Platform.Version) >= 31 && openAppInfoRow('unusedApps')) return;
  try {
    UnusedAppRestrictionsModule.openSettings();
  } catch {
    // 재빌드 전(네이티브 모듈 미연결) 등 예외 상황 — 무시
  }
}

// "전체 화면 알림" 허용 상태 확인 — Android 14(API 34)부터 USE_FULL_SCREEN_INTENT는
// 매니페스트 선언만으로 자동 승인되지 않고, 사용자가 설정 화면에서 별도로 켜야 한다. 이게
// 꺼져 있으면 2차(풀스크린) 알람이 소리는 정상으로 나지만 잠금화면 위로 뜨는 화면만 조용히
// 무력화된다 — 에러 없이 실패해서 사용자가 원인을 알 방법이 없었다(실기기 로그+
// `adb shell cmd appops get`으로 확인, 2026-09-24. 앱 재설치 시 이 권한이 초기화될 수 있음).
// 로컬 네이티브 모듈(modules/full-screen-intent)이 NotificationManager.canUseFullScreenIntent()를
// 감싸서 제공 — 배터리/사용하지 않는 앱 관리와 동일 패턴, 재빌드 필요.
export function getFullScreenIntentGranted(): boolean {
  if (Platform.OS !== 'android') return true;
  try {
    return FullScreenIntentModule.isGranted();
  } catch {
    // 재빌드 전(네이티브 모듈 미연결) 등 예외 상황 — 미확인 상태를 false로 취급
    return false;
  }
}

// "전체 화면 알림" 설정 화면(gonow 전용)으로 이동
export function openFullScreenIntentSettings(): void {
  if (Platform.OS !== 'android') return;
  if (AppSettingsModule.open('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT', null)) return;
  Linking.sendIntent('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT').catch(() => {
    // 일부 기기/OS 버전(Android 14 미만)에는 해당 화면이 없을 수 있음 — 앱 설정 화면으로라도 보냄
    Linking.openSettings().catch(() => {});
  });
}

// 특정 알림 채널의 시스템 설정 화면(소리/진동 변경)으로 바로 이동 — 이 인텐트는 앱·채널을
// Intent data가 아니라 extras로 받아서 RN Linking.sendIntent만으로도 지정할 수 있다.
export function openChannelSettings(channelId: string): void {
  if (Platform.OS !== 'android') return;
  const packageName = Constants.expoConfig?.android?.package ?? 'com.hyeongwon.gonow';
  Linking.sendIntent('android.settings.CHANNEL_NOTIFICATION_SETTINGS', [
    { key: 'android.provider.extra.APP_PACKAGE', value: packageName },
    { key: 'android.provider.extra.CHANNEL_ID', value: channelId },
  ]).catch(() => {
    // 극히 일부 기기/롬엔 채널 설정 화면이 없을 수 있음 — 앱 설정 화면으로라도 보내서
    // 완전히 아무 반응 없는 상태는 피함(거기서 "알림" 한 단계만 더 들어가면 됨)
    Linking.openSettings().catch(() => {});
  });
}
