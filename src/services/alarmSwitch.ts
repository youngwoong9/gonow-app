import type { Dispatch, SetStateAction } from 'react';
import { createAppointmentsApi } from '@/src/api/appointments';
import { alarmService } from '@/src/services/alarmService';
import { dlog } from '@/src/utils/deviceLogger';

type SwitchableAlarm = {
  id: string;
  enabled: boolean;
  definitionId?: number;
  journeyId?: number;
  appointmentId?: number;
};

// 그룹 스위치는 다른 참가자의 도착 알림 수신 여부(서버 발송 대상)만 바꾼다 — 내 추적·출발 알람은 건드리지 않는다.
async function saveGroupSwitch(appointmentId: number, enabled: boolean): Promise<boolean> {
  try {
    await createAppointmentsApi().toggleParticipantAlarm(appointmentId, enabled);
    return true;
  } catch (e: any) {
    dlog('FOREGROUND', `[alarmSwitch] 그룹 스위치 저장 실패 — appointmentId:${appointmentId} enabled:${enabled} reason:${e?.message ?? e}`);
    return false;
  }
}

function saveSwitch(alarm: SwitchableAlarm, enabled: boolean): Promise<boolean> | null {
  if (alarm.definitionId != null) return alarmService.toggleDefinition(alarm.definitionId, alarm.journeyId, enabled);
  if (alarm.appointmentId != null) return saveGroupSwitch(alarm.appointmentId, enabled);
  return null;
}

// 목록 카드의 스위치: 화면을 먼저 바꾸고, 저장에 실패하면 되돌린다.
export async function flipAlarmSwitch<T extends SwitchableAlarm>(setAlarms: Dispatch<SetStateAction<T[]>>, alarm: T): Promise<void> {
  const enabled = !alarm.enabled;
  const saved = saveSwitch(alarm, enabled);
  if (!saved) return;
  dlog('FOREGROUND', `[alarmSwitch] ${alarm.definitionId != null ? `definitionId:${alarm.definitionId}` : `appointmentId:${alarm.appointmentId}`} → enabled:${enabled}`);
  const show = (value: boolean) => setAlarms((prev) => prev.map((a) => (a.id === alarm.id ? { ...a, enabled: value } : a)));
  show(enabled);
  if (!(await saved)) show(!enabled);
}
