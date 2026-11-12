import { colors } from '@/src/config/theme';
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
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);

  const [transitPriorityType, setTransitPriorityType] = useState<TransitPriorityType>('MIN_TIME');
  const [drivingPriorityType, setDrivingPriorityType] = useState<DrivingPriorityType>('RECOMMEND');
  const [transitType, setTransitType] = useState<TransitType>('ALL');
  const [leaveTime, setLeaveTime] = useState(10);
  const [fetching, setFetching] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    membersApi.getMyProfile()
      .then((res) => {
        setTransitPriorityType(res.data.transit_priority_type);
        setDrivingPriorityType(res.data.driving_priority_type);
        setTransitType(res.data.transit_type);
        setLeaveTime(res.data.preparation_time);
      })
      .catch(() => {})
      .finally(() => setFetching(false));
  }, []);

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
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.background}
    >
      <BottomSheetScrollView contentContainerStyle={styles.content}>
        {/* 헤더 */}
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.headerBtn}>
            <Feather name="x" size={22} color={colors.foreground} />
          </TouchableOpacity>
          <Text style={styles.title}>개인설정</Text>
          <TouchableOpacity onPress={handleSave} style={styles.saveBtn} disabled={saving || fetching}>
            {saving
              ? <ActivityIndicator size="small" color={colors.foreground} />
              : <Feather name="check" size={20} color={colors.foreground} />
            }
          </TouchableOpacity>
        </View>

        {fetching ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={colors.mutedForeground} />
          </View>
        ) : (
          <>
            {/* 여유시간 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>여유시간</Text>
              <View style={styles.sectionBox}>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>준비 및 여유시간</Text>
                  <View style={styles.timeControl}>
                    <TouchableOpacity
                      onPress={() => setLeaveTime((p) => Math.max(5, p - 5))}
                      style={[styles.timeBtn, leaveTime <= 5 && styles.timeBtnDisabled]}
                      disabled={leaveTime <= 5}
                    >
                      <Feather name="minus" size={16} color={leaveTime <= 5 ? colors.muted : colors.mutedForeground} />
                    </TouchableOpacity>
                    <Text style={styles.timeValue}>{leaveTime}분</Text>
                    <TouchableOpacity
                      onPress={() => setLeaveTime((p) => Math.min(60, p + 5))}
                      style={[styles.timeBtn, leaveTime >= 60 && styles.timeBtnDisabled]}
                      disabled={leaveTime >= 60}
                    >
                      <Feather name="plus" size={16} color={leaveTime >= 60 ? colors.muted : colors.mutedForeground} />
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>

            {/* 선호 대중교통 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>선호 대중교통</Text>
              <View style={styles.sectionBox}>
                {(['ALL', 'SUBWAY', 'BUS'] as TransitType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View style={styles.row}>
                      <Text style={styles.rowLabel}>
                        {type === 'SUBWAY' ? '지하철' : type === 'BUS' ? '버스' : '상관없음'}
                      </Text>
                      <Switch
                        value={transitType === type}
                        onValueChange={() => setTransitType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View style={styles.separator} />}
                  </View>
                ))}
              </View>
            </View>

            {/* 대중교통 경로 옵션 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>대중교통 경로 옵션</Text>
              <View style={styles.sectionBox}>
                {(['MIN_TIME', 'MIN_TRANSFER', 'MIN_WALK'] as TransitPriorityType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View style={styles.row}>
                      <Text style={styles.rowLabel}>
                        {type === 'MIN_TIME' ? '최단 시간' : type === 'MIN_TRANSFER' ? '최소 환승' : '최소 도보'}
                      </Text>
                      <Switch
                        value={transitPriorityType === type}
                        onValueChange={() => setTransitPriorityType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View style={styles.separator} />}
                  </View>
                ))}
              </View>
            </View>

            {/* 자가용 경로 옵션(2026-09-23 도입) — TMap searchOption 매핑은 플라스크
                tmap_route.py 참고. 대중교통과 달리 "무엇을 최소화할지"가 아니라 "추천"이라는
                자체 균형 알고리즘이 하나 더 있어(실측상 최단시간과 거의 겹침, 무료우선만 확실히
                다른 트레이드오프) 세 옵션 모두 유지한다. */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>자가용 경로 옵션</Text>
              <View style={styles.sectionBox}>
                {(['RECOMMEND', 'MIN_TIME', 'MIN_TOLL'] as DrivingPriorityType[]).map((type, i, arr) => (
                  <View key={type}>
                    <View style={styles.row}>
                      <Text style={styles.rowLabel}>
                        {type === 'RECOMMEND' ? '추천' : type === 'MIN_TIME' ? '최단 시간' : '무료 우선'}
                      </Text>
                      <Switch
                        value={drivingPriorityType === type}
                        onValueChange={() => setDrivingPriorityType(type)}
                        trackColor={{ false: colors.border, true: colors.success }}
                        thumbColor={colors.inverseText}
                      />
                    </View>
                    {i < arr.length - 1 && <View style={styles.separator} />}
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
  indicator: { backgroundColor: colors.border, width: 40 },
  background: { backgroundColor: colors.card, borderRadius: 20 },
  content: { paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
  loadingContainer: { flex: 1, alignItems: 'center', paddingTop: 60 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
  },
  headerBtn: { padding: 4 },
  title: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  saveBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
  },
  section: { paddingHorizontal: 16, marginBottom: 20 },
  sectionTitle: {
    fontSize: 13, fontWeight: '500', color: colors.mutedForeground,
    marginBottom: 8, marginTop: 4, paddingLeft: 4,
  },
  sectionBox: { backgroundColor: colors.input, borderRadius: 12, paddingHorizontal: 16 },
  row: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', paddingVertical: 12,
  },
  rowLabel: { fontSize: 15, color: colors.foreground, fontWeight: '400' },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  timeControl: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  timeBtn: {
    width: 28, height: 28, borderRadius: 14,
    borderWidth: 1, borderColor: colors.mutedForeground,
    alignItems: 'center', justifyContent: 'center',
  },
  timeBtnDisabled: { borderColor: colors.border },
  timeValue: {
    fontSize: 15, fontWeight: '500', color: colors.mutedForeground,
    minWidth: 36, textAlign: 'center',
  },
});
