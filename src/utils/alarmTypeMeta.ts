import { Feather } from '@expo/vector-icons';

// 개인/막차/그룹 타입별 아이콘·색상의 유일한 소스 — AlarmListCard(카드 배지)와
// MainCalendarScreen(하단바 버튼, 다가오는 일정)이 여기 하나만 참조한다.
export type AlarmCardType = 'personal' | 'lastTransit' | 'group';

export const ALARM_TYPE_META: Record<AlarmCardType, {
  label: string;
  icon: React.ComponentProps<typeof Feather>['name'];
  color: string;
  bg: string;
}> = {
  personal: { label: '개인', icon: 'user', color: '#0A84FF', bg: '#EAF3FF' },
  lastTransit: { label: '막차', icon: 'moon', color: '#30D158', bg: '#EAF9EE' },
  group: { label: '그룹', icon: 'users', color: '#FF9F0A', bg: '#FFF3E5' },
};
