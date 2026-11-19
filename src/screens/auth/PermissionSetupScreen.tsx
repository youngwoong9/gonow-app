import { useThemeColors } from '@/src/hooks/useThemeColors';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';

import { useAppNavigation } from '@/src/navigation';
import {
  getBatteryOptimizationIgnored,
  getFullScreenIntentGranted,
  getLocationAlwaysStatus,
  getLocationServicesEnabled,
  getUnusedAppRestrictionsDisabled,
  getWifiScanAlwaysAvailable,
  LocationAlwaysStatus,
  openBatteryOptimizationSettings,
  openExactAlarmSettings,
  openFullScreenIntentSettings,
  openAppPermissionSettings,
  openLocationScanningSettings,
  openLocationServiceSettings,
  openUnusedAppRestrictionsSettings,
  requestLocationAlways,
} from '@/src/utils/permissions';
import {
  getExactAlarmGranted,
  getNotificationPermissionGranted,
  openAppNotificationSettings,
  requestNotificationPermission,
} from '@/src/utils/notifications';

export default function PermissionSetupScreen() {
  const colors = useThemeColors();
  const { goBack, goToMainTabs } = useAppNavigation();
  const { fromOnboarding } = useLocalSearchParams<{ fromOnboarding?: string }>();
  const isOnboarding = fromOnboarding === '1';
  const [locationStatus, setLocationStatus] = useState<LocationAlwaysStatus | 'checking'>('checking');
  const [requesting, setRequesting] = useState(false);
  const [notificationGranted, setNotificationGranted] = useState<boolean | 'checking'>('checking');
  const [requestingNotification, setRequestingNotification] = useState(false);
  const [alarmGranted, setAlarmGranted] = useState<boolean | 'checking'>('checking');
  const [batteryIgnored, setBatteryIgnored] = useState<boolean | 'checking'>('checking');
  const [fullScreenIntentGranted, setFullScreenIntentGranted] = useState<boolean | 'checking'>('checking');
  const [locationServicesEnabled, setLocationServicesEnabled] = useState<boolean | 'checking'>('checking');
  const [unusedAppRestrictionsDisabled, setUnusedAppRestrictionsDisabled] = useState<boolean | 'checking'>('checking');
  const [wifiScanAvailable, setWifiScanAvailable] = useState<boolean | 'checking'>('checking');

  const refreshLocationStatus = useCallback(() => {
    getLocationAlwaysStatus().then(setLocationStatus);
  }, []);

  const refreshLocationServicesStatus = useCallback(() => {
    getLocationServicesEnabled().then(setLocationServicesEnabled);
  }, []);

  const refreshNotificationStatus = useCallback(() => {
    getNotificationPermissionGranted().then(setNotificationGranted);
  }, []);

  const refreshAlarmStatus = useCallback(() => {
    getExactAlarmGranted().then(setAlarmGranted);
  }, []);

  const refreshBatteryStatus = useCallback(() => {
    setBatteryIgnored(getBatteryOptimizationIgnored());
  }, []);

  const refreshFullScreenIntentStatus = useCallback(() => {
    setFullScreenIntentGranted(getFullScreenIntentGranted());
  }, []);

  const refreshUnusedAppRestrictionsStatus = useCallback(() => {
    getUnusedAppRestrictionsDisabled().then(setUnusedAppRestrictionsDisabled);
  }, []);

  const refreshWifiScanStatus = useCallback(() => {
    setWifiScanAvailable(getWifiScanAlwaysAvailable());
  }, []);

  useEffect(() => {
    refreshLocationStatus();
    refreshLocationServicesStatus();
    refreshNotificationStatus();
    refreshAlarmStatus();
    refreshBatteryStatus();
    refreshFullScreenIntentStatus();
    refreshUnusedAppRestrictionsStatus();
    refreshWifiScanStatus();
    // 설정 화면 다녀온 뒤 앱으로 돌아오면 상태 다시 확인
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshLocationStatus();
        refreshLocationServicesStatus();
        refreshNotificationStatus();
        refreshAlarmStatus();
        refreshBatteryStatus();
        refreshFullScreenIntentStatus();
        refreshUnusedAppRestrictionsStatus();
        refreshWifiScanStatus();
      }
    });
    return () => sub.remove();
  }, [
    refreshLocationStatus,
    refreshLocationServicesStatus,
    refreshNotificationStatus,
    refreshAlarmStatus,
    refreshBatteryStatus,
    refreshFullScreenIntentStatus,
    refreshUnusedAppRestrictionsStatus,
    refreshWifiScanStatus,
  ]);

  // 알림 + 위치(항상 허용) 2개만 필수 — 이 앱의 핵심 기능(출발 알람)이 이 둘 없이는 아예 작동하지 않음.
  // 나머지(정확한 알람/배터리 제한 해제/미사용앱 관리/GPS/Wi-Fi 스캔)는 권장 사항으로 두고 스킵 허용.
  const requiredGranted = notificationGranted === true && locationStatus === 'granted';

  // 진입 경로(온보딩/알람 생성 차단/설정 메뉴)와 무관하게 버튼은 항상 같게 동작한다 — 어디서
  // 들어왔는지에 따라 같은 화면의 같은 버튼이 눌리거나 안 눌리면 유저가 버그로 오인하기 쉽다
  // (Rule of Least Surprise). 대신 필수 권한이 안 켜진 채로 나가려 하면 확인 다이얼로그로
  // 한 번 더 분명히 안내한다 — "막기"가 아니라 "확인 후 내보내기". 실제로 위험한 동작(알람
  // 저장)은 이 화면이 아니라 checkCoreAlarmPermissions()가 그 시점에 다시 막아준다.
  const proceed = () => {
    if (isOnboarding) goToMainTabs();
    else goBack();
  };

  // 회원가입 직후(goToPermissionSetup이 붙여준 파라미터)면 메인 탭으로, 설정 화면에서
  // 들어온 거면 뒤로가기 — canGoBack()으로는 구별 불가(회원가입 스택도 뒤로 갈 곳이 남아있음)
  const handleDone = () => {
    if (requiredGranted) {
      proceed();
      return;
    }
    Alert.alert(
      '필수 권한이 꺼져 있어요',
      '알림과 위치 권한(항상 허용)을 켜지 않으면 알람이 울리지 않거나 정확한 시각에 계산되지 않아요. 그래도 나가시겠어요?',
      [
        { text: '취소', style: 'cancel' },
        { text: '나가기', style: 'destructive', onPress: proceed },
      ],
    );
  };

  const handleRequestLocation = async () => {
    setRequesting(true);
    try {
      const { status, canAskAgain } = await requestLocationAlways();
      setLocationStatus(status);
      if (status !== 'granted' && !canAskAgain) {
        // 반복 거부로 안드로이드가 팝업 자체를 더 이상 안 띄우는 상태 — 설정으로 안내
        Alert.alert(
          '위치 권한 필요',
          '위치 권한이 반복 거부되어 팝업 대신 설정 화면에서 직접 켜주셔야 해요.\n열리는 화면에서 반짝이는 "권한"을 누르고, "위치"에서 "항상 허용"을 골라주세요.',
          [
            { text: '취소', style: 'cancel' },
            { text: '설정으로 이동', onPress: openAppPermissionSettings },
          ],
        );
      }
    } finally {
      setRequesting(false);
    }
  };

  const handleRequestNotification = async () => {
    setRequestingNotification(true);
    try {
      const { granted, canAskAgain } = await requestNotificationPermission();
      setNotificationGranted(granted);
      if (!granted && !canAskAgain) {
        // 반복 거부로 안드로이드가 팝업 자체를 더 이상 안 띄우는 상태 — 설정으로 안내
        Alert.alert(
          '알림 권한 필요',
          '알림 권한이 반복 거부되어 팝업 대신 설정 화면에서 직접 켜주셔야 해요.',
          [
            { text: '취소', style: 'cancel' },
            { text: '설정으로 이동', onPress: openAppNotificationSettings },
          ],
        );
      }
    } finally {
      setRequestingNotification(false);
    }
  };

  const locationBadge =
    locationStatus === 'granted' ? '✅ 완료'
    : locationStatus === 'checking' ? '확인 중…'
    : locationStatus === 'foregroundOnly' ? '⚠️ 앱 사용 중에만 허용됨'
    : '❌ 꺼져있음';

  const notificationBadge =
    notificationGranted === 'checking' ? '확인 중…'
    : notificationGranted ? '✅ 완료'
    : '❌ 꺼져있음';

  const alarmBadge =
    alarmGranted === 'checking' ? '확인 중…'
    : alarmGranted ? '✅ 완료'
    : '❌ 꺼져있음';

  const batteryBadge =
    batteryIgnored === 'checking' ? '확인 중…'
    : batteryIgnored ? '✅ 완료'
    : '❌ 꺼져있음';

  const fullScreenIntentBadge =
    fullScreenIntentGranted === 'checking' ? '확인 중…'
    : fullScreenIntentGranted ? '✅ 완료'
    : '❌ 꺼져있음';

  const locationServicesBadge =
    locationServicesEnabled === 'checking' ? '확인 중…'
    : locationServicesEnabled ? '✅ 완료'
    : '❌ 꺼져있음';

  const unusedAppRestrictionsBadge =
    unusedAppRestrictionsDisabled === 'checking' ? '확인 중…'
    : unusedAppRestrictionsDisabled ? '✅ 완료'
    : '❌ 켜져있음';

  const wifiScanBadge =
    wifiScanAvailable === 'checking' ? '확인 중…'
    : wifiScanAvailable ? '✅ 완료'
    : '❌ 꺼져있음';

  return (
    <SafeAreaView className="flex-1 bg-card">
      <View className="px-6 pt-6 pb-2">
        <Text className="text-xl font-bold text-foreground mb-2 text-center">권한 설정</Text>
        <Text className="text-sm text-mutedForeground leading-5 text-center">
          아래 항목을 켜야 GoNow 알람이 정확한 시각에,{'\n'}백그라운드에서도 정상적으로 울려요.
        </Text>
      </View>

      <ScrollView className="flex-1" contentContainerClassName="px-5 pt-3 pb-4 gap-3" showsVerticalScrollIndicator={false}>
        <Text className="text-[13px] font-bold text-mutedForeground mt-2 mb-0.5">앱 권한</Text>
        <View className="bg-input rounded-2xl p-4">
          <Text className="text-[15px] font-bold text-foreground mb-1.5">🔔 알림 <Text className="text-xs font-bold text-destructive">(필수)</Text></Text>
          <Text className="text-[13px] text-mutedForeground leading-[19px]">
            출발 시각을 알려주는 알람 자체가 이 권한 없이는 아예 안 보여요. GoNow의 가장 기본 기능이에요.
          </Text>
          <Text className="text-[13px] font-semibold text-foreground mt-2.5">{notificationBadge}</Text>
          {notificationGranted !== true && (
            <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={handleRequestNotification} disabled={requestingNotification}>
              {requestingNotification
                ? <ActivityIndicator color={colors.primaryForeground} size="small" />
                : <Text className="text-primaryForeground text-[13px] font-bold">허용하기</Text>}
            </TouchableOpacity>
          )}
        </View>

        <View className="bg-input rounded-2xl p-4">
          <Text className="text-[15px] font-bold text-foreground mb-1.5">📍 위치 접근 — 항상 허용 <Text className="text-xs font-bold text-destructive">(필수)</Text></Text>
          <Text className="text-[13px] text-mutedForeground leading-[19px]">
            앱을 꺼두거나 다른 화면을 보고 있어도 출발 시각을 계산하려면 위치를 계속 확인해야 해요.
            “앱 사용 중에만 허용”으로는 백그라운드에서 멈춰요.
          </Text>
          <Text className="text-[13px] font-semibold text-foreground mt-2.5">{locationBadge}</Text>
          {locationStatus !== 'granted' && (
            <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={handleRequestLocation} disabled={requesting}>
              {requesting
                ? <ActivityIndicator color={colors.primaryForeground} size="small" />
                : <Text className="text-primaryForeground text-[13px] font-bold">허용하기</Text>}
            </TouchableOpacity>
          )}
        </View>

        {Platform.OS === 'android' && (
          <>
            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">⏰ 알람 및 리마인더 <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                이 설정이 꺼져있으면 출발 알람이 예정 시각보다 늦게 울릴 수 있어요.
                열리는 화면에서 권한 허용을 켜주세요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{alarmBadge}</Text>
              {alarmGranted !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openExactAlarmSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>

            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">🔋 배터리 사용량 제한 해제 <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                열리는 화면에서 반짝이는 “배터리”를 누르고 “제한 없음”으로 바꿔주세요. 그래야 오랜 시간 뒤 알람도 끊기지 않아요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{batteryBadge}</Text>
              {batteryIgnored !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openBatteryOptimizationSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>

            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">🚨 전체 화면 알림 <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                이 설정이 꺼져있으면 출발 마감이 임박했을 때 뜨는 2차 알림(잠금화면 위로
                뜨는 큰 화면)이 소리만 나고 화면은 안 떠요. 열리는 화면에서 켜주세요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{fullScreenIntentBadge}</Text>
              {fullScreenIntentGranted !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openFullScreenIntentSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>

            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">🗑️ 사용하지 않는 앱 관리 <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                이 옵션이 켜져 있으면 몇 달간 앱을 안 열었을 때 안드로이드가 알림·위치 권한을
                자동으로 꺼버려요. 알람이 왜 안 울리는지 모른 채 방치되지 않으려면 꺼두는 게 좋아요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{unusedAppRestrictionsBadge}</Text>
              {unusedAppRestrictionsDisabled !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openUnusedAppRestrictionsSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>

            <Text className="text-[13px] font-bold text-mutedForeground mt-2 mb-0.5">기기 설정</Text>
            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">📡 위치 서비스(GPS) <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                기기 자체의 위치(GPS)가 꺼져 있으면 GoNow 권한이 있어도 위치를 가져올 수 없어요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{locationServicesBadge}</Text>
              {locationServicesEnabled !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openLocationServiceSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>

            <View className="bg-input rounded-2xl p-4">
              <Text className="text-[15px] font-bold text-foreground mb-1.5">📶 Wi-Fi 찾기 <Text className="text-xs font-semibold text-mutedForeground">(권장)</Text></Text>
              <Text className="text-[13px] text-mutedForeground leading-[19px]">
                Wi-Fi가 꺼져 있어도 위치 정확도를 높이기 위해 스캔하는 기능이에요. 실내(특히
                새벽에 집에서 첫 위치를 잡을 때)에서는 GPS만으로 오차가 클 수 있어, 이 옵션이
                켜져 있으면 더 정확해져요.
              </Text>
              <Text className="text-[13px] font-semibold text-foreground mt-2.5">{wifiScanBadge}</Text>
              {wifiScanAvailable !== true && (
                <TouchableOpacity className="mt-2.5 self-start bg-primary rounded-[20px] py-2 px-[18px]" onPress={openLocationScanningSettings}>
                  <Text className="text-primaryForeground text-[13px] font-bold">설정으로 이동</Text>
                </TouchableOpacity>
              )}
            </View>
          </>
        )}
      </ScrollView>

      <View className="px-6 pt-3 pb-7 items-center">
        <TouchableOpacity className="bg-primary rounded-[28px] py-3.5 w-full items-center" onPress={handleDone}>
          <Text className="text-base font-bold text-primaryForeground">확인</Text>
        </TouchableOpacity>
        {!requiredGranted ? (
          <Text className="text-xs text-destructive mt-2.5 text-center px-6">알림과 위치 권한(항상 허용), 이 두 가지는 꼭 켜주세요 — 없으면 알람이 울리지 않아요.</Text>
        ) : (
          <Text className="text-xs text-mutedForeground mt-2.5">나중에 설정 화면에서 다시 확인할 수 있어요.</Text>
        )}
      </View>
    </SafeAreaView>
  );
}
