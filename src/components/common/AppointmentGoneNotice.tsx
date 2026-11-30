import { dismissAllIfPossible } from '@/src/navigation/useAppNavigation';
import { subscribeAppointmentGone } from '@/src/services/alarmEvents';
import { dlog } from '@/src/utils/deviceLogger';
import { useGlobalSearchParams } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert } from 'react-native';

const NOTICES = {
  deleted: ['약속 삭제', '방장님이 약속을 삭제했습니다.'],
  removed: ['약속 추방', '방장님이 약속에서 내보냈습니다.'],
} as const;

// 루트에 한 번만 둔다. 보고 있던 화면이 그 약속의 것이면 첫 화면까지 닫는다(후보 → 동선처럼 겹쳐 있을 수 있다).
export function AppointmentGoneNotice() {
  const { appointmentId } = useGlobalSearchParams<{ appointmentId?: string }>();
  const viewingRef = useRef(appointmentId);
  useEffect(() => { viewingRef.current = appointmentId; }, [appointmentId]);

  useEffect(() => subscribeAppointmentGone((goneId, reason) => {
    const viewing = Number(viewingRef.current) === goneId;
    dlog('FOREGROUND', `[AppointmentGone] appointmentId:${goneId} reason:${reason} 화면 닫기:${viewing}`);
    if (viewing) dismissAllIfPossible();
    const [title, message] = NOTICES[reason];
    Alert.alert(title, message);
  }), []);

  return null;
}
