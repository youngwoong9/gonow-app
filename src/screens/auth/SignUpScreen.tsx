import { useThemeColors } from '@/src/hooks/useThemeColors';
import React, { useEffect, useRef, useState } from 'react';
import {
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

// 서버(SignupRequest.password)와 동일한 규칙: 공백 없는 영문/숫자/특수문자 8~64자
const PASSWORD_REGEX = /^[\x21-\x7E]{8,64}$/;

// 형식이 틀린 채로 중복확인 API를 호출하지 않도록 하는 사전 체크(정밀한 검증은 서버 @Email이 최종 담당)
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FieldStatus = 'idle' | 'checking' | 'ok' | 'error';

export default function SignUpScreen() {
  const colors = useThemeColors();
  const { goBack, goToEmailVerify } = useAppNavigation();
  const setBasicInfo = useSignUpStore((s) => s.setBasicInfo);

  const [email, setEmail] = useState('');
  const [emailStatus, setEmailStatus] = useState<FieldStatus>('idle');
  const [emailMsg, setEmailMsg] = useState('');

  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');

  const [nickname, setNickname] = useState('');
  const [nicknameStatus, setNicknameStatus] = useState<FieldStatus>('idle');
  const [nicknameMsg, setNicknameMsg] = useState('');

  const emailDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (emailDebounceRef.current) clearTimeout(emailDebounceRef.current);
    if (!email) { setEmailStatus('idle'); setEmailMsg(''); return; }
    if (!EMAIL_REGEX.test(email)) {
      setEmailStatus('error');
      setEmailMsg('올바른 이메일 형식이 아닙니다.');
      return;
    }
    setEmailStatus('idle'); setEmailMsg('');
    emailDebounceRef.current = setTimeout(async () => {
      setEmailStatus('checking');
      try {
        const res = await authApi.checkEmail(email);
        setEmailStatus(res.data.exists ? 'error' : 'ok');
        setEmailMsg(res.message);
      } catch {
        setEmailStatus('error');
        setEmailMsg('이메일 확인에 실패했습니다.');
      }
    }, 500);
    return () => { if (emailDebounceRef.current) clearTimeout(emailDebounceRef.current); };
  }, [email]);

  const nicknameDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!nickname) { setNicknameStatus('idle'); setNicknameMsg(''); return; }
    if (nicknameDebounceRef.current) clearTimeout(nicknameDebounceRef.current);
    nicknameDebounceRef.current = setTimeout(async () => {
      setNicknameStatus('checking');
      try {
        const res = await authApi.checkNickname(nickname);
        setNicknameStatus(res.data.exists ? 'error' : 'ok');
        setNicknameMsg(res.message);
      } catch {
        setNicknameStatus('error');
        setNicknameMsg('닉네임 확인에 실패했습니다.');
      }
    }, 500);
    return () => { if (nicknameDebounceRef.current) clearTimeout(nicknameDebounceRef.current); };
  }, [nickname]);

  const isPasswordInvalid = password.length > 0 && !PASSWORD_REGEX.test(password);

  const canProceed =
    emailStatus === 'ok' &&
    nicknameStatus === 'ok' &&
    PASSWORD_REGEX.test(password) &&
    password === passwordConfirm;

  const handleNext = () => {
    if (!canProceed) return;
    setBasicInfo({ email, password, nickname });
    goToEmailVerify();
  };

  const baseInput = 'w-full h-12 border-[1.5px] border-border rounded-lg px-4 text-sm text-foreground bg-card';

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
          <TouchableOpacity className="mt-4 mb-2" onPress={goBack} accessibilityRole="button" accessibilityLabel="뒤로">
            <Text className="text-[32px] text-foreground leading-9">‹</Text>
          </TouchableOpacity>

          {/* 타이틀 */}
          <Text className="text-[26px] font-bold text-foreground text-center mb-8">회원가입</Text>

          {/* 폼 */}
          <View className="w-full">
            <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">E-mail</Text>
            <TextInput
              className={`${baseInput} ${
                emailStatus === 'ok' ? 'border-success' : emailStatus === 'error' ? 'border-destructive' : ''
              }`}
              placeholder="email@email.com"
              placeholderTextColor={colors.mutedForeground}
              value={email}
              onChangeText={(t) => setEmail(t)}
              keyboardType="email-address"
              autoCapitalize="none"
            />
            {emailMsg ? (
              <Text className={`text-xs mt-1 ${emailStatus === 'ok' ? 'text-success' : 'text-destructive'}`}>
                {emailStatus === 'checking' ? '확인 중...' : emailMsg}
              </Text>
            ) : null}
            {emailStatus === 'checking' && (
              <Text className="text-xs text-mutedForeground mt-1">확인 중...</Text>
            )}

            <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">비밀번호</Text>
            <TextInput
              className={`${baseInput} ${isPasswordInvalid ? 'border-destructive' : ''}`}
              placeholder="비밀번호"
              placeholderTextColor={colors.mutedForeground}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
            />
            {isPasswordInvalid && (
              <Text className="text-xs text-destructive mt-1">공백 없는 영문/숫자/특수문자로 8~64자여야 합니다.</Text>
            )}

            <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">비밀번호 확인</Text>
            <TextInput
              className={`${baseInput} ${
                passwordConfirm.length > 0 && password !== passwordConfirm
                  ? 'border-destructive'
                  : passwordConfirm.length > 0 && password === passwordConfirm
                    ? 'border-success'
                    : ''
              }`}
              placeholder="비밀번호 확인"
              placeholderTextColor={colors.mutedForeground}
              value={passwordConfirm}
              onChangeText={setPasswordConfirm}
              secureTextEntry
            />
            {passwordConfirm.length > 0 && password !== passwordConfirm && (
              <Text className="text-xs text-destructive mt-1">비밀번호가 일치하지 않습니다.</Text>
            )}

            <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">닉네임</Text>
            <TextInput
              className={`${baseInput} ${
                nicknameStatus === 'ok' ? 'border-success' : nicknameStatus === 'error' ? 'border-destructive' : ''
              }`}
              placeholder="12글자 이내로 입력하세요."
              placeholderTextColor={colors.mutedForeground}
              value={nickname}
              onChangeText={(t) => { if (t.length <= 12) setNickname(t); }}
              maxLength={12}
            />
            {nicknameMsg ? (
              <Text className={`text-xs mt-1 ${nicknameStatus === 'ok' ? 'text-success' : 'text-destructive'}`}>
                {nicknameMsg}
              </Text>
            ) : null}
            {nicknameStatus === 'checking' && (
              <Text className="text-xs text-mutedForeground mt-1">확인 중...</Text>
            )}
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
