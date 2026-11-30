import * as TaskManager from 'expo-task-manager';
import { AppState } from 'react-native';
import { handlePushEvent } from '@/src/services/pushEvents';
import { dlog } from '@/src/utils/deviceLogger';

export const BACKGROUND_ALARM_TASK = 'BACKGROUND-ALARM-TASK';

// 모듈 로드 시 태스크 정의 (registerTaskAsync 전에 반드시 실행돼야 함)
TaskManager.defineTask(BACKGROUND_ALARM_TASK, async ({ data, error }) => {
  dlog('FCM', '[BACKGROUND_ALARM_TASK] fired');
  if (error) {
    dlog('FCM', `[BACKGROUND_ALARM_TASK] error: ${JSON.stringify(error)}`);
    return;
  }

  // 포그라운드면 _layout.tsx의 fcmSub가 처리하므로 백그라운드 태스크는 빠짐
  if (AppState.currentState === 'active') {
    dlog('FCM', '[BACKGROUND_ALARM_TASK] 포그라운드 상태 — fcmSub가 처리하므로 skip');
    return;
  }

  const fcmData = (data as any)?.data as Record<string, unknown> | undefined;
  if (!fcmData) return;
  await handlePushEvent(fcmData, false);
});
