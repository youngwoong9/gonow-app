import { useThemeColors } from '@/src/hooks/useThemeColors';
import { createMembersApi, TransitPriorityType, DrivingPriorityType, TransitType } from '@/src/api/members';
import { getErrorMessage } from '@/src/api/client';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { Feather } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

const membersApi = createMembersApi();

interface Props {
  onClose: () => void;
  onSave: () => void;
}

export default function AlarmSettingsSheet({ onClose, onSave }: Props) {
  const colors = useThemeColors();
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);

  const [transitPriorityType, setTransitPriorityType] = useState<TransitPriorityType>('MIN_TIME');
  const [drivingPriorityType, setDrivingPriorityType] = useState<DrivingPriorityType>('RECOMMEND');
  const [transitType, setTransitType] = useState<TransitType>('ALL');
  const [leaveTime, setLeaveTime] = useState(10);
  const [fetching, setFetching] = useState(true);
  // 서버에서 불러온 값 — 이 값과 달라졌을 때만 저장 버튼을 켠다
  const [loaded, setLoaded] = useState<{ transitPriorityType: TransitPriorityType; drivingPriorityType: DrivingPriorityType; transitType: TransitType; leaveTime: number } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    membersApi.getMyProfile()
      .then((res) => {
        setTransitPriorityType(res.data.transit_priority_type);
        setDrivingPriorityType(res.data.driving_priority_type);
        setTransitType(res.data.transit_type);
        setLeaveTime(res.data.preparation_time);
        setLoaded({
          transitPriorityType: res.data.transit_priority_type,
          drivingPriorityType: res.data.driving_priority_type,
          transitType: res.data.transit_type,
          leaveTime: res.data.preparation_time,
        });
      })
      .catch(() => {})
      .finally(() => setFetching(false));
  }, []);

  // 불러오기에 실패하면 비교할 값이 없어 항상 저장할 수 있게 둔다
  const isDirty = !loaded
    || loaded.transitPriorityType !== transitPriorityType
    || loaded.drivingPriorityType !== drivingPriorityType
    || loaded.transitType !== transitType
    || loaded.leaveTime !== leaveTime;
  const saveDisabled = saving || fetching || !isDirty;

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await membersApi.updateSetting({
        preparation_time: leaveTime,
        transit_priority_type: transitPriorityType,
        driving_priority_type: drivingPriorityType,
        transit_type: transitType,
      });
      // 후보 알림 카드 화면 등이 서버 재조회 없이 바로 이 값을 읽으므로, 저장 성공 직후 캐시도 같이 갱신한다.
      useMemberSettingStore.getState().setLocal(transitType, transitPriorityType, drivingPriorityType);
      onSave();
      onClose();
    } catch (e) {
      Alert.alert('저장 실패', getErrorMessage(e, '다시 시도해주세요.'));
    } finally {
      setSaving(false);
    }
  }, [leaveTime, transitPriorityType, drivingPriorityType, transitType, onSave, onClose]);

  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) onClose();
  }, [onClose]);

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
      <BottomSheetScrollView contentContainerStyle={styles.content}>
        {/* 헤더 */}
        <View className="flex-row items-center justify-between px-5 py-4">
          <TouchableOpacity onPress={onClose} className="p-1">
            <Feather name="x" size={22} className="text-foreground" />
          </TouchableOpacity>
          <Text className="text-base font-semibold text-foreground">경로 설정</Text>
          <TouchableOpacity
            onPress={handleSave}
            className={`w-9 h-9 rounded-full items-center justify-center ${saving || !saveDisabled ? 'bg-primary' : 'bg-muted'}`}
            disabled={saveDisabled}
          >
            {saving
              ? <ActivityIndicator size="small" color={colors.primaryForeground} />
              : <Feather name="check" size={20} className={saveDisabled ? 'text-mutedForeground' : 'text-primaryForeground'} />
            }
          </TouchableOpacity>
        </View>

        {fetching ? (
          <View className="flex-1 items-center pt-[60px]">
            <ActivityIndicator color={colors.mutedForeground} />
          </View>
        ) : (
          <>
            {/* 여유시간 */}
            <View className="px-4 mb-5">
              <Text className="text-[13px] font-medium text-mutedForeground mb-2 mt-1 pl-1">여유시간</Text>
              <View className="bg-input rounded-xl px-4">
                <View className="flex-row items-center justify-between py-3">
                  <Text className="text-[15px] text-foreground font-normal">준비 및 여유시간</Text>
                  <View className="flex-row items-center gap-3">
                    <TouchableOpacity
                      onPress={() => setLeaveTime((p) => Math.max(10, p - 10))}
                      className={`w-7 h-7 rounded-full border items-center justify-center ${
                        leaveTime <= 10 ? 'border-border' : 'border-mutedForeground'
                      }`}
                      disabled={leaveTime <= 10}
                    >
                      <Feather name="minus" size={16} className={leaveTime <= 10 ? 'text-muted' : 'text-mutedForeground'} />
                    </TouchableOpacity>
                    <Text className="text-[15px] font-medium text-mutedForeground min-w-[36px] text-center">{leaveTime}분</Text>
                    <TouchableOpacity
                      onPress={() => setLeaveTime((p) => Math.min(60, p + 10))}
                      className={`w-7 h-7 rounded-full border items-center justify-center ${
                        leaveTime >= 60 ? 'border-border' : 'border-mutedForeground'
                      }`}
                      disabled={leaveTime >= 60}
                    >
                      <Feather name="plus" size={16} className={leaveTime >= 60 ? 'text-muted' : 'text-mutedForeground'} />
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>

            {/* 선호 대중교통 */}
            <View className="px-4 mb-5">
              <Text className="text-[13px] font-medium text-mutedForeground mb-2 mt-1 pl-1">선호 대중교통</Text>
              <View className="bg-input rounded-xl px-4">
                {(['ALL', 'SUBWAY', 'BUS'] as TransitType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View className="flex-row items-center justify-between py-3">
                      <Text className="text-[15px] text-foreground font-normal">
                        {type === 'SUBWAY' ? '지하철' : type === 'BUS' ? '버스' : '상관없음'}
                      </Text>
                      <Switch
                        value={transitType === type}
                        onValueChange={() => setTransitType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />}
                  </View>
                ))}
              </View>
            </View>

            {/* 대중교통 경로 옵션 */}
            <View className="px-4 mb-5">
              <Text className="text-[13px] font-medium text-mutedForeground mb-2 mt-1 pl-1">대중교통 경로 옵션</Text>
              <View className="bg-input rounded-xl px-4">
                {(['MIN_TIME', 'MIN_TRANSFER', 'MIN_WALK'] as TransitPriorityType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View className="flex-row items-center justify-between py-3">
                      <Text className="text-[15px] text-foreground font-normal">
                        {type === 'MIN_TIME' ? '최단 시간' : type === 'MIN_TRANSFER' ? '최소 환승' : '최소 도보'}
                      </Text>
                      <Switch
                        value={transitPriorityType === type}
                        onValueChange={() => setTransitPriorityType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />}
                  </View>
                ))}
              </View>
            </View>

            {/* 자가용 경로 옵션(2026-09-23 도입) — TMap searchOption 매핑은 플라스크
                tmap_route.py 참고. 대중교통과 달리 "무엇을 최소화할지"가 아니라 "추천"이라는
                자체 균형 알고리즘이 하나 더 있어(실측상 최단시간과 거의 겹침, 무료우선만 확실히
                다른 트레이드오프) 세 옵션 모두 유지한다. */}
            <View className="px-4 mb-5">
              <Text className="text-[13px] font-medium text-mutedForeground mb-2 mt-1 pl-1">자가용 경로 옵션</Text>
              <View className="bg-input rounded-xl px-4">
                {(['RECOMMEND', 'MIN_TIME', 'MIN_TOLL'] as DrivingPriorityType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View className="flex-row items-center justify-between py-3">
                      <Text className="text-[15px] text-foreground font-normal">
                        {type === 'RECOMMEND' ? '추천' : type === 'MIN_TIME' ? '최단 시간' : '무료 우선'}
                      </Text>
                      <Switch
                        value={drivingPriorityType === type}
                        onValueChange={() => setDrivingPriorityType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />}
                  </View>
                ))}
              </View>
            </View>
          </>
        )}
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // BottomSheetScrollView 전용 prop(className 미지원) — 그대로 유지. indicator/background는
  // 라이트/다크에 따라 바뀌어야 해서 컴포넌트 안에서 colors로 계산한다(아래 참고).
  content: { paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
});
