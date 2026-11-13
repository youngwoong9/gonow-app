import type { ThemeColors } from '@/src/hooks/useThemeColors';
import { Feather } from '@expo/vector-icons';

// 개인/막차/그룹 타입별 아이콘·색상의 유일한 소스 — AlarmListCard(카드 배지)와
// MainCalendarScreen(하단바 버튼, 다가오는 일정)이 여기 하나만 참조한다.
export type AlarmCardType = 'personal' | 'lastTransit' | 'group';

export type AlarmTypeMeta = Record<AlarmCardType, {
  label: string;
  icon: React.ComponentProps<typeof Feather>['name'];
  color: string;
  bg: string;
}>;

// 라이트/다크에 따라 색이 달라져야 해서 모듈 상수가 아니라 함수로 둔다 — 컴포넌트에서
// `const colors = useThemeColors(); const meta = getAlarmTypeMeta(colors)[type];` 식으로 사용.
export function getAlarmTypeMeta(colors: ThemeColors): AlarmTypeMeta {
  return {
    personal: { label: '개인', icon: 'user', color: colors.personal, bg: colors.personalTint },
    lastTransit: { label: '막차', icon: 'moon', color: colors.home, bg: colors.homeTint },
    group: { label: '그룹', icon: 'users', color: colors.group, bg: colors.groupTint },
  };
}
