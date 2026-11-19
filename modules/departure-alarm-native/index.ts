import { requireNativeModule } from 'expo-modules-core';

// key는 알람 키('j_N' | 'a_N') — 여러 알람이 동시에 울려도 알람별로 따로 켜고 끈다
interface DepartureAlarmNativeModule {
  // json: {kind, id, alarmTime, deadlineTime, destination?} 형태의 JSON 문자열 —
  // DepartureAlarmActivity.kt가 RN/notifee를 전혀 거치지 않고 직접 읽는다(잠금화면 자동실행 시
  // JS 초기화를 기다리지 않기 위함). 풀스크린은 이 중 지금 울릴 때가 된 알람을 골라 보여준다.
  setPendingAlarm(key: string, json: string): void;
  clearPendingAlarm(key: string): void;
  // 2차 소리/진동 전담 포그라운드 서비스(DepartureAlarmSoundService, 알림은 만들지 않음)
  // 시작/정지 — notifee 알림 자체와 완전히 독립적으로 동작한다(notifications.ts 참고).
  // 울리는 알람이 하나라도 남아 있으면 소리는 계속된다.
  startAlarmSound(soundMode: string, key: string): void;
  // closeFullscreen: 그 알람이 풀스크린에 떠 있을 때 화면도 닫을지 — 알림 버튼처럼 사용자가
  // 명시적으로 끈 경우만 true. false면 풀스크린이 떠 있는 동안은 소리도 그대로 둔다.
  stopAlarmSound(key: string, closeFullscreen: boolean): void;
  // 어느 알람인지 모를 때의 폴백 — 풀스크린이 떠 있지 않으면 모든 알람의 소리를 끈다
  stopAllAlarmSounds(): void;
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
  nativeModule = {
    setPendingAlarm: () => {},
    clearPendingAlarm: () => {},
    startAlarmSound: () => {},
    stopAlarmSound: () => {},
    stopAllAlarmSounds: () => {},
    moveMainActivityToBack: () => {},
  };
}

export default nativeModule;
