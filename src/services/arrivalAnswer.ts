import { createAppointmentsApi } from '@/src/api/appointments';
import { createJourneysApi } from '@/src/api/journeys';
import { completeArrival, isPermanentLocationFailure } from '@/src/tasks/backgroundLocationTask';
import { dlog } from '@/src/utils/deviceLogger';
import { alarmKeyFromNotificationData } from '@/src/utils/notifications';
import notifee from '@notifee/react-native';

// 도착 확인 알림의 "예/아니오". 일시적으로 실패하면 알림을 남겨 다시 누를 수 있게 한다.
export async function handleArrivalAnswer(actionId: 'arrival-yes' | 'arrival-no', notifId: string, data: Record<string, unknown> | undefined): Promise<void> {
  const key = alarmKeyFromNotificationData(data);
  if (actionId === 'arrival-no' || !key) {
    await notifee.cancelNotification(notifId);
    return;
  }
  dlog('NEARDEST', `도착확인 YES버튼 — key:${key}`);
  try {
    if (data?.journeyId) await createJourneysApi().arrive(Number(data.journeyId));
    else await createAppointmentsApi().arriveParticipant(Number(data?.appointmentId));
  } catch (e: any) {
    dlog('NEARDEST', `도착확인 실패 — key:${key} status:${e?.status} error:${e?.message ?? e}`);
    // 서버가 거절한 요청은 다시 눌러도 같다
    if (isPermanentLocationFailure(e)) await notifee.cancelNotification(notifId);
    return;
  }
  await notifee.cancelNotification(notifId);
  await completeArrival(key);
}
