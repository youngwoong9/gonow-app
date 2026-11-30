import { resetToMainTabs } from '@/src/navigation/useAppNavigation';
import { setPendingCandidatesTarget } from '@/src/utils/pendingCandidatesDeepLink';
import { acknowledgeSecondAlarm } from '@/src/utils/notifications';
import { dlog } from '@/src/utils/deviceLogger';
import type { AlarmCardType } from '@/src/utils/alarmTypeMeta';
import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

/**
 * gonow://departure-alarm?kind=...&id=... 딥링크(잠금 화면 DepartureAlarmActivity.kt의 "경로 보기")의
 * 유일한 처리 지점. 이 파일이 없으면 expo-router가 Unmatched Route 화면을 보여준다.
 */
export default function DepartureAlarmRedirectScreen() {
  const { kind, id } = useLocalSearchParams<{ kind?: AlarmCardType; id?: string }>();

  useEffect(() => {
    (async () => {
      try {
        if (kind && id) {
          dlog('FOREGROUND', `[알람] 2차 네이티브 화면 딥링크 — kind:${kind} id:${id} → 카드 화면 이동`);
          await acknowledgeSecondAlarm(kind === 'group' ? `a_${id}` : `j_${id}`);
          await setPendingCandidatesTarget({ kind, id: Number(id) });
        }
      } catch (e) {
        dlog('FOREGROUND', `[알람] 2차 딥링크 처리 실패: ${e}`);
      } finally {
        resetToMainTabs();
      }
    })();
  }, [kind, id]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator />
    </View>
  );
}
