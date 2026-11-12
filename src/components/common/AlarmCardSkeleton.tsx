import { colors } from '@/src/config/theme';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

// AlarmListCard와 같은 크기의 뼈대 — 시트가 즉시 올라온 뒤 카드 목록 API 응답을 기다리는
// 동안 보여줘서, "시트는 열렸는데 안이 텅 비어있다가 뿅 채워지는" 느낌 대신 "로딩 중"이라는
// 상태 자체를 보여준다(응답 도착 시 이 자리에 실제 카드가 그대로 교체됨).
export default function AlarmCardSkeleton() {
  const pulse = useSharedValue(0.4);

  useEffect(() => {
    pulse.value = withRepeat(withTiming(1, { duration: 700 }), -1, true);
  }, [pulse]);

  const animatedStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  return (
    <View style={styles.card}>
      <Animated.View style={[styles.chip, animatedStyle]} />
      <View style={styles.info}>
        <Animated.View style={[styles.linePlace, animatedStyle]} />
        <Animated.View style={[styles.lineTime, animatedStyle]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 14,
    backgroundColor: colors.card,
    borderRadius: 18,
    marginBottom: 10,
  },
  chip: { width: 40, height: 40, borderRadius: 14, backgroundColor: colors.border, marginRight: 12 },
  info: { flex: 1, justifyContent: 'center' },
  linePlace: { height: 16, width: '55%', borderRadius: 6, backgroundColor: colors.border, marginBottom: 8 },
  lineTime: { height: 12, width: '35%', borderRadius: 6, backgroundColor: colors.border },
});
