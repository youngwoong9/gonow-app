import { ReactNode } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

export type SegmentedToggleOption<T extends string> = {
  value: T;
  label: string;
  icon?: (selected: boolean) => ReactNode;
};

type Props<T extends string> = {
  options: readonly [SegmentedToggleOption<T>, SegmentedToggleOption<T>];
  value: T;
  onChange: (value: T) => void;
};

// 개인/그룹 알람 생성·수정 화면(단일/전체목록 4곳)에서 "이동 수단" 선택에 공통으로 쓰던,
// 토씨 하나 안 다르게 복붙되어 있던 2択 pill 토글을 공용화한 것(귀가는 2026-09-16 데드라인
// 모드 폐기로 막차 전용이 되어 더 이상 이 토글을 쓰지 않음).
export function SegmentedToggle<T extends string>({ options, value, onChange }: Props<T>) {
  return (
    <View className="flex-row bg-input rounded-2xl p-1 gap-1">
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <TouchableOpacity
            key={opt.value}
            className={`flex-1 flex-row items-center justify-center gap-1.5 py-2.5 rounded-[11px] ${
              selected ? 'bg-primary' : ''
            }`}
            onPress={() => onChange(opt.value)}
          >
            {opt.icon?.(selected)}
            <Text
              className={`text-[13px] ${
                selected ? 'text-primaryForeground font-bold' : 'text-mutedForeground font-semibold'
              }`}
            >
              {opt.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
