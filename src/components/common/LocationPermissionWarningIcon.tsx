import React, { useState } from 'react';
import { Linking, Modal, Text, TouchableOpacity, View } from 'react-native';
import { useThemeColors } from '@/src/hooks/useThemeColors';
import { useLocationPermissionStore } from '@/src/store/locationPermissionStore';

// 위치 권한이 "항상 허용"이 아니면 작은 경고 아이콘을 보여준다(버그23). 화면 전체에 떠서 다른
// 컨트롤을 가리던 이전 방식 대신, 호출부(헤더의 아이콘 행)가 직접 자기 flex row 안에 자연스러운
// 한 칸으로 끼워 넣는다 — 겹침 자체가 구조적으로 불가능해진다. 탭하면 간단한 설명 + 설정 이동
// 선택지를 모달로 보여준다.
export default function LocationPermissionWarningIcon() {
  const colors = useThemeColors();
  const status = useLocationPermissionStore((s) => s.status);
  const [expanded, setExpanded] = useState(false);
  if (status == null || status === 'granted') return null;

  return (
    <>
      <TouchableOpacity
        className="w-8 h-8 rounded-full bg-destructive items-center justify-center"
        onPress={() => setExpanded(true)}
        activeOpacity={0.8}
      >
        <Text className="text-inverseText text-[15px] font-bold">⚠</Text>
      </TouchableOpacity>
      <Modal visible={expanded} transparent animationType="fade" onRequestClose={() => setExpanded(false)}>
        <View className="flex-1 items-center justify-center px-8" style={{ backgroundColor: colors.overlayDim }}>
          <View className="bg-card rounded-2xl p-5 w-full">
            <Text className="text-base font-bold text-foreground mb-2">위치 권한이 "항상 허용"이 아니에요</Text>
            <Text className="text-[13px] text-mutedForeground leading-[19px] mb-[18px]">
              앱을 꺼두거나 다른 화면을 보고 있으면 위치 추적이 멈춰서 알람이 정확한 시각에 울리지 않을 수 있어요. 설정에서 "항상 허용"으로 바꿔주세요.
            </Text>
            <View className="flex-row justify-end gap-3">
              <TouchableOpacity className="py-2 px-3" onPress={() => setExpanded(false)}>
                <Text className="text-sm text-mutedForeground font-semibold">닫기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                className="bg-primary rounded-[20px] py-2 px-4"
                onPress={() => { setExpanded(false); Linking.openSettings(); }}
              >
                <Text className="text-sm text-primaryForeground font-bold">설정으로 이동</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
