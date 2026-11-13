import { useThemeColors } from '@/src/hooks/useThemeColors';
import { Feather } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';

const DAYS = ['일요일마다', '월요일마다', '화요일마다', '수요일마다', '목요일마다', '금요일마다', '토요일마다', '안함'];

interface Alarm {
  id?: string;
  ampm: string;
  hour: string;
  minute: string;
  place: string;
  repeat: string;
}

interface Props {
  onClose: () => void;
  onSave: (alarm: Alarm) => void;
  onDelete?: () => void;
  initialData?: Alarm; // 수정 모드일 때 기존 데이터
}

const DEFAULT_ALARM: Alarm = {
  ampm: '오후',
  hour: '3',
  minute: '00',
  place: '중앙대학교 후문 입구',
  repeat: '안함',
};

export default function PersonalAlarmEditSheet({ onClose, onSave, onDelete, initialData }: Props) {
  const colors = useThemeColors();
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);
  const isEditMode = !!initialData?.id;

  const [alarm, setAlarm] = useState<Alarm>(initialData ?? DEFAULT_ALARM);

  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) onClose();
  }, [onClose]);

  const toggleAmPm = () => {
    setAlarm((prev) => ({ ...prev, ampm: prev.ampm === '오전' ? '오후' : '오전' }));
  };

  const incrementHour = () => {
    setAlarm((prev) => {
      const h = parseInt(prev.hour);
      return { ...prev, hour: String(h >= 12 ? 1 : h + 1) };
    });
  };

  const decrementHour = () => {
    setAlarm((prev) => {
      const h = parseInt(prev.hour);
      return { ...prev, hour: String(h <= 1 ? 12 : h - 1) };
    });
  };

  const incrementMinute = () => {
    setAlarm((prev) => {
      const m = parseInt(prev.minute);
      const next = m >= 55 ? 0 : m + 5;
      return { ...prev, minute: String(next).padStart(2, '0') };
    });
  };

  const decrementMinute = () => {
    setAlarm((prev) => {
      const m = parseInt(prev.minute);
      const next = m <= 0 ? 55 : m - 5;
      return { ...prev, minute: String(next).padStart(2, '0') };
    });
  };

  return (
    <BottomSheet
      ref={bottomSheetRef}
      index={0}
      snapPoints={snapPoints}
      onChange={handleSheetChange}
      onClose={onClose}
      enablePanDownToClose
      enableDynamicSizing={false}
      handleIndicatorStyle={{ backgroundColor: colors.border, width: 40 }}
      backgroundStyle={{ backgroundColor: colors.card, borderRadius: 20 }}
    >
      {/* 헤더 */}
      <View className="flex-row items-center justify-between px-5 py-4">
        <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={onClose}>
          <Feather name="x" size={22} className="text-foreground" />
        </TouchableOpacity>
        <TouchableOpacity className="w-9 h-9 rounded-full bg-personal items-center justify-center" onPress={() => onSave(alarm)}>
          <Feather name="check" size={20} className="text-inverseText" />
        </TouchableOpacity>
      </View>

      <BottomSheetScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 }}
        showsVerticalScrollIndicator={false}
      >
        {/* 시간 선택 */}
        <View className="items-center py-6">
          <TouchableOpacity onPress={toggleAmPm}>
            <Text className="text-base font-normal text-mutedForeground mb-2">{alarm.ampm}</Text>
          </TouchableOpacity>
          <View className="flex-row items-center">
            {/* 시 */}
            <TouchableOpacity onPress={incrementHour} onLongPress={decrementHour}>
              <Text className="text-[64px] font-light text-foreground tracking-[-2px] min-w-[80px] text-center">{alarm.hour}</Text>
            </TouchableOpacity>
            <Text className="text-[48px] font-light text-foreground mb-1"> : </Text>
            {/* 분 */}
            <TouchableOpacity onPress={incrementMinute} onLongPress={decrementMinute}>
              <Text className="text-[64px] font-light text-foreground tracking-[-2px] min-w-[80px] text-center">{alarm.minute}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 목적지 */}
        <View className="mb-5">
          <TouchableOpacity className="flex-row items-center justify-between bg-input rounded-xl px-4 py-3.5">
            <Text className="text-sm font-medium text-mutedForeground">목적지</Text>
            <Text className="flex-1 text-sm text-foreground text-right ml-3" numberOfLines={1}>{alarm.place}</Text>
          </TouchableOpacity>
        </View>

        {/* 반복 */}
        <View className="mb-5">
          <Text className="text-[15px] font-semibold text-foreground mb-2">반복</Text>
          <View className="bg-input rounded-xl px-4">
            {DAYS.map((day, index) => (
              <View key={day}>
                <TouchableOpacity
                  className="flex-row items-center justify-between py-3.5"
                  onPress={() => setAlarm((prev) => ({ ...prev, repeat: day }))}
                >
                  <Text className="text-[15px] text-foreground">{day}</Text>
                  {alarm.repeat === day && (
                    <Feather name="check" size={16} className="text-success" />
                  )}
                </TouchableOpacity>
                {index < DAYS.length - 1 && (
                  <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />
                )}
              </View>
            ))}
          </View>
        </View>

        {/* 알람삭제 버튼 — 수정 모드일 때만 */}
        {isEditMode && onDelete && (
          <View className="items-center mt-4">
            <TouchableOpacity className="bg-destructive rounded-3xl py-3.5 px-12" onPress={onDelete}>
              <Text className="text-base font-semibold text-inverseText">알람삭제</Text>
            </TouchableOpacity>
          </View>
        )}
      </BottomSheetScrollView>
    </BottomSheet>
  );
}
