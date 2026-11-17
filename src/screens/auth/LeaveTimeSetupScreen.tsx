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
import { createAuthApi, SIGNUP_TOKEN_EXPIRED } from '@/src/api/auth';
import { getErrorMessage } from '@/src/api/client';
import { startLoginSession } from '@/src/services/loginSession';
import { useSignUpStore } from '@/src/store/signUpStore';
import { dlog } from '@/src/utils/deviceLogger';

const authApi = createAuthApi();

// 온보딩 3단계(마지막): 여유시간 → 가입 완료
export default function LeaveTimeSetupScreen() {
  const colors = useThemeColors();
  const { goBack, goToLogin, goToPermissionSetup } = useAppNavigation();
  // 다음 버튼이 없는 화면이라 값이 바뀔 때마다 store에 바로 저장 — 뒤로 갔다 와도 유지된다
  const minutes = useSignUpStore((s) => s.preparationTime);
  const setMinutes = useSignUpStore((s) => s.setPreparationTime);
  const [loading, setLoading] = useState(false);

  const handleMinus = () => {
    if (minutes > 10) setMinutes(minutes - 10);
  };

  const handlePlus = () => {
    if (minutes < 60) setMinutes(minutes + 10);
  };

  // 입력값은 남기고 가입 토큰만 버린다 — 재로그인하면 같은 값이 채워진 채로 온보딩을 다시 지난다
  const handleSignupTokenExpired = () => {
    useSignUpStore.getState().setSignupToken(null);
    Alert.alert(
      '가입 시간(30분)이 지났어요',
      '다시 로그인해주세요. 입력하신 내용은 그대로 남아 있어요.',
      [{ text: '확인', onPress: goToLogin }],
    );
  };

  const handleComplete = async () => {
    const { signupToken, nickname, home_name, home_address, home_lat, home_lng, reset } = useSignUpStore.getState();
    if (!signupToken) {
      handleSignupTokenExpired();
      return;
    }
    setLoading(true);
    try {
      const { data } = await authApi.signUp({
        signup_token: signupToken,
        nickname,
        home_name,
        home_address,
        home_lat,
        home_lng,
        preparation_time: minutes,
      });
      dlog('AUTH', `[LeaveTimeSetup] 회원가입 완료 — memberId:${data.member_id}`);
      await startLoginSession(data, { restoreAlarms: false });
      reset();
      goToPermissionSetup();
    } catch (e: any) {
      dlog('AUTH', `[LeaveTimeSetup] 회원가입 실패 — code:${e?.code} ${String(e)}`);
      if (e?.code === SIGNUP_TOKEN_EXPIRED) {
        handleSignupTokenExpired();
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
            minutes <= 10 ? 'border-border' : 'border-foreground'
          }`}
          onPress={handleMinus}
          disabled={minutes <= 10}
        >
          <Text className={`text-2xl leading-7 ${minutes <= 10 ? 'text-border' : 'text-foreground'}`}>－</Text>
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
      <View className="gap-3 mt-9 px-6">
        {[[10, 20, 30], [40, 50, 60]].map((row) => (
          <View key={row[0]} className="flex-row justify-center gap-3">
            {row.map((min) => (
              <TouchableOpacity
                key={min}
                className={`w-[88px] py-3 items-center rounded-3xl border-[1.5px] ${
                  minutes === min ? 'border-primary bg-primary' : 'border-border bg-card'
                }`}
                onPress={() => setMinutes(min)}
              >
                <Text className={`text-base font-medium ${minutes === min ? 'text-primaryForeground font-bold' : 'text-mutedForeground'}`}>
                  {min}분
                </Text>
              </TouchableOpacity>
            ))}
          </View>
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
