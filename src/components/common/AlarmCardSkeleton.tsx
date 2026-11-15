import React, { useEffect } from 'react';
import { View } from 'react-native';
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
    <View className="flex-row items-center py-3.5 px-3.5 bg-card border border-border rounded-[18px] mb-2.5">
      <Animated.View className="w-10 h-10 rounded-[14px] bg-border mr-3" style={animatedStyle} />
      <View className="flex-1 justify-center">
        <Animated.View className="h-4 w-[55%] rounded-md bg-border mb-2" style={animatedStyle} />
        <Animated.View className="h-3 w-[35%] rounded-md bg-border" style={animatedStyle} />
      </View>
    </View>
  );
}
