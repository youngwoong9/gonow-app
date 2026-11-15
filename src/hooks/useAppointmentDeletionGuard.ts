import { useEffect } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { useAppointmentStatusStore } from '@/src/store/appointmentStatusStore';

/**
 * 방장의 약속 삭제/추방 FCM 알림(appointmentStatusStore) 반응 — 그룹 알람의 목록/수정
 * 화면이 전부 각자 복붙해서 쓰던 effect를 한 곳으로 모은 것(2026-11-15, 분할 과정에서
 * 목록 화면에만 복붙이 빠져 카드가 안내 없이 사라지던 회귀가 있었음).
 *
 * appointmentId를 주면(수정 화면) 그 약속에 한정해서 반응하고 뒤로가기까지 수행하며,
 * 생략하면(목록 화면) 포커스 중일 때만 안내만 띄운다 — 수정 화면이 스택 위에 떠서 이미
 * 처리했다면 목록 화면은 포커스를 잃어 중복 알림이 안 뜬다.
 */
export function useAppointmentDeletionGuard(appointmentId?: number) {
  const router = useRouter();
  const isFocused = useIsFocused();
  const {
    deletedAppointmentId,
    setDeletedAppointmentId,
    removedAppointmentId,
    setRemovedAppointmentId,
  } = useAppointmentStatusStore();

  useEffect(() => {
    if (deletedAppointmentId == null) return;
    if (appointmentId != null) {
      if (deletedAppointmentId !== appointmentId) return;
      Alert.alert('약속 삭제', '방장님이 이 약속을 삭제했습니다.');
      setDeletedAppointmentId(null);
      router.back();
    } else {
      if (!isFocused) return;
      Alert.alert('약속 삭제', '방장님이 이 약속을 삭제했습니다.');
      setDeletedAppointmentId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deletedAppointmentId, appointmentId, isFocused]);

  useEffect(() => {
    if (removedAppointmentId == null) return;
    if (appointmentId != null) {
      if (removedAppointmentId !== appointmentId) return;
      Alert.alert('약속 추방', '방장님이 이 약속에서 내보냈습니다.');
      setRemovedAppointmentId(null);
      router.back();
    } else {
      if (!isFocused) return;
      Alert.alert('약속 추방', '방장님이 이 약속에서 내보냈습니다.');
      setRemovedAppointmentId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removedAppointmentId, appointmentId, isFocused]);
}
