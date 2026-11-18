import { login as kakaoSdkLogin } from '@react-native-seoul/kakao-login';
import React, { useState } from 'react';
import { Alert, Image, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { createAuthApi } from '@/src/api/auth';
import { getErrorMessage } from '@/src/api/client';
import { useAppNavigation } from '@/src/navigation';
import { startLoginSession } from '@/src/services/loginSession';
import { useSignUpStore } from '@/src/store/signUpStore';
import { dlog } from '@/src/utils/deviceLogger';
import { useDoubleBackToExit } from '@/src/hooks/useDoubleBackToExit';

const authApi = createAuthApi();

function isUserCancelled(e: unknown): boolean {
  return /cancel/i.test(e instanceof Error ? e.message : String(e));
}

export default function LoginScreen() {
  const { goToMainTabs, goToSignUp } = useAppNavigation();
  // 로그아웃/세션만료 시 dismissAll()로 스택을 비우고 나면 이 화면이 최상위(root)가 되므로
  // 캘린더 화면과 같은 종료 안내 UX를 적용한다.
  useDoubleBackToExit();
  const [loading, setLoading] = useState(false);

  const handleKakaoLogin = async () => {
    try {
      // ① 카카오 SDK 로그인(카카오톡 → 없으면 카카오계정) → OIDC ID 토큰
      let idToken: string | undefined;
      try {
        idToken = (await kakaoSdkLogin()).idToken;
      } catch (e) {
        if (isUserCancelled(e)) {
          dlog('AUTH', '[LoginScreen] 카카오 로그인 사용자 취소');
          return;
        }
        throw e;
      }
      if (!idToken) {
        // 카카오 콘솔에서 OpenID Connect가 꺼져 있으면 ID 토큰 없이 로그인만 성공한다
        dlog('AUTH', '[LoginScreen] 카카오 응답에 idToken 없음');
        Alert.alert('로그인 실패', '카카오 인증 정보를 받지 못했습니다. 다시 시도해주세요.');
        return;
      }

      // 로딩은 서버 호출부터만 — 웹 로그인을 끝내지 않고 앱으로 돌아오면 SDK가 영영 응답하지 않아 버튼이 잠긴다
      setLoading(true);

      // ② 서버 검증 → 기존 회원이면 토큰, 신규 회원이면 가입 토큰
      let { data } = await authApi.kakaoLogin(idToken);
      if ('requires_device_switch_confirm' in data) {
        dlog('AUTH', '[LoginScreen] 다른 기기에 로그인 중 — 사용자 확인');
        if (!(await askDeviceSwitch())) {
          dlog('AUTH', '[LoginScreen] 기기 전환 취소');
          return;
        }
        // 카카오 로그인을 다시 띄우지 않고 같은 ID 토큰으로 재요청 — 서버 검증은 만료 시간만 본다
        ({ data } = await authApi.kakaoLogin(idToken, true));
        if ('requires_device_switch_confirm' in data) throw new Error('기기 전환 확인 후에도 로그인되지 않았습니다.');
      }
      const signUpStore = useSignUpStore.getState();

      if (data.is_new_member) {
        dlog('AUTH', '[LoginScreen] 신규 회원 — 온보딩 시작');
        // 가입 토큰 만료로 돌아온 경우 이전 입력값은 store에 남아 있어 그대로 채워진다
        signUpStore.setSignupToken(data.signup_token);
        goToSignUp();
        return;
      }

      dlog('AUTH', `[LoginScreen] 기존 회원 로그인 — memberId:${data.member_id}`);
      signUpStore.reset();
      await startLoginSession(data, { restoreAlarms: true });
      goToMainTabs();
    } catch (e) {
      dlog('AUTH', `[LoginScreen] 로그인 실패: ${String(e)}`);
      Alert.alert('로그인 실패', getErrorMessage(e, '잠시 후 다시 시도해주세요.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-card">
      <View className="flex-1 justify-center px-8">
        {/* 로고 */}
        <View className="items-center bg-input rounded-[20px] py-6 px-8 mb-16 self-center min-w-[200px]">
          <Text className="text-[52px] font-extrabold tracking-[-1.5px]">
            <Text className="text-foreground">go</Text>
            <Text className="text-personal">now</Text>
          </Text>
        </View>

        {/* 카카오 로그인 버튼 — 카카오가 배포한 표준 버튼 이미지(kr_large) 그대로 사용 */}
        <TouchableOpacity
          style={{ width: '100%', maxWidth: 336, alignSelf: 'center', opacity: loading ? 0.6 : 1 }}
          onPress={handleKakaoLogin}
          disabled={loading}
          accessibilityRole="button"
          accessibilityLabel="카카오 로그인"
        >
          <Image
            source={require('@/assets/images/kakao_login.png')}
            style={{ width: '100%', aspectRatio: 336 / 46 }}
            resizeMode="contain"
          />
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

function askDeviceSwitch(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      '다른 기기에서 로그인 중이에요',
      '이 기기에서 로그인하면 다른 기기는 로그아웃돼요.',
      [
        { text: '취소', style: 'cancel', onPress: () => resolve(false) },
        { text: '로그인', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
