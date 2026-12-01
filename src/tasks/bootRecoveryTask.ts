import { AppRegistry } from 'react-native';
import { reregisterReadyGeofences } from '@/src/tasks/readyGeofenceTask';
import { reregisterDepartingGeofences } from '@/src/tasks/departingGeofenceTask';
import { reregisterMovingGeofences } from '@/src/tasks/movingGeofenceTask';
import { maybeSyncGpsPolling } from '@/src/tasks/backgroundLocationTask';
import { alarmService } from '@/src/services/alarmService';
import { dlog } from '@/src/utils/deviceLogger';

// 재부팅 직후(BootReceiver)와 위치 서비스를 다시 켠 직후(ForegroundAlarmService) 네이티브
// (modules/foreground-service/android)가 깨우는 Headless JS 태스크 — FGS 알림은 네이티브가 이미
// 띄워뒀고, 여기서는 JS 쪽 영속 상태가 있어야만 되는 지오펜스·GPS 재등록을 처리한다. 지오펜스는 전부 "바뀐 게 있으면만 재등록"하는
// reconcile*이 아니라 무조건 재등록하는 reregister*를 쓴다 — 두 경우 모두 저장된 좌표가 그대로인
// 채로 OS 등록만 사라지는 상황이라, reconcile의 "바뀐 게 없으면 스킵" 로직으로는 못 고친다.
const GONOW_BOOT_RECOVERY_TASK = 'GonowBootRecovery';

async function bootRecoveryTask(): Promise<void> {
  dlog('BOOT', '[bootRecoveryTask] 시작');
  await Promise.allSettled([
    reregisterReadyGeofences(),
    reregisterDepartingGeofences(),
    reregisterMovingGeofences(),
  ]);
  // 네이티브가 띄워둔 FGS를 실제 상태 기준 문구로 갱신(또는 추적 대상이
  // 아예 없었다면 꺼준다 — 재부팅 전 FGS가 켜져 있었다는 네이티브 플래그만으로는 그 사이
  // 서버에서 알람이 삭제됐는지까지는 알 수 없음).
  await alarmService.syncForegroundService().catch(() => {});
  // 위 호출은 메모리 러너가 없으면 GPS를 끄므로, 폴링 대상은 그 뒤에 다시 켠다.
  await maybeSyncGpsPolling().catch(() => {});
  dlog('BOOT', '[bootRecoveryTask] 완료');
}

AppRegistry.registerHeadlessTask(GONOW_BOOT_RECOVERY_TASK, () => bootRecoveryTask);
