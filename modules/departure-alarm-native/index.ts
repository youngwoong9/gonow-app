import { requireNativeModule } from 'expo-modules-core';

interface DepartureAlarmNativeModule {
  // json: {kind, id, deadlineTime, destination?} 형태의 JSON 문자열 —
  // DepartureAlarmActivity.kt가 RN/notifee를 전혀 거치지 않고 SharedPreferences에서
  // 직접 읽는다(잠금화면 자동실행 시 JS 초기화를 기다리지 않기 위함).
  setPendingAlarm(json: string): void;
  // 2차 소리/진동 전담 포그라운드 서비스(DepartureAlarmSoundService, 알림은 만들지 않음)
  // 시작/정지 — notifee 알림 자체와 완전히 독립적으로 동작한다(notifications.ts 참고).
  startAlarmSound(soundMode: string): void;
  stopAlarmSound(): void;
  // notifee 액션 버튼(닫기 등)이 부작용으로 띄운 MainActivity를 뒤로 보낸다(프로세스는
  // 안 죽임) — RN이 실제로 foreground가 아니었던 경우에만 호출해야 한다.
  moveMainActivityToBack(): void;
}

let nativeModule: DepartureAlarmNativeModule;
try {
  nativeModule = requireNativeModule<DepartureAlarmNativeModule>('DepartureAlarmNative');
} catch {
  // 재빌드 전(네이티브 모듈 미연결) 등으로 로드 실패 시, import 시점에 앱 전체가
  // 죽지 않도록 안전한 폴백(아무 동작 안 함)으로 대체
  nativeModule = { setPendingAlarm: () => {}, startAlarmSound: () => {}, stopAlarmSound: () => {}, moveMainActivityToBack: () => {} };
}

export default nativeModule;
