import { resetToMainTabs } from '@/src/navigation/useAppNavigation';
import { dlog } from '@/src/utils/deviceLogger';
import { setPendingInviteCode } from '@/src/utils/inviteDeepLink';
import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

/**
 * 그룹 초대 링크의 유일한 처리 지점. gonow://join?code=...(join.html의 intent:// 우회)와
 * https://gonow-api.uk/join?code=...(App Links) 둘 다 expo-router가 이 화면으로 보낸다.
 * 로그인 전에 받았을 수 있어 코드는 저장해 두고 MainCalendarScreen이 소비한다.
 */
export default function JoinRedirectScreen() {
  const { code } = useLocalSearchParams<{ code?: string }>();

  useEffect(() => {
    (async () => {
      const inviteCode = code?.trim();
      if (inviteCode) {
        dlog('FOREGROUND', `[inviteDeepLink] 초대코드 감지: ${inviteCode}`);
        await setPendingInviteCode(inviteCode).catch((e) => dlog('FOREGROUND', `[inviteDeepLink] 초대코드 저장 실패: ${e}`));
      }
      resetToMainTabs();
    })();
  }, [code]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator />
    </View>
  );
}
