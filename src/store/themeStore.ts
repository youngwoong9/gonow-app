import AsyncStorage from '@react-native-async-storage/async-storage';
import SystemAppearanceNative from '@/modules/system-appearance-native';
import { colorScheme } from 'nativewind';
import { Appearance } from 'react-native';
import { create } from 'zustand';

export type ThemePreference = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'gonow_theme_preference';

// RN의 Appearance.getColorScheme()는 AppCompatDelegate가 Activity에 적용한 Configuration을
// 읽는데, setDefaultNightMode() 호출 후 그 Activity의 Configuration이 실제로 갱신되기까지
// 안드로이드 내부적으로 ~500ms가 걸린다(실기기 로그로 확인된 네이티브 전환 지연, JS 캐싱
// 문제가 아니다) — 그 사이엔 RN의 Appearance API가 전환 "전" 값을 그대로 돌려준다. 그래서
// SystemAppearanceNative(Application Context 기준, AppCompatDelegate의 Activity 단위 오버라이드를
// 거치지 않는 커스텀 네이티브 모듈)로 디바이스의 실제 시스템 다크모드를 즉시 읽는다.
function pullSystemSnapshot(): boolean {
  const fresh = SystemAppearanceNative.getSystemColorScheme();
  if (fresh === 'light' || fresh === 'dark') return fresh === 'dark';
  return Appearance.getColorScheme() === 'dark'; // 네이티브 모듈을 못 찾았을 때(재빌드 전)의 폴백
}

interface ThemeState {
  preference: ThemePreference;
  // 'system'일 때 실제로 적용할 다크모드 여부 — 항상 pullSystemSnapshot()으로만 채운다.
  systemSnapshot: boolean;
  setPreference: (preference: ThemePreference) => void;
}

export const useThemeStore = create<ThemeState>((set, get) => {
  // memberSettingStore와 동일 패턴(모듈 로드 시 1회 AsyncStorage에서 hydrate).
  AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (raw === 'light' || raw === 'dark' || raw === 'system') {
        colorScheme.set(raw);
        if (raw === 'system') {
          set({ preference: raw, systemSnapshot: pullSystemSnapshot() });
        } else {
          set({ preference: raw });
        }
      }
    })
    .catch(() => {});

  // OS 설정 앱 등 외부에서 발생한 진짜 appearance 변경에 반응하기 위한 리스너. 이벤트가
  // 실어오는 값은 신뢰하지 않고(전환 중간에 틀린 값을 실어올 수 있음) 트리거로만 써서, 받을
  // 때마다 네이티브를 다시 직접 pull한다 — preference가 'system'일 때만 의미가 있다.
  Appearance.addChangeListener(() => {
    if (get().preference === 'system') {
      set({ systemSnapshot: pullSystemSnapshot() });
    }
  });

  return {
    preference: 'system',
    systemSnapshot: pullSystemSnapshot(),
    setPreference: (preference) => {
      // nativewind의 Appearance.setColorScheme() 호출 — className 전체가 이걸 구독해서
      // 리렌더 없이 네이티브 레벨에서 전환된다(global.css의 :root/.dark:root 참고).
      colorScheme.set(preference);
      if (preference === 'system') {
        set({ preference, systemSnapshot: pullSystemSnapshot() });
      } else {
        set({ preference });
      }
      AsyncStorage.setItem(STORAGE_KEY, preference).catch(() => {});
    },
  };
});
