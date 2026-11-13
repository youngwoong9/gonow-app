import { useThemeColors } from '@/src/hooks/useThemeColors';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { createAuthApi } from '@/src/api/auth';
import { getErrorMessage } from '@/src/api/client';
import { useAppNavigation } from '@/src/navigation';
import { getWebmailUrl } from '@/src/utils/webmail';

const authApi = createAuthApi();

// 서버(EmailVerificationService.RESEND_COOLDOWN)와 동일 — 버튼을 미리 비활성화해서
// "어차피 거부될 요청"을 안 보내는 용도. 실제 판정은 서버가 최종 담당.
const RESEND_COOLDOWN_SECONDS = 60;

// 서버(PasswordResetRequest.newPassword)와 동일한 규칙: 공백 없는 영문/숫자/특수문자 8~64자
const PASSWORD_REGEX = /^[\x21-\x7E]{8,64}$/;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 백엔드 EmailVerificationService.VERIFIED_GRACE(10분)와 동일한 로컬 추정값.
// newPassword 단계에서 실수로 뒤로가기를 눌러도 이미 인증된 상태면 코드 재입력 없이 넘어가게 하는 용도 —
// 회원가입(EmailVerifyScreen)과 달리 화면이 하나(스택 이동 없음)라 스토어 없이 로컬 state로만 충분하다.
const LOCAL_VERIFIED_GRACE_MS = 10 * 60 * 1000;

type Step = 'email' | 'code' | 'newPassword' | 'done';

export default function PasswordResetScreen() {
  const colors = useThemeColors();
  const { goBack, goToLogin } = useAppNavigation();

  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  // 알려진 이메일 서비스면 문구의 이메일 부분을 탭해서 웹메일로 바로 이동시켜준다(모르는 도메인이면 null).
  const webmailUrl = getWebmailUrl(email);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');

  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');

  // 인증 완료된 이메일/시각 — code 단계에서 재입력 없이 넘어갈 수 있는지 판단하는 데만 쓰는 로컬 추정값.
  // 실제 만료 판정은 서버(비밀번호 재설정 시점의 isRecentlyVerified())가 최종 담당.
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [verifiedAt, setVerifiedAt] = useState<number | null>(null);
  const alreadyVerified =
    verifiedEmail === email && verifiedAt !== null && Date.now() - verifiedAt < LOCAL_VERIFIED_GRACE_MS;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const sendCode = async () => {
    setErrorMsg('');
    try {
      await authApi.sendEmailVerification(email);
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setStep('code');
    } catch (e: any) {
      if (e?.code === 'EMAIL_RESEND_COOLDOWN' && e?.retryAfterSeconds != null) {
        // 직전에 이미 발송된 상태 — 에러로 취급하지 않고 코드 입력 단계로 넘겨서 이어서 진행
        setCooldown(e.retryAfterSeconds);
        setStep('code');
      } else {
        setErrorMsg(getErrorMessage(e, '인증코드 발송에 실패했습니다.'));
      }
    }
  };

  const handleSendCode = async () => {
    if (!EMAIL_REGEX.test(email) || sending) return;
    // 뒤로가기를 여러 번 거쳐도(code → email → code) 이메일이 그대로면 재발송/재인증 없이 바로 이어가도록.
    if (alreadyVerified) {
      setStep('code');
      return;
    }
    setSending(true);
    try {
      await sendCode();
    } finally {
      setSending(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setResending(true);
    try {
      await sendCode();
    } finally {
      setResending(false);
    }
  };

  const handleConfirmCode = async () => {
    if (code.length !== 6 || confirming) return;
    setConfirming(true);
    setErrorMsg('');
    try {
      await authApi.confirmEmailVerification(email, code);

      // 코드 확인(=이메일 소유 증명)까지 통과한 뒤라 계정 존재 여부를 알려줘도 안전한 시점 —
      // 새 비밀번호까지 입력시킨 뒤에야 걸러내지 않도록 여기서 바로 확인한다.
      try {
        const existsRes = await authApi.checkEmail(email);
        if (!existsRes.data.exists) {
          setErrorMsg('가입된 계정이 없습니다.');
          return;
        }
      } catch {
        // 존재 확인 자체가 실패해도(네트워크 오류 등) 막지 않고 통과시킨다 — 최종 안전망인
        // password-reset 호출이 어차피 다시 검증하므로, 여기서 오탐으로 막는 것보다 안전하다.
      }

      setVerifiedEmail(email);
      setVerifiedAt(Date.now());
      setStep('newPassword');
    } catch (e) {
      setErrorMsg(getErrorMessage(e, '인증코드 확인에 실패했습니다.'));
    } finally {
      setConfirming(false);
    }
  };

  // 인증 유효시간(10분)이 지나 재설정이 거부된 경우 등 — 처음(이메일 입력)부터 다시 시도.
  // verifiedEmail/verifiedAt은 일부러 안 지운다 — 이메일을 안 바꾸고 왔다 갔다 하는 거면
  // alreadyVerified가 그대로 유지돼야 재인증 없이 넘어갈 수 있음(email을 실제로 바꾸면
  // alreadyVerified 계산식(verifiedEmail === email)이 자연히 false가 되므로 그때만 새로 인증하면 됨).
  const restartFromEmail = () => {
    setStep('email');
    setCode('');
    setNewPassword('');
    setNewPasswordConfirm('');
    setErrorMsg('');
  };

  // newPassword 단계에서 뒤로가기 — 이미 인증된 상태라 code를 다시 입력할 필요는 없으므로
  // (code 자체는 확인 시 서버에서 이미 소진됨) 완전 초기화 대신 code 단계로 한 칸만 되돌아간다.
  const backToCode = () => {
    setStep('code');
    setErrorMsg('');
  };

  const canReset =
    PASSWORD_REGEX.test(newPassword) && newPassword === newPasswordConfirm && !resetting;

  const handleReset = async () => {
    if (!canReset) return;
    setResetting(true);
    setErrorMsg('');
    try {
      await authApi.resetPassword(email, newPassword);
      setStep('done');
    } catch (e) {
      setErrorMsg(getErrorMessage(e, '비밀번호 재설정에 실패했습니다.'));
    } finally {
      setResetting(false);
    }
  };

  const isPasswordInvalid = newPassword.length > 0 && !PASSWORD_REGEX.test(newPassword);

  return (
    <SafeAreaView className="flex-1 bg-card">
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        className="flex-1"
      >
        <View className="flex-1 px-8">
          {/* 뒤로가기 — 완료 화면에선 로그인으로 명확히 이동시키는 버튼만 노출 */}
          {step !== 'done' && (
            <TouchableOpacity
              className="mt-4 mb-2"
              onPress={step === 'email' ? goBack : step === 'code' ? restartFromEmail : backToCode}
              accessibilityRole="button"
              accessibilityLabel="뒤로"
            >
              <Text className="text-[32px] text-foreground leading-9">‹</Text>
            </TouchableOpacity>
          )}

          <Text className="text-[26px] font-bold text-foreground text-center mt-6 mb-3">비밀번호 찾기</Text>

          {step === 'email' && (
            <>
              <Text className="text-sm text-mutedForeground text-center leading-[22px] mb-8">가입하신 이메일로 인증코드를 보내드려요.</Text>
              <Text className="text-sm font-medium text-foreground mb-1.5">E-mail</Text>
              <TextInput
                className="w-full h-12 border-[1.5px] border-border rounded-lg px-4 text-sm text-foreground bg-card"
                placeholder="email@email.com"
                placeholderTextColor={colors.mutedForeground}
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoFocus
              />
              {errorMsg ? <Text className="text-xs text-destructive mt-2">{errorMsg}</Text> : null}
            </>
          )}

          {step === 'code' && alreadyVerified && (
            <Text className="text-sm text-mutedForeground text-center leading-[22px] mb-8">
              {email}은 이미 인증된 이메일이에요.{'\n'}바로 다음으로 진행할 수 있어요.
            </Text>
          )}

          {step === 'code' && !alreadyVerified && (
            <>
              <Text className="text-sm text-mutedForeground text-center leading-[22px] mb-8">
                {webmailUrl ? (
                  <Text className="text-foreground font-semibold underline" onPress={() => Linking.openURL(webmailUrl)}>
                    {email}
                  </Text>
                ) : (
                  email
                )}
                로 인증코드를 보냈어요.{'\n'}5분 이내에 입력해주세요.
              </Text>
              <TextInput
                className="w-full h-[52px] border-[1.5px] border-border rounded-lg px-4 text-xl tracking-[8px] text-center text-foreground bg-card"
                placeholder="6자리 코드 입력"
                placeholderTextColor={colors.mutedForeground}
                value={code}
                onChangeText={(t) => setCode(t.replace(/[^0-9]/g, '').slice(0, 6))}
                keyboardType="number-pad"
                maxLength={6}
                autoFocus
              />
              {errorMsg ? (
                <Text className="text-xs text-destructive mt-2 text-center">{errorMsg}</Text>
              ) : null}

              <TouchableOpacity
                className="items-center mt-5 py-2"
                onPress={handleResend}
                disabled={cooldown > 0 || resending}
              >
                {resending ? (
                  <ActivityIndicator size="small" color={colors.mutedForeground} />
                ) : (
                  <Text className={`text-sm font-medium ${cooldown > 0 ? 'text-mutedForeground' : 'text-foreground'}`}>
                    {cooldown > 0 ? `${cooldown}초 후 재전송 가능` : '인증코드 재전송'}
                  </Text>
                )}
              </TouchableOpacity>
            </>
          )}

          {step === 'newPassword' && (
            <>
              <Text className="text-sm text-mutedForeground text-center leading-[22px] mb-8">새로 사용할 비밀번호를 입력해주세요.</Text>
              <Text className="text-sm font-medium text-foreground mb-1.5">새 비밀번호</Text>
              <TextInput
                className={`w-full h-12 border-[1.5px] rounded-lg px-4 text-sm text-foreground bg-card ${
                  isPasswordInvalid ? 'border-destructive' : 'border-border'
                }`}
                placeholder="비밀번호"
                placeholderTextColor={colors.mutedForeground}
                value={newPassword}
                onChangeText={setNewPassword}
                secureTextEntry
              />
              {isPasswordInvalid && (
                <Text className="text-xs text-destructive mt-2">공백 없는 영문/숫자/특수문자로 8~64자여야 합니다.</Text>
              )}

              <Text className="text-sm font-medium text-foreground mb-1.5 mt-4">새 비밀번호 확인</Text>
              <TextInput
                className={`w-full h-12 border-[1.5px] rounded-lg px-4 text-sm text-foreground bg-card ${
                  newPasswordConfirm.length > 0 && newPassword !== newPasswordConfirm
                    ? 'border-destructive'
                    : 'border-border'
                }`}
                placeholder="비밀번호 확인"
                placeholderTextColor={colors.mutedForeground}
                value={newPasswordConfirm}
                onChangeText={setNewPasswordConfirm}
                secureTextEntry
              />
              {newPasswordConfirm.length > 0 && newPassword !== newPasswordConfirm && (
                <Text className="text-xs text-destructive mt-2">비밀번호가 일치하지 않습니다.</Text>
              )}
              {errorMsg ? <Text className="text-xs text-destructive mt-2">{errorMsg}</Text> : null}
            </>
          )}

          {step === 'done' && (
            <Text className="text-sm text-mutedForeground text-center leading-[22px] mb-8">비밀번호가 재설정됐어요.{'\n'}새 비밀번호로 로그인해주세요.</Text>
          )}
        </View>

        {/* 하단 버튼 — 단계별로 동작만 바뀜 */}
        <View className="px-8 pb-10">
          {step === 'email' && (
            <TouchableOpacity
              className={`w-full h-[52px] rounded-[10px] items-center justify-center ${
                !EMAIL_REGEX.test(email) ? 'bg-muted' : 'bg-inverseSurface'
              }`}
              onPress={handleSendCode}
              disabled={!EMAIL_REGEX.test(email) || sending}
            >
              {sending ? (
                <ActivityIndicator color={colors.inverseText} />
              ) : (
                <Text className="text-base font-semibold text-inverseText">인증코드 받기</Text>
              )}
            </TouchableOpacity>
          )}

          {step === 'code' && alreadyVerified && (
            <TouchableOpacity className="w-full h-[52px] bg-inverseSurface rounded-[10px] items-center justify-center" onPress={() => setStep('newPassword')}>
              <Text className="text-base font-semibold text-inverseText">다음</Text>
            </TouchableOpacity>
          )}

          {step === 'code' && !alreadyVerified && (
            <TouchableOpacity
              className={`w-full h-[52px] rounded-[10px] items-center justify-center ${
                code.length !== 6 ? 'bg-muted' : 'bg-inverseSurface'
              }`}
              onPress={handleConfirmCode}
              disabled={code.length !== 6 || confirming}
            >
              {confirming ? (
                <ActivityIndicator color={colors.inverseText} />
              ) : (
                <Text className="text-base font-semibold text-inverseText">확인</Text>
              )}
            </TouchableOpacity>
          )}

          {step === 'newPassword' && (
            <TouchableOpacity
              className={`w-full h-[52px] rounded-[10px] items-center justify-center ${
                !canReset ? 'bg-muted' : 'bg-inverseSurface'
              }`}
              onPress={handleReset}
              disabled={!canReset}
            >
              {resetting ? (
                <ActivityIndicator color={colors.inverseText} />
              ) : (
                <Text className="text-base font-semibold text-inverseText">비밀번호 재설정</Text>
              )}
            </TouchableOpacity>
          )}

          {step === 'done' && (
            <TouchableOpacity className="w-full h-[52px] bg-inverseSurface rounded-[10px] items-center justify-center" onPress={goToLogin}>
              <Text className="text-base font-semibold text-inverseText">로그인하러 가기</Text>
            </TouchableOpacity>
          )}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
