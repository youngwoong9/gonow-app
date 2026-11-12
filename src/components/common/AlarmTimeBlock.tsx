import { colors } from '@/src/config/theme';
import { AlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

interface Props {
  display: AlarmTimeDisplay;
  // 이동수단 아이콘, 반복 라벨 등 sub 줄 끝에 붙는 요소 (카드마다 다르므로 호출부에서 전달)
  trailing?: React.ReactNode;
}

export default function AlarmTimeBlock({ display, trailing }: Props) {
  // pending_gps는 서버 계산 대기 중(GPS 수신 → /location 응답까지)이라 다른 상태보다
  // 체감 대기시간이 길다 — 스피너로 "멈춘 게 아니라 계산 중"임을 보여준다.
  const isPendingGps = display.state === 'pending_gps';
  return (
    <View>
      <View style={styles.heroRow}>
        <Text style={styles.hero} numberOfLines={1}>{display.heroText}</Text>
        {isPendingGps && <ActivityIndicator size="small" color={colors.mutedForeground} style={styles.heroSpinner} />}
      </View>
      <View style={styles.subRow}>
        <Text style={styles.sub} numberOfLines={1}>{display.subText}</Text>
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heroRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 3 },
  hero: { fontSize: 14, fontWeight: '700', color: colors.foreground, flexShrink: 1 },
  heroSpinner: { marginLeft: 6 },
  subRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  sub: { fontSize: 12, fontWeight: '500', color: colors.mutedForeground },
});
