import type { ThemeColors } from '@/src/hooks/useThemeColors';
import { AlarmCardType, AlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { AlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { Feather, FontAwesome6 } from '@expo/vector-icons';
import React, { memo } from 'react';
import { ActivityIndicator, Image, Switch, Text, TouchableOpacity, View } from 'react-native';
import AlarmTimeBlock from './AlarmTimeBlock';

export type { AlarmCardType };

// 날짜별(DailyAlarmScreen)/분류별(Personal·Home·GroupAllAlarmSheet) 4곳에 복붙돼 있던 카드
// 껍데기를 하나로 합친 것 — 아이콘/색상/버튼 배치는 alarmTypeMeta.ts 하나만 고치면
// 전부(카드 + 하단바 + 다가오는 일정) 반영된다.

interface Props {
  colors: ThemeColors;
  meta: AlarmTypeMeta[AlarmCardType];
  place: string;
  dateLabel?: string; // 분류별(여러 날짜 혼합) 리스트만 사용, 날짜별 리스트는 생략
  display: AlarmTimeDisplay;
  trailing?: React.ReactNode; // 이동수단 아이콘 + 반복 라벨 등, 타입별로 색이 달라 호출부가 조립
  dimmed?: boolean;
  onPress: () => void;
  onEditPress: () => void;
  navigating?: boolean;
  onNavigatePress: () => void;
  enabled: boolean;
  onToggle: () => void;
  hideToggle?: boolean;
  // 그룹 카드에만 존재하는 도착 대시보드 버튼 — 전달 안 하면 렌더링 자체를 안 함
  onArrivalPress?: () => void;
  arrivalActive?: boolean;
}

// colors/meta는 호출부(알람 목록 화면)가 이미 구독·계산한 값을 prop으로 내려받는다 — 리스트
// 항목마다 각자 useThemeColors()/getAlarmTypeMeta()를 다시 구독·계산하면 테마 토글 때 항목
// 수만큼 불필요한 리렌더/재계산이 겹친다(MainCalendarScreen의 DayCell과 동일한 문제, 2026-11-13).
const AlarmListCard = memo(function AlarmListCard({
  colors, meta, place, dateLabel, display, trailing, dimmed,
  onPress, onEditPress, navigating, onNavigatePress,
  enabled, onToggle, hideToggle, onArrivalPress, arrivalActive,
}: Props) {
  return (
    <TouchableOpacity
      className="flex-row items-center justify-between py-3.5 px-3.5 bg-card border border-border rounded-[18px] mb-2.5"
      style={{
        shadowColor: colors.foreground,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 4,
        elevation: 2,
      }}
      activeOpacity={0.7}
      onPress={onPress}
    >
      <View
        className="w-10 h-10 rounded-[14px] items-center justify-center mr-3"
        style={[{ backgroundColor: meta.bg }, dimmed && { opacity: 0.45 }]}
      >
        <Feather name={meta.icon} size={17} color={meta.color} />
      </View>
      <View className="flex-1 mr-2 justify-center" style={dimmed ? { opacity: 0.45 } : undefined}>
        {dateLabel ? <Text className="text-[11px] font-medium text-destructive mb-[3px]">{dateLabel}</Text> : null}
        <Text className="text-base font-semibold text-foreground mb-[5px]" numberOfLines={1}>{place}</Text>
        <AlarmTimeBlock display={display} trailing={trailing} colors={colors} />
      </View>
      <View className="flex-row items-center gap-2">
        <TouchableOpacity className="w-[30px] h-[30px] rounded-[15px] bg-input items-center justify-center" onPress={onEditPress}>
          <Feather name="edit-2" size={13} className="text-mutedForeground" />
        </TouchableOpacity>
        {onArrivalPress && (
          <TouchableOpacity
            className={`w-[30px] h-[30px] rounded-[15px] items-center justify-center ${
              arrivalActive ? 'bg-mutedForeground' : 'bg-border'
            }`}
            onPress={onArrivalPress}
            disabled={!arrivalActive}
          >
            <FontAwesome6 name="person-walking" size={14} className={arrivalActive ? 'text-inverseText' : 'text-muted'} />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          className="w-[30px] h-[30px] rounded-[15px] bg-inverseSurface items-center justify-center"
          onPress={onNavigatePress}
          disabled={navigating}
        >
          {navigating
            ? <ActivityIndicator size="small" color={colors.inverseText} />
            : <Image source={require('../../../assets/images/kakaomap_basic.png')} className="w-[18px] h-[18px] rounded-[4px]" />}
        </TouchableOpacity>
        {!hideToggle && (
          <Switch
            value={enabled}
            onValueChange={onToggle}
            trackColor={{ false: colors.border, true: meta.color }}
            thumbColor={colors.inverseText}
          />
        )}
      </View>
    </TouchableOpacity>
  );
});

export default AlarmListCard;
