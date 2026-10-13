// AppRegistry.registerHeadlessTask는 리액트 화면이 실제로 마운트될 때만 평가되는 app/_layout.tsx
// 안에 두면 안 된다 — Headless JS(재부팅 시 GonowBootTaskService가 깨우는 경우 등)는 화면을
// 아예 안 그리는 실행 방식이라 _layout.tsx 자체가 로드될 기회가 없다("No task registered for
// key GonowBootRecovery" 실기기 확인, 2026-10-13). 렌더링 여부와 무관하게 항상 평가되는 진짜
// 진입점에서 먼저 등록한다. expo-router/entry를 커스텀 entry로 감싸는 건 Expo 공식 가이드 방식.
import '@/src/tasks/bootRecoveryTask';
import 'expo-router/entry';
