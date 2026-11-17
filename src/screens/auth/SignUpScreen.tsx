import { useThemeColors } from '@/src/hooks/useThemeColors';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { createAuthApi } from '@/src/api/auth';
import { useAppNavigation } from '@/src/navigation';
import { useSignUpStore } from '@/src/store/signUpStore';

const authApi = createAuthApi();

type FieldStatus = 'idle' | 'checking' | 'ok' | 'error';

// 온보딩 1단계: 닉네임
export default function SignUpScreen() {
  const colors = useThemeColors();
  const { goBack, goToHomeAddressSetup } = useAppNavigation();
  const setStoredNickname = useSignUpStore((s) => s.setNickname);
  const resetSignUp = useSignUpStore((s) => s.reset);

  // 가입 토큰 만료 후 재로그인으로 돌아와도 입력값이 유지되도록 store에서 초기화 — 중복확인은 다시 돈다
  const [nickname, setNickname] = useState(() => useSignUpStore.getState().nickname);
  const [nicknameStatus, setNicknameStatus] = useState<FieldStatus>('idle');
  const [nicknameMsg, setNicknameMsg] = useState('');

  const nicknameDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // 입력이 바뀌는 즉시 이전 결과를 버린다 — 디바운스 동안 옛 'ok'로 다음 단계에 넘어가지 않게
    setNicknameStatus('idle');
    setNicknameMsg('');
    if (!nickname) return;

    // 늦게 도착한 이전 입력의 응답이 현재 결과를 덮어쓰지 않게 한다
    let stale = false;
    nicknameDebounceRef.current = setTimeout(async () => {
      setNicknameStatus('checking');
      try {
        const res = await authApi.checkNickname(nickname);
        if (stale) return;
        setNicknameStatus(res.data.exists ? 'error' : 'ok');
        setNicknameMsg(res.message);
      } catch {
        if (stale) return;
        setNicknameStatus('error');
        setNicknameMsg('닉네임 확인에 실패했습니다.');
      }
    }, 500);
    return () => {
      stale = true;
      if (nicknameDebounceRef.current) clearTimeout(nicknameDebounceRef.current);
    };
  }, [nickname]);

  // 로그인 화면으로 나가면 온보딩을 그만둔 것이므로 입력값을 비운다
  const handleExit = useCallback(() => {
    resetSignUp();
    goBack();
  }, [resetSignUp, goBack]);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        handleExit();
        return true;
      });
      return () => sub.remove();
    }, [handleExit]),
  );

  const canProceed = nicknameStatus === 'ok';

  const handleNext = () => {
    if (!canProceed) return;
    setStoredNickname(nickname);
    goToHomeAddressSetup();
  };

  return (
    <SafeAreaView className="flex-1 bg-card">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        className="flex-1"
      >
        <ScrollView
          contentContainerClassName="px-8 pb-10"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* 뒤로가기 */}
          <TouchableOpacity className="mt-4 mb-2" onPress={handleExit} accessibilityRole="button" accessibilityLabel="뒤로">
            <Text className="text-[32px] text-foreground leading-9">‹</Text>
          </TouchableOpacity>

          {/* 타이틀 */}
          <Text className="text-[26px] font-bold text-foreground text-center mb-2">닉네임 설정</Text>
          <Text className="text-sm text-mutedForeground text-center mb-8">그룹 알람에서 다른 참가자에게 보이는 이름이에요.</Text>

          <View className="w-full">
            <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">닉네임</Text>
            <TextInput
              className={`w-full h-12 border-[1.5px] border-border rounded-lg px-4 text-sm text-foreground bg-card ${
                nicknameStatus === 'ok' ? 'border-success' : nicknameStatus === 'error' ? 'border-destructive' : ''
              }`}
              placeholder="12글자 이내로 입력하세요."
              placeholderTextColor={colors.mutedForeground}
              value={nickname}
              onChangeText={(t) => { if (t.length <= 12) setNickname(t); }}
              maxLength={12}
              autoFocus
            />
            {nicknameStatus === 'checking' ? (
              <Text className="text-xs text-mutedForeground mt-1">확인 중...</Text>
            ) : nicknameMsg ? (
              <Text className={`text-xs mt-1 ${nicknameStatus === 'ok' ? 'text-success' : 'text-destructive'}`}>
                {nicknameMsg}
              </Text>
            ) : null}
          </View>

          {/* 다음 버튼 */}
          <TouchableOpacity
            className={`w-full h-[52px] rounded-[28px] items-center justify-center mt-9 ${
              !canProceed ? 'bg-muted' : 'bg-primary'
            }`}
            onPress={handleNext}
            disabled={!canProceed}
          >
            <Text className={`text-base font-bold ${!canProceed ? 'text-foreground' : 'text-primaryForeground'}`}>다음</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
