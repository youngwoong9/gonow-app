import type { ThemeColors } from '@/src/hooks/useThemeColors';
import { Feather } from '@expo/vector-icons';
import React, { memo, useRef } from 'react';
import { Animated, TouchableOpacity, View } from 'react-native';
import { PanGestureHandler, PanGestureHandlerGestureEvent, State } from 'react-native-gesture-handler';

const DELETE_WIDTH = 70;
const THRESHOLD = -50;

interface Props {
  children: React.ReactNode;
  onDelete: () => void;
  icon?: string;
  btnColor?: string;
  colors: ThemeColors;
}

// colors는 호출부(알람 목록 화면)가 이미 구독한 값을 prop으로 내려받는다 — 리스트 항목마다
// 각자 useThemeColors()를 구독하면 테마 토글 때 항목 수만큼 불필요한 리렌더가 겹친다
// (MainCalendarScreen의 DayCell과 동일한 문제, 2026-11-13).
const SwipeableAlarmCard = memo(function SwipeableAlarmCard({ children, onDelete, icon = 'trash', btnColor, colors }: Props) {
  const resolvedBtnColor = btnColor ?? colors.destructive;
  const translateX = useRef(new Animated.Value(0)).current;
  const isOpen = useRef(false);
  const dragX = useRef(0);

  const onGestureEvent = ({ nativeEvent }: PanGestureHandlerGestureEvent) => {
    const x = isOpen.current
      ? Math.min(0, Math.max(-DELETE_WIDTH, -DELETE_WIDTH + nativeEvent.translationX))
      : Math.min(0, Math.max(-DELETE_WIDTH, nativeEvent.translationX));
    dragX.current = x;
    translateX.setValue(x);
  };

  const onHandlerStateChange = ({ nativeEvent }: PanGestureHandlerGestureEvent) => {
    if (nativeEvent.state === State.END) {
      const { velocityX } = nativeEvent;
      const shouldOpen = dragX.current < THRESHOLD || velocityX < -800;

      if (shouldOpen) {
        Animated.spring(translateX, {
          toValue: -DELETE_WIDTH,
          useNativeDriver: true,
          overshootClamping: true,
        }).start();
        isOpen.current = true;
      } else {
        Animated.spring(translateX, {
          toValue: 0,
          useNativeDriver: true,
          overshootClamping: true,
        }).start();
        isOpen.current = false;
      }
    }
  };

  const close = () => {
    Animated.spring(translateX, {
      toValue: 0,
      useNativeDriver: true,
      overshootClamping: true,
    }).start();
    isOpen.current = false;
  };

  const handleDelete = () => {
    Animated.timing(translateX, {
      toValue: -300,
      duration: 200,
      useNativeDriver: true,
    }).start(() => {
      close();
      onDelete();
    });
  };

  return (
    <View className="mb-2 relative">
      {/* 삭제 버튼 - 오른쪽에 고정 */}
      <Animated.View
        className="absolute right-3 top-[50%] mt-[-28px] mr-[-11px] w-14 h-14 justify-center items-center"
        style={{
          opacity: translateX.interpolate({
            inputRange: [-DELETE_WIDTH, 0],
            outputRange: [1, 0],
            extrapolate: 'clamp',
          }),
        }}
      >
        <TouchableOpacity
          className="w-14 h-14 rounded-full justify-center items-center"
          style={{
            backgroundColor: resolvedBtnColor,
            shadowColor: resolvedBtnColor,
            shadowOffset: { width: 0, height: 2 },
            shadowOpacity: 0.3,
            shadowRadius: 4,
            elevation: 4,
          }}
          onPress={handleDelete}
          activeOpacity={0.8}
        >
          <Feather name={icon as any} size={22} className="text-inverseText" />
        </TouchableOpacity>
      </Animated.View>

      {/* 카드 */}
      <PanGestureHandler
        onGestureEvent={onGestureEvent}
        onHandlerStateChange={onHandlerStateChange}
        activeOffsetX={[-8, 8]}
        failOffsetY={[-12, 12]}
      >
        <Animated.View style={{ transform: [{ translateX }] }}>
          {children}
        </Animated.View>
      </PanGestureHandler>
    </View>
  );
});

export default SwipeableAlarmCard;
