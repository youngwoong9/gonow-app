import { requireNativeModule } from 'expo-modules-core';

interface AppSettingsModule {
  // 열었으면 true — 기기에 그 화면이 없으면 false
  open(action: string, highlightKey: string | null): boolean;
}

let nativeModule: AppSettingsModule;
try {
  nativeModule = requireNativeModule<AppSettingsModule>('AppSettings');
} catch {
  // 재빌드 전(네이티브 모듈 미연결) — false를 돌려 호출부가 기존 화면으로 폴백하게 한다
  nativeModule = { open: () => false };
}

export default nativeModule;
