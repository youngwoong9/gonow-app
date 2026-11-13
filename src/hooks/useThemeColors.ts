import { darkColors, lightColors } from '@/src/config/theme';
import { useThemeStore } from '@/src/store/themeStore';

export type ThemeColors = typeof lightColors;

// className(bg-primary 등)은 global.css의 :root/.dark:root 값을 nativewind가 리렌더 없이
// 네이티브 스타일 레이어에서 직접 전환한다 — 이 훅은 style prop으로 직접 넘겨야 하는 곳(아이콘
// 색·그림자·네이버지도 등 서드파티 prop)만을 위한 것이라 그 컴포넌트만 리렌더된다.
//
// 이 훅을 어디서 호출하느냐에 따라 테마 토글마다 불필요한 리렌더가 날 수 있다(화면 전체/리스트
// 아이템마다 직접 호출하는 게 대표적 안티패턴) — 호출 전에 docs/theming.md의 "안티패턴" 절을
// 참고할 것.
//
// RN 코어 useColorScheme()의 reactive push를 직접 구독하지 않는다 — 'system' 전환 시 그 push
// 자체가 잘못된 값을 한 번 쏘고 다시 정정되지 않는 업스트림 버그가 있어(themeStore.ts 상단 주석
// 참고), themeStore가 직접 pull로 검증한 systemSnapshot만 신뢰한다.
export function useIsDarkMode(): boolean {
  const preference = useThemeStore((s) => s.preference);
  const systemSnapshot = useThemeStore((s) => s.systemSnapshot);
  return preference === 'system' ? systemSnapshot : preference === 'dark';
}

export function useThemeColors(): ThemeColors {
  const isDark = useIsDarkMode();
  return isDark ? darkColors : lightColors;
}
