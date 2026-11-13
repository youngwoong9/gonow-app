import { requireNativeModule } from 'expo-modules-core';

interface SystemAppearanceNativeModule {
  // Application Context 기준으로 읽은 디바이스의 실제 시스템 다크모드 — 'light' | 'dark'.
  // AppCompatDelegate.setDefaultNightMode()의 Activity 단위 오버라이드/전환 지연과 무관하다
  // (themeStore.ts 참고).
  getSystemColorScheme(): string;
}

let nativeModule: SystemAppearanceNativeModule;
try {
  nativeModule = requireNativeModule<SystemAppearanceNativeModule>('SystemAppearanceNative');
} catch {
  // 재빌드 전(네이티브 모듈 미연결) 등으로 로드 실패 시, import 시점에 앱 전체가 죽지 않도록
  // 안전한 폴백 — themeStore.ts가 이 경우 RN 기본 Appearance API로 자동 폴백한다.
  nativeModule = { getSystemColorScheme: () => '' };
}

export default nativeModule;
