import { AlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import type { ThemeColors } from '@/src/hooks/useThemeColors';
import React, { memo } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

interface Props {
  display: AlarmTimeDisplay;
  // 이동수단 아이콘, 반복 라벨 등 sub 줄 끝에 붙는 요소 (카드마다 다르므로 호출부에서 전달)
  trailing?: React.ReactNode;
  colors: ThemeColors;
}

// colors는 호출부(AlarmListCard, 이미 리스트 항목마다 prop으로 받음)가 그대로 내려준다 —
// 여기서 다시 useThemeColors()를 구독하면 AlarmListCard를 고친 의미가 없어진다(2026-11-13).
const AlarmTimeBlock = memo(function AlarmTimeBlock({ display, trailing, colors }: Props) {
  // pending_gps는 서버 계산 대기 중(GPS 수신 → /location 응답까지)이라 다른 상태보다
  // 체감 대기시간이 길다 — 스피너로 "멈춘 게 아니라 계산 중"임을 보여준다.
  const isPendingGps = display.state === 'pending_gps';
  return (
    <View>
      <View className="flex-row items-center mb-[3px]">
        <Text className="text-sm font-bold text-foreground shrink" numberOfLines={1}>{display.heroText}</Text>
        {isPendingGps && (
          <ActivityIndicator size="small" color={colors.mutedForeground} style={{ marginLeft: 6 }} />
        )}
      </View>
      <View className="flex-row items-center gap-1.5 flex-wrap">
        <Text className="text-xs font-medium text-mutedForeground" numberOfLines={1}>{display.subText}</Text>
        {trailing}
      </View>
    </View>
  );
});

export default AlarmTimeBlock;
