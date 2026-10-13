import { AppRegistry } from 'react-native';
import { reregisterReadyGeofences } from '@/src/tasks/readyGeofenceTask';
import { reregisterDepartingGeofences } from '@/src/tasks/departingGeofenceTask';
import { reregisterMovingGeofences } from '@/src/tasks/movingGeofenceTask';
import { reregisterNearDestGeofences } from '@/src/tasks/nearDestGeofenceTask';
import { maybeSyncGpsPolling } from '@/src/tasks/backgroundLocationTask';
import { alarmService } from '@/src/services/alarmService';
import { dlog } from '@/src/utils/deviceLogger';

// 재부팅 직후 네이티브 BootReceiver(modules/foreground-service/android)가 깨우는 Headless JS
// 태스크 — FGS 알림 자체는 BootReceiver가 이미 네이티브에서 복구해뒀고(기본 문구로), 여기서는
// 그 복구만으로는 안 되는 부분(지오펜스·GPS 재등록은 JS 쪽 영속 상태를 읽어야 해서 네이티브
// 단독으로는 불가능)을 마저 처리한다. 4개 지오펜스 전부 "바뀐 게 있으면만 재등록"하는
// reconcile*이 아니라 무조건 재등록하는 reregister*를 쓴다 — 재부팅은 저장된 좌표가 그대로인
// 채로 OS 등록만 사라지는 상황이라, reconcile의 "바뀐 게 없으면 스킵" 로직으로는 못 고친다.
const GONOW_BOOT_RECOVERY_TASK = 'GonowBootRecovery';

async function bootRecoveryTask(): Promise<void> {
  dlog('BOOT', '[bootRecoveryTask] 시작');
  await Promise.allSettled([
    reregisterReadyGeofences(),
    reregisterDepartingGeofences(),
    reregisterMovingGeofences(),
    reregisterNearDestGeofences(),
  ]);
  await maybeSyncGpsPolling().catch(() => {});
  // BootReceiver가 기본 문구로 띄워둔 FGS를 실제 상태 기준 문구로 갱신(또는 추적 대상이
  // 아예 없었다면 꺼준다 — 재부팅 전 FGS가 켜져 있었다는 네이티브 플래그만으로는 그 사이
  // 서버에서 알람이 삭제됐는지까지는 알 수 없음).
  await alarmService.syncForegroundService().catch(() => {});
  dlog('BOOT', '[bootRecoveryTask] 완료');
}

AppRegistry.registerHeadlessTask(GONOW_BOOT_RECOVERY_TASK, () => bootRecoveryTask);
