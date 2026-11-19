import { resetToMainTabs } from '@/src/navigation/useAppNavigation';
import { setPendingCandidatesTarget } from '@/src/utils/pendingCandidatesDeepLink';
import { cancelStagedAlarms } from '@/src/utils/notifications';
import DepartureAlarmNative from '@/modules/departure-alarm-native';
import type { AlarmCardType } from '@/src/utils/alarmTypeMeta';
import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

/**
 * gonow://departure-alarm?kind=...&id=... 전용 착지 화면 — 2차 출발 알람 알림(또는 잠금
 * 상태 DepartureAlarmActivity.kt)의 "경로 보기" 버튼이 보내는 딥링크다. 이 파일이 없으면
 * expo-router가 "일치하는 라우트 없음"으로 판단해 Unmatched Route 화면부터 보여준다
 * (join.tsx와 동일한 이유, 그쪽 주석 참고).
 */
export default function DepartureAlarmRedirectScreen() {
  const { kind, id } = useLocalSearchParams<{ kind?: AlarmCardType; id?: string }>();

  useEffect(() => {
    (async () => {
      // 경로 보기로 앱 내부에 들어왔다는 것 자체가 "확인했다"는 뜻이므로, 이 알람의 소리를
      // 멈추고 남은 예약도 정리한다 — 안 하면 알림/풀스크린이 그대로 뜬 채 소리도 계속
      // 울린다(2026-09-21 실기기 확인). 다른 알람의 소리는 건드리지 않는다.
      if (kind && id) {
        const key = kind === 'group' ? `a_${id}` : `j_${id}`;
        DepartureAlarmNative.stopAlarmSound(key, true);
        // keepFingerprint:true — 안 하면 이후 GPS 폴링이 (변화 없는) 동일한 departureAlarmTime을
        // 다시 받았을 때 지문이 사라진 걸 "새로운 값"으로 오판해 2차를 곧바로 재등록해버린다
        // ("경로 보기를 눌렀는데 몇 초 뒤 알림이 다시 뜨는" 버그, 2026-09-21 실기기 확인).
        await cancelStagedAlarms(key, true);
        await setPendingCandidatesTarget({ kind, id: Number(id) });
      }
      resetToMainTabs();
    })();
  }, [kind, id]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator />
    </View>
  );
}
