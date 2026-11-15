import { useThemeColors } from '@/src/hooks/useThemeColors';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppNavigation } from '@/src/navigation';
import { createAuthApi } from '@/src/api/auth';
import { createMembersApi } from '@/src/api/members';
import { getErrorMessage } from '@/src/api/client';
import { useSignUpStore } from '@/src/store/signUpStore';
import { useAuthStore } from '@/src/store/authStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import * as Notifications from 'expo-notifications';

const authApi = createAuthApi();

export default function LeaveTimeSetupScreen() {
  const colors = useThemeColors();
  const { goBack, goToEmailVerify, goToPermissionSetup } = useAppNavigation();
  const email = useSignUpStore((s) => s.email);
  const password = useSignUpStore((s) => s.password);
  const nickname = useSignUpStore((s) => s.nickname);
  const home_name = useSignUpStore((s) => s.home_name);
  const home_address = useSignUpStore((s) => s.home_address);
  const home_lat = useSignUpStore((s) => s.home_lat);
  const home_lng = useSignUpStore((s) => s.home_lng);
  const resetSignUp = useSignUpStore((s) => s.reset);
  const setToken = useAuthStore((s) => s.setToken);
  const setRefreshToken = useAuthStore((s) => s.setRefreshToken);
  const setMemberId = useAuthStore((s) => s.setMemberId);
  const [minutes, setMinutes] = useState(10);
  const [loading, setLoading] = useState(false);

  const handleMinus = () => {
    if (minutes > 5) setMinutes((prev) => prev - 5);
  };

  const handlePlus = () => {
    if (minutes < 60) setMinutes((prev) => prev + 5);
  };

  const handleComplete = async () => {
    setLoading(true);
    try {
      await authApi.signUp({ email, password, nickname, home_name, home_address, home_lat, home_lng, preparation_time: minutes });

      const loginRes = await authApi.login({ email, password });
      setToken(loginRes.data.access_token);
      setRefreshToken(loginRes.data.refresh_token);
      setMemberId(loginRes.data.member_id);

      try {
        const tokenData = await Notifications.getDevicePushTokenAsync();
        await createMembersApi().registerFcmToken(tokenData.data);
      } catch {}
      // 회원가입 직후 MemberSetting은 기본값(ALL/MIN_TIME)으로 자동 생성돼 있다 — 그 값을
      // 캐시해둬야 후보 알림 카드 화면이 첫 진입부터 바로 맞는 정렬로 뜬다.
      useMemberSettingStore.getState().refresh();

      resetSignUp();
      goToPermissionSetup();
    } catch (e: any) {
      // 이 화면까지 왔다는 건 email-verify에서 이미 확인(confirm)에 성공했다는 뜻이라, 이 코드가
      // 뜨면 "인증 안 함"이 아니라 100% "10분 유효시간 만료"로 확정할 수 있다.
      if (e?.code === 'EMAIL_VERIFICATION_REQUIRED') {
        Alert.alert(
          '이메일 인증 유효시간(10분)이 지났어요',
          '다시 인증해주세요.',
          [{ text: '확인', onPress: () => goToEmailVerify({ recovery: true }) }],
        );
      } else {
        Alert.alert('회원가입 실패', getErrorMessage(e, '다시 시도해주세요.'));
      }
    } finally {
      setLoading(false);
    }
  };
  return (
    <SafeAreaView className="flex-1 bg-card">
      {/* 뒤로가기 */}
      <TouchableOpacity
        className="absolute top-[52px] left-5 z-10 p-1"
        onPress={goBack}
        accessibilityRole="button"
        accessibilityLabel="뒤로"
      >
        <Text className="text-[32px] text-foreground leading-9">‹</Text>
      </TouchableOpacity>

      {/* 타이틀 */}
      <View className="items-center py-5 border-b border-input">
        <Text className="text-[17px] font-semibold text-foreground">여유시간 설정</Text>
      </View>

      {/* 안내 텍스트 */}
      <View className="mt-12 px-8 items-center">
        <Text className="text-lg font-bold text-foreground mb-3 text-center">여유시간을 설정해주세요.</Text>
        <Text className="text-sm text-mutedForeground text-center leading-[22px]">
          이 시간은 사용자가 실제로 나갈 준비를 하는{'\n'}
          준비시간 및 여유시간에 해당됩니다.
        </Text>
      </View>

      {/* 시간 선택 영역 */}
      <View className="flex-row items-center justify-center mt-14 gap-7">
        <TouchableOpacity
          className={`w-[52px] h-[52px] rounded-full border-[1.5px] items-center justify-center ${
            minutes <= 5 ? 'border-border' : 'border-foreground'
          }`}
          onPress={handleMinus}
          disabled={minutes <= 5}
        >
          <Text className={`text-2xl leading-7 ${minutes <= 5 ? 'text-border' : 'text-foreground'}`}>－</Text>
        </TouchableOpacity>

        <View className="flex-row items-end gap-1 min-w-[120px] justify-center">
          <Text className="text-[64px] font-bold text-foreground leading-[72px]">{minutes}</Text>
          <Text className="text-[22px] font-medium text-mutedForeground mb-2.5">분</Text>
        </View>

        <TouchableOpacity
          className={`w-[52px] h-[52px] rounded-full border-[1.5px] items-center justify-center ${
            minutes >= 60 ? 'border-border' : 'border-foreground'
          }`}
          onPress={handlePlus}
          disabled={minutes >= 60}
        >
          <Text className={`text-2xl leading-7 ${minutes >= 60 ? 'text-border' : 'text-foreground'}`}>＋</Text>
        </TouchableOpacity>
      </View>

      {/* 빠른 선택 칩 */}
      <View className="flex-row justify-center gap-2 mt-9 px-6 flex-wrap">
        {[5, 10, 15, 20, 30].map((min) => (
          <TouchableOpacity
            key={min}
            className={`px-4 py-2 rounded-[20px] border-[1.5px] ${
              minutes === min ? 'border-primary bg-primary' : 'border-border bg-card'
            }`}
            onPress={() => setMinutes(min)}
          >
            <Text className={`text-sm font-medium ${minutes === min ? 'text-primaryForeground font-bold' : 'text-mutedForeground'}`}>
              {min}분
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* 완료 버튼 */}
      <View className="absolute bottom-10 left-0 right-0 items-center">
        <TouchableOpacity
          className={`rounded-3xl py-3.5 px-12 min-w-[140px] items-center ${
            loading ? 'bg-mutedForeground' : 'bg-primary'
          }`}
          onPress={handleComplete}
          disabled={loading}
        >
          {loading
            ? <ActivityIndicator color={colors.inverseText} />
            : <Text className="text-base font-bold text-primaryForeground">완료</Text>
          }
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
