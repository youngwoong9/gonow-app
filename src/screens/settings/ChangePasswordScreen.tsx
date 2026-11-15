import { useThemeColors } from '@/src/hooks/useThemeColors';
import { createMembersApi } from '@/src/api/members';
import { getErrorMessage } from '@/src/api/client';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import {
    ActivityIndicator,
    Alert,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    Text,
    TextInput,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const membersApi = createMembersApi();

// 서버(PasswordUpdateRequest.newPassword)와 동일한 규칙: 공백 없는 영문/숫자/특수문자 8~64자
const PASSWORD_REGEX = /^[\x21-\x7E]{8,64}$/;

export default function ChangePasswordScreen() {
  const colors = useThemeColors();
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const isNewPasswordInvalid = newPassword.length > 0 && !PASSWORD_REGEX.test(newPassword);
  // 서버(MemberService.updatePassword)와 동일한 규칙 — 기존과 같은 비밀번호로는 변경 불가
  const isSamePassword =
    currentPassword.length > 0 && newPassword.length > 0 && currentPassword === newPassword;
  const isValid = currentPassword.trim() && PASSWORD_REGEX.test(newPassword) && confirmPassword.trim();
  const isMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  const handleSave = async () => {
    if (!isValid || isMismatch || isSamePassword) return;
    setLoading(true);
    try {
      await membersApi.updatePassword(currentPassword, newPassword);
      router.back();
    } catch (e) {
      Alert.alert('변경 실패', getErrorMessage(e, '현재 비밀번호를 확인해주세요.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-card">
      {/* 헤더 */}
      {/* space-between이어야 backButton이 왼쪽 끝에 고정되고, 양쪽 폭이 같은 backButton/스페이서
          사이에서 title만 진짜 정중앙에 온다 — center로 두면 셋을 한 묶음으로 가운데 몰아버려서
          backButton까지 화면 중앙 쪽으로 끌려온다(2026-08-25, 앞선 수정에서 놓친 부분). */}
      <View className="flex-row items-center justify-between py-4 px-4 border-b border-input">
        {/* absolute로 빼면 header의 justifyContent:'center' 계산에서 backButton이 빠져서, 제목이
            오른쪽 스페이서(width:34) 폭만큼 왼쪽으로 치우쳐 보이는 버그가 있었다(2026-08-25 발견). */}
        <TouchableOpacity className="p-1" onPress={() => router.back()}>
          <Feather name="chevron-left" size={26} className="text-foreground" />
        </TouchableOpacity>
        <Text className="text-[17px] font-semibold text-foreground">비밀번호 변경</Text>
        <View style={{ width: 34 }} />
      </View>

      {/* 입력창 3개가 세로로 쌓여있어, 아래쪽 "새 비밀번호 확인" 포커스 시 키보드에 가려질 수
          있었다(2026-08-25 발견) — KeyboardAvoidingView + ScrollView로 감싸서 포커스된
          입력창으로 자동 스크롤되게 한다(LoginScreen.tsx 등과 동일 패턴). */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} className="flex-1">
        <ScrollView contentContainerClassName="px-6 mt-8" keyboardShouldPersistTaps="handled">
          <Text className="text-[15px] font-medium text-foreground mb-6">새로운 비밀번호를 입력해주세요.</Text>

          <Text className="text-[13px] font-medium text-mutedForeground mb-2">현재 비밀번호</Text>
          <TextInput
            className="bg-input rounded-[10px] px-4 py-3.5 text-sm text-foreground mb-4"
            placeholder=""
            placeholderTextColor={colors.mutedForeground}
            value={currentPassword}
            onChangeText={setCurrentPassword}
            secureTextEntry
          />

          <Text className="text-[13px] font-medium text-mutedForeground mb-2">새 비밀번호</Text>
          <TextInput
            className={`bg-input rounded-[10px] px-4 py-3.5 text-sm text-foreground mb-4 ${
              (isNewPasswordInvalid || isSamePassword) ? 'border-[1.5px] border-destructive' : ''
            }`}
            placeholder=""
            placeholderTextColor={colors.mutedForeground}
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
          />
          {isNewPasswordInvalid && (
            <Text className="text-xs text-destructive mt-[-12px] mb-3">공백 없는 영문/숫자/특수문자로 8~64자여야 합니다.</Text>
          )}
          {!isNewPasswordInvalid && isSamePassword && (
            <Text className="text-xs text-destructive mt-[-12px] mb-3">기존 비밀번호와 다른 비밀번호를 입력해주세요.</Text>
          )}

          <Text className="text-[13px] font-medium text-mutedForeground mb-2">새 비밀번호 확인</Text>
          <TextInput
            className={`bg-input rounded-[10px] px-4 py-3.5 text-sm text-foreground mb-4 ${
              isMismatch ? 'border-[1.5px] border-destructive' : ''
            }`}
            placeholder=""
            placeholderTextColor={colors.mutedForeground}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
          />
          {isMismatch && (
            <Text className="text-xs text-destructive mt-[-12px] mb-3">비밀번호가 일치하지 않습니다.</Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      {/* 저장 버튼 */}
      <View className="absolute left-0 right-0 items-center ios:bottom-12 android:bottom-8">
        <TouchableOpacity
          className={`rounded-3xl py-3.5 px-12 ${
            (!isValid || isMismatch || isSamePassword || loading) ? 'bg-muted' : 'bg-primary'
          }`}
          onPress={handleSave}
          disabled={!isValid || isMismatch || isSamePassword || loading}
          activeOpacity={0.7}
        >
          {loading
            ? <ActivityIndicator color={colors.inverseText} />
            : <Text className={`text-base font-bold ${(!isValid || isMismatch || isSamePassword) ? 'text-foreground' : 'text-primaryForeground'}`}>저장</Text>
          }
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
