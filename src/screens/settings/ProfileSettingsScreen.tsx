import { useThemeStore, type ThemePreference } from '@/src/store/themeStore';
import { darkColors, lightColors } from '@/src/config/theme';
import { createMembersApi } from '@/src/api/members';
import { createAuthApi } from '@/src/api/auth';
import { endSession, goToLogin } from '@/src/services/loginSession';
import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { vars } from 'nativewind';
import React, { useCallback, useState } from 'react';
import {
  Alert,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const membersApi = createMembersApi();

const THEME_OPTIONS: { key: ThemePreference; label: string }[] = [
  { key: 'light', label: '라이트' },
  { key: 'dark', label: '다크' },
  { key: 'system', label: '시스템' },
];

// 이 화면만 global.css의 전역 캐스케이드(colorScheme.set() 후 네이티브 레벨에서 전파되는 데
// 고정 지연이 있음 — 2026-11-13 재검증: MainCalendarScreen의 불필요한 리렌더를 없앤 뒤에도
// 캐스케이드만 단독으로는 여전히 지연이 남아있어 로컬 오버라이드를 다시 채택)를 거치지 않고,
// 로컬 vars()로 즉시 반영한다. isDark는 themeStore.systemSnapshot(지연 검증까지 거친 값,
// themeStore.ts 상단 주석 참고)을 그대로 구독해서 계산한다.
function resolveThemeVars(isDark: boolean) {
  const colors = isDark ? darkColors : lightColors;
  return vars(Object.fromEntries(Object.entries(colors).map(([key, value]) => [`--${key}`, value])));
}

export default function ProfileSettingsScreen() {
  const router = useRouter();
  const [nickname, setNickname] = useState('');
  const themePreference = useThemeStore((s) => s.preference);
  const systemSnapshot = useThemeStore((s) => s.systemSnapshot);
  const setThemePreference = useThemeStore((s) => s.setPreference);
  const isDark = themePreference === 'system' ? systemSnapshot : themePreference === 'dark';

  useFocusEffect(
    useCallback(() => {
      membersApi.getMyProfile()
        .then((res) => setNickname(res.data.nickname))
        .catch(() => {});
    }, []),
  );

  const handleLogout = () => {
    Alert.alert('로그아웃', '정말 로그아웃 하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      {
        text: '로그아웃',
        style: 'destructive',
        onPress: async () => {
          try { await createAuthApi({ authenticated: true }).logout(); } catch {}
          // 저장소 삭제가 실패해도 화면은 로그인으로 보낸다 — 남은 토큰은 다음 로그인 때 덮어써진다
          await endSession().catch(() => {});
          goToLogin();
        },
      },
    ]);
  };

  const handleDeleteAccount = () => {
    Alert.alert('회원탈퇴', '정말 탈퇴하시겠습니까?\n탈퇴 시 모든 데이터가 삭제됩니다.', [
      { text: '취소', style: 'cancel' },
      {
        text: '탈퇴',
        style: 'destructive',
        onPress: () => {
          // TODO: 회원탈퇴 로직
          goToLogin();
        },
      },
    ]);
  };

  return (
    <SafeAreaView className="flex-1 bg-card" style={resolveThemeVars(isDark)}>
      {/* 닫기 버튼 */}
      <TouchableOpacity className="self-start p-4" onPress={() => router.back()}>
        <Feather name="x" size={24} className="text-foreground" />
      </TouchableOpacity>

      {/* 닉네임 */}
      <View className="items-center mt-4 mb-10">
        <Text className="text-2xl font-bold text-foreground">{nickname || '...'}</Text>
      </View>

      {/* 상단 버튼 그룹 */}
      <View className="px-6 mb-3 gap-2.5">
        <TouchableOpacity
          className="flex-row items-center gap-3 bg-input rounded-2xl py-4 px-4"
          onPress={() => router.push('/change-nickname')}
          activeOpacity={0.7}
        >
          <Feather name="user" size={17} className="text-personal" />
          <Text className="flex-1 text-[15px] font-semibold text-foreground">닉네임 변경</Text>
          <Feather name="chevron-right" size={16} className="text-mutedForeground" />
        </TouchableOpacity>

        <TouchableOpacity
          className="flex-row items-center gap-3 bg-input rounded-2xl py-4 px-4"
          onPress={() => router.push('/home-address')}
          activeOpacity={0.7}
        >
          <Feather name="home" size={17} className="text-personal" />
          <Text className="flex-1 text-[15px] font-semibold text-foreground">귀가지 설정</Text>
          <Feather name="chevron-right" size={16} className="text-mutedForeground" />
        </TouchableOpacity>

        <TouchableOpacity
          className="flex-row items-center gap-3 bg-input rounded-2xl py-4 px-4"
          onPress={() => router.push('/permission-setup')}
          activeOpacity={0.7}
        >
          <Feather name="shield" size={17} className="text-personal" />
          <Text className="flex-1 text-[15px] font-semibold text-foreground">권한 설정</Text>
          <Feather name="chevron-right" size={16} className="text-mutedForeground" />
        </TouchableOpacity>

        <TouchableOpacity
          className="flex-row items-center gap-3 bg-input rounded-2xl py-4 px-4"
          onPress={() => router.push('/alarm-sound-setup')}
          activeOpacity={0.7}
        >
          <Feather name="volume-2" size={17} className="text-personal" />
          <Text className="flex-1 text-[15px] font-semibold text-foreground">알림 소리</Text>
          <Feather name="chevron-right" size={16} className="text-mutedForeground" />
        </TouchableOpacity>

        {/* 화면 테마 — 라이트/다크/시스템 수동 전환 */}
        <View className="bg-input rounded-2xl py-4 px-4 gap-3">
          <View className="flex-row items-center gap-3">
            <Feather name="moon" size={17} className="text-personal" />
            <Text className="flex-1 text-[15px] font-semibold text-foreground">화면 테마</Text>
          </View>
          <View className="flex-row bg-card rounded-xl p-1 gap-1">
            {THEME_OPTIONS.map((opt) => {
              const selected = opt.key === themePreference;
              return (
                <TouchableOpacity
                  key={opt.key}
                  className={`flex-1 items-center justify-center py-2 rounded-lg ${selected ? 'bg-primary' : ''}`}
                  onPress={() => setThemePreference(opt.key)}
                  activeOpacity={0.7}
                >
                  <Text className={`text-[13px] ${selected ? 'text-primaryForeground font-bold' : 'text-mutedForeground font-semibold'}`}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </View>

      {/* 하단 버튼들 */}
      <View className="absolute bottom-12 left-6 right-6 gap-3">
        <TouchableOpacity
          className="flex-row items-center gap-3 bg-primary rounded-2xl py-4 px-4 justify-center"
          onPress={handleLogout}
          activeOpacity={0.7}
        >
          <Text className="text-[15px] font-medium text-primaryForeground text-center" style={{ flex: 0 }}>로그아웃</Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="bg-destructive rounded-3xl py-3.5 px-12 self-center"
          onPress={handleDeleteAccount}
          activeOpacity={0.7}
        >
          <Text className="text-base font-semibold text-inverseText">회원탈퇴</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
