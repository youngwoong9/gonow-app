import { colors } from '@/src/config/theme';
import { AlarmCardType, ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { AlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { Feather, FontAwesome6 } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Image, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import AlarmTimeBlock from './AlarmTimeBlock';

export type { AlarmCardType };

// 날짜별(DailyAlarmScreen)/분류별(Personal·Home·GroupAllAlarmSheet) 4곳에 복붙돼 있던 카드
// 껍데기를 하나로 합친 것 — 아이콘/색상/버튼 배치는 alarmTypeMeta.ts 하나만 고치면
// 전부(카드 + 하단바 + 다가오는 일정) 반영된다.

interface Props {
  type: AlarmCardType;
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
  // 그룹 카드에만 존재하는 도착 대시보드 버튼 — 전달 안 하면 렌더링 자체를 안 함
  onArrivalPress?: () => void;
  arrivalActive?: boolean;
}

export default function AlarmListCard({
  type, place, dateLabel, display, trailing, dimmed,
  onPress, onEditPress, navigating, onNavigatePress,
  enabled, onToggle, onArrivalPress, arrivalActive,
}: Props) {
  const meta = ALARM_TYPE_META[type];
  return (
    <TouchableOpacity style={styles.alarmCard} activeOpacity={0.7} onPress={onPress}>
      <View style={[styles.typeChip, { backgroundColor: meta.bg }, dimmed && { opacity: 0.45 }]}>
        <Feather name={meta.icon} size={17} color={meta.color} />
      </View>
      <View style={[styles.alarmInfo, dimmed && { opacity: 0.45 }]}>
        {dateLabel ? <Text style={styles.alarmDate}>{dateLabel}</Text> : null}
        <Text style={styles.alarmPlace} numberOfLines={1}>{place}</Text>
        <AlarmTimeBlock display={display} trailing={trailing} />
      </View>
      <View style={styles.cardRight}>
        <TouchableOpacity style={styles.editBtn} onPress={onEditPress}>
          <Feather name="edit-2" size={13} color={colors.mutedForeground} />
        </TouchableOpacity>
        {onArrivalPress && (
          <TouchableOpacity
            style={[styles.arrivalBtn, arrivalActive && styles.arrivalBtnActive]}
            onPress={onArrivalPress}
            disabled={!arrivalActive}
          >
            <FontAwesome6 name="person-walking" size={14} color={arrivalActive ? colors.inverseText : colors.muted} />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.navigateBtn}
          onPress={onNavigatePress}
          disabled={navigating}
        >
          {navigating
            ? <ActivityIndicator size="small" color={colors.inverseText} />
            : <Image source={require('../../../assets/images/kakaomap_basic.png')} style={styles.navigateIcon} />}
        </TouchableOpacity>
        <Switch
          value={enabled}
          onValueChange={onToggle}
          trackColor={{ false: colors.border, true: meta.color }}
          thumbColor={colors.inverseText}
        />
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  alarmCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 14,
    backgroundColor: colors.card,
    borderRadius: 18,
    marginBottom: 10,
    shadowColor: colors.foreground,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  typeChip: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  alarmInfo: { flex: 1, marginRight: 8, justifyContent: 'center' },
  alarmDate: { fontSize: 11, fontWeight: '500', color: colors.destructive, marginBottom: 3 },
  alarmPlace: { fontSize: 16, fontWeight: '600', color: colors.foreground, marginBottom: 5 },
  cardRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  editBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.input, alignItems: 'center', justifyContent: 'center' },
  navigateBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.inverseSurface, alignItems: 'center', justifyContent: 'center' },
  navigateIcon: { width: 18, height: 18, borderRadius: 4 },
  arrivalBtn: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  arrivalBtnActive: { backgroundColor: colors.mutedForeground },
});
