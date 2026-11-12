import { colors } from '@/src/config/theme';
import { ReactNode } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';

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
    <View style={styles.track}>
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <TouchableOpacity
            key={opt.value}
            style={[styles.btn, selected && styles.btnSelected]}
            onPress={() => onChange(opt.value)}
          >
            {opt.icon?.(selected)}
            <Text style={[styles.text, selected && styles.textSelected]}>{opt.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', backgroundColor: colors.input, borderRadius: 16, padding: 4, gap: 4 },
  btn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 11 },
  btnSelected: { backgroundColor: colors.primary },
  text: { fontSize: 13, fontWeight: '600', color: colors.mutedForeground },
  textSelected: { color: colors.foreground, fontWeight: '700' },
});
