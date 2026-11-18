import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { loadSession, useAuthStore } from '@/src/store/authStore';
import { dlog } from '@/src/utils/deviceLogger';

export default function Index() {
  // AT는 1시간짜리라 로그인 여부는 RT 기준으로 본다. 서버 기준 유효성은 _layout.tsx의 프로필 조회가
  // 확인하고, 세션이 확정 만료면 client.ts가 정리 후 로그인 화면으로 보낸다(여기서 기다리지 않음).
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    loadSession()
      .catch((e) => dlog('AUTH', `[index] 세션 복원 실패: ${String(e)}`))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <View />;
  if (refreshToken) return <Redirect href="/(tabs)" />;
  return <Redirect href="/(auth)/login" />;
}
