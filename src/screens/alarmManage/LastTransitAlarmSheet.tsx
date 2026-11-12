import { colors } from '@/src/config/theme';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { createJourneysApi, ensureFutureDateTime, LastTransitJourneyPayload, JourneyDetail, maskToRepeatDays, repeatDaysToMask } from '@/src/api/journeys';
import { alarmService } from '@/src/services/alarmService';
import { extractApiErrorMessage } from '@/src/utils/notifications';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { usePlaces } from '@/src/hooks/usePlaces';
import { buildCurrentSelection, REGISTERED_HOME_ID, withRegisteredHome } from '@/src/utils/addressSearchHelpers';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { Feather } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native';

const journeysApi = createJourneysApi();

function fromJourneyDetail(d: JourneyDetail): LastTransitAlarm {
  return {
    id: String(d.journey_id),
    journeyId: d.journey_id,
    home_name: d.dest_name,
    home_address: d.dest_address,
    home_lat: d.dest_lat,
    home_lng: d.dest_lng,
    repeat: maskToRepeatDays(d.repeat_days),
    enabled: d.is_active,
    date: d.plan_date,
  };
}

const REPEAT_DAYS = [
  { short: '월', full: '월요일마다' },
  { short: '화', full: '화요일마다' },
  { short: '수', full: '수요일마다' },
  { short: '목', full: '목요일마다' },
  { short: '금', full: '금요일마다' },
  { short: '토', full: '토요일마다' },
  { short: '일', full: '일요일마다' },
];

type ViewType = 'edit' | 'homePlace';

interface LastTransitAlarm {
  id: string;
  journeyId?: number;
  home_name: string;
  home_address: string;
  home_lat?: number;
  home_lng?: number;
  repeat: string[];
  enabled: boolean;
  date?: string;
}

interface Props {
  onClose: () => void;
  initialMode: 'add' | 'edit';
  editJourneyId?: number;
  initialAlarm?: any;
}

const DEFAULT_ALARM: LastTransitAlarm = {
  id: '', home_name: '', home_address: '', home_lat: undefined, home_lng: undefined,
  repeat: ['안함'], enabled: true,
};

export default function LastTransitAlarmSheet({ onClose, initialMode, editJourneyId, initialAlarm }: Props) {
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);
  const { selectedDate, bumpAlarmVersion, setSelectedDate } = useCalendarStore();

  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('edit');
  const [editAlarm, setEditAlarm] = useState<LastTransitAlarm>(() => {
    if (initialMode === 'edit' && editJourneyId && initialAlarm) {
      return { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId, home_name: initialAlarm.place };
    }
    // 새 막차 알람은 목적지가 거의 항상 "집"이라 등록된 귀가지로 기본값을 채운다(수정 가능) —
    // 개인/그룹 모드와 달리 유일하게 디폴트 자동 채움을 적용하는 이유.
    const { homeName, homeAddress, homeLat, homeLng } = useMemberSettingStore.getState();
    return {
      ...DEFAULT_ALARM,
      ...(homeName ? { home_name: homeName, home_address: homeAddress ?? '', home_lat: homeLat ?? undefined, home_lng: homeLng ?? undefined } : {}),
    };
  });
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 귀가지 검색 화면 진입 시점의 스냅샷 — tempPlace(탭할 때마다 바뀜)와 분리해서, 목록 순서/
  // "현재 설정된 주소" 배지가 탭 중에 흔들리지 않게 한다(addressSearchHelpers.ts 참고).
  const [initialSelection, setInitialSelection] = useState<SearchResult | null>(null);
  const [saving, setSaving] = useState(false);
  const isEditMode = !!editAlarm.id;

  // homePlace 화면(귀가지 검색)에서 뒤로가기(스와이프 포함)를 하면 edit으로 안 돌아가고 이
  // 시트 전체가 닫혀버리는 문제 방지(2026-08-26, DailyAlarmOverlay의 시트 전체 닫기 핸들러와
  // 같은 유형) — homePlace에서는 이 핸들러가 먼저 소비해서 edit으로 한 단계만 되돌리고,
  // edit에서 누르면 소비하지 않고 넘겨서 상위(DailyAlarmOverlay)가 시트 전체를 닫도록 한다.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (view !== 'edit') { setView('edit'); return true; }
      return false;
    });
    return () => sub.remove();
  }, [view]);

  useEffect(() => {
    loadPlaces().catch(() => {});
  }, [loadPlaces]);

  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) onClose();
  }, [onClose]);

  useEffect(() => {
    if (initialMode === 'edit' && editJourneyId) {
      const base = initialAlarm
        ? { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId, home_name: initialAlarm.place }
        : { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId };
      openEdit(base);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openHomePlace = () => {
    const current = buildCurrentSelection('current_home', editAlarm.home_name, editAlarm.home_address, editAlarm.home_lat, editAlarm.home_lng);
    setTempPlace(current);
    setInitialSelection(current);
    setView('homePlace');
  };
  const handleHomePlaceConfirm = () => {
    if (tempPlace?.lat && tempPlace?.lng) {
      setEditAlarm((prev) => ({
        ...prev,
        home_name: tempPlace.name,
        home_address: tempPlace.address,
        home_lat: tempPlace.lat,
        home_lng: tempPlace.lng,
      }));
      // 등록된 귀가지 칩은 Member.home에서 온 값이라 즐겨찾기(Place)로 다시 저장할 필요가
      // 없다 — 그대로 저장하면 같은 주소의 중복 즐겨찾기가 생긴다.
      if (tempPlace.id !== REGISTERED_HOME_ID) savePlace(tempPlace).catch(() => {});
    }
    setView('edit');
  };
  const openEdit = async (alarm: LastTransitAlarm) => {
    if (alarm.journeyId) {
      try {
        const res = await journeysApi.getJourney(alarm.journeyId);
        setEditAlarm(fromJourneyDetail(res.data));
      } catch {
        setEditAlarm(alarm);
      }
    } else {
      setEditAlarm(alarm);
    }
    setView('edit');
  };

  const saveWithBaseDate = async (baseDate: string) => {
    setSaving(true);
    try {
      // 막차 지남 여부는 서버가 실제 경로 조회로 판단(NO_ROUTE) — 여기선 과거 날짜만 막는다.
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const hasRepeat = !editAlarm.repeat.includes('안함') && editAlarm.repeat.length > 0;
      const repeatMask = repeatDaysToMask(editAlarm.repeat);
      const isPastDate = baseDate < todayStr;
      if (isPastDate && !hasRepeat) {
        Alert.alert('시간 오류', '이미 지난 날짜입니다. 날짜를 다시 설정해주세요.');
        setSaving(false);
        return;
      }
      const plan_date = isPastDate && hasRepeat
        ? ensureFutureDateTime(baseDate, `${baseDate}T00:00:00`, repeatMask).plan_date
        : baseDate;
      const payload: LastTransitJourneyPayload = {
        plan_date,
        dest_name: editAlarm.home_name,
        dest_address: editAlarm.home_address,
        dest_lat: editAlarm.home_lat!,
        dest_lng: editAlarm.home_lng!,
        repeat_days: repeatMask,
      };

      if (isEditMode && editAlarm.journeyId) {
        // priority_override는 이제 서버(Journey 엔티티)가 수정 시점에 직접 리셋한다
        // (JourneyService.updateLastTransitJourney 참고) — 프론트가 따로 지울 것 없음. 후보 카드
        // 캐시 정리도 updateLastTransit이 처리한다.
        const res = await journeysApi.updateLastTransit(editAlarm.journeyId, payload);
        if (res.data.journey_status === 'READY') {
          alarmService.start({ alarmType: 'lastTransit', destination: editAlarm.home_name, journeyId: editAlarm.journeyId, destLat: editAlarm.home_lat, destLng: editAlarm.home_lng, transportMode: toTransportMode(false), isLastMode: true, repeatDays: payload.repeat_days });
        } else if (res.data.journey_status === 'SCHEDULED') {
          alarmService.stop(editAlarm.journeyId);
        }
      } else {
        const res = await journeysApi.createLastTransit(payload);
        if (res.data.journey_status === 'READY') {
          alarmService.start({ alarmType: 'lastTransit', destination: editAlarm.home_name, journeyId: res.data.journey_id, destLat: editAlarm.home_lat, destLng: editAlarm.home_lng, transportMode: toTransportMode(false), isLastMode: true, repeatDays: payload.repeat_days });
        }
      }
      bumpAlarmVersion();
      // 과거 날짜에 반복 알람을 만들면 서버는 그대로 저장하지 않고 앵커를 가장 가까운 미래
      // 발생일로 전진시킨다(ensureFutureDateTime) — 화면(selectedDate)은 그대로 과거 날짜에
      // 머물러 있어서, 저장했는데 리스트에 아무것도 안 뜨는 것처럼 보이는 문제가 있었다.
      // 실제로 날짜가 바뀐 경우 화면도 그 날짜로 따라가서 방금 만든 알람을 바로 보여준다.
      if (payload.plan_date !== selectedDate) setSelectedDate(payload.plan_date);
      onClose();
    } catch (e: any) {
      console.error('막차 알람 저장 실패:', e);
      Alert.alert('저장 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!editAlarm.home_name || !editAlarm.home_lat || !editAlarm.home_lng) {
      Alert.alert('귀가지를 선택해주세요.');
      return;
    }
    if (!(await checkCoreAlarmPermissions())) return;

    // 기존 알람 수정이면 원래 날짜(editAlarm.date)를 유지 — selectedDate(현재 보고 있는 달력
    // 탭)로 덮어쓰면 앵커 날짜가 밀린다. 새 알람이면 date가 없어 selectedDate.
    await saveWithBaseDate(editAlarm.date ?? selectedDate);
  };

  const handleDelete = async () => {
    if (editAlarm.journeyId) {
      try {
        await journeysApi.deleteJourney(editAlarm.journeyId);
        // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
        alarmService.stop(editAlarm.journeyId);
      } catch (e: any) {
        Alert.alert('삭제 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.'));
        return;
      }
    }
    bumpAlarmVersion();
    onClose();
  };

  const toggleRepeat = (day: string) => {
    setEditAlarm((prev) => {
      if (day === '안함') return { ...prev, repeat: ['안함'] };
      const has = prev.repeat.includes(day);
      let next = has
        ? prev.repeat.filter((r) => r !== day)
        : prev.repeat.filter((r) => r !== '안함').concat(day);
      if (next.length === 0) next = ['안함'];
      return { ...prev, repeat: next };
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
      animateOnMount={false}
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.background}
    >
      {/* ── 수정/추가 화면 ── */}
      {view === 'edit' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={onClose}>
              <Feather name="x" size={22} color={colors.foreground} />
            </TouchableOpacity>
            <Text style={styles.title}>{isEditMode ? '막차 알람 수정' : '막차 알람 추가'}</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
              {saving
                ? <ActivityIndicator size="small" color={colors.inverseText} />
                : <Feather name="check" size={20} color={colors.inverseText} />
              }
            </TouchableOpacity>
          </View>

          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.lastTransitInfo}>
              <Text style={styles.lastTransitBig}>막차</Text>
              <Text style={styles.lastTransitDesc}>설정한 귀가지까지의 막차를 기준으로 알람을 드립니다.</Text>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldGroupLabel}>귀가지</Text>
              <TouchableOpacity style={styles.fieldRow} onPress={openHomePlace} activeOpacity={0.7}>
                <Feather name="map-pin" size={17} color={ALARM_TYPE_META.lastTransit.color} />
                <Text style={styles.fieldValue}>{editAlarm.home_name || '귀가지 선택'}</Text>
                <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
              </TouchableOpacity>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldGroupLabel}>반복</Text>
              <View style={styles.dayPillRow}>
                {REPEAT_DAYS.map(({ short, full }) => {
                  const selected = editAlarm.repeat.includes(full);
                  return (
                    <TouchableOpacity
                      key={full}
                      style={[styles.dayPill, selected && styles.dayPillSelected]}
                      onPress={() => toggleRepeat(full)}
                    >
                      <Text style={[styles.dayPillText, selected && styles.dayPillTextSelected]}>{short}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {isEditMode && (
              <View style={styles.deleteContainer}>
                <TouchableOpacity style={styles.deleteButton} onPress={handleDelete}>
                  <Text style={styles.deleteButtonText}>알람삭제</Text>
                </TouchableOpacity>
              </View>
            )}
          </BottomSheetScrollView>
        </>
      )}

      {/* ── 귀가지 선택 화면 ── */}
      {view === 'homePlace' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setView('edit')}>
              <Feather name="chevron-left" size={22} color={colors.foreground} />
            </TouchableOpacity>
            <Text style={styles.title}>귀가지</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handleHomePlaceConfirm}>
              <Feather name="check" size={20} color={colors.inverseText} />
            </TouchableOpacity>
          </View>
          <AddressSearchView
            key={searchKey}
            initialResults={withRegisteredHome(places, initialSelection)}
            selectedId={tempPlace?.id}
            onSelect={(item) => setTempPlace(item)}
            onDeleteServerPlace={deletePlace}
          />
        </>
      )}

    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  indicator: { backgroundColor: colors.border, width: 40 },
  background: { backgroundColor: colors.card, borderRadius: 20 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  headerBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: colors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  saveBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: ALARM_TYPE_META.lastTransit.color,
    alignItems: 'center', justifyContent: 'center',
  },
  content: { paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
  lastTransitInfo: { alignItems: 'center', paddingVertical: 24, backgroundColor: colors.input, borderRadius: 16, marginBottom: 16 },
  lastTransitBig: { fontSize: 36, fontWeight: '700', color: colors.foreground, marginBottom: 10 },
  lastTransitDesc: { fontSize: 13, color: colors.mutedForeground, textAlign: 'center', lineHeight: 20, paddingHorizontal: 24 },
  fieldGroup: { marginBottom: 16 },
  fieldGroupLabel: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground, marginBottom: 8 },
  fieldRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.input, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 14,
  },
  fieldValue: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.foreground },
  dayPillRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dayPill: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.input, alignItems: 'center', justifyContent: 'center' },
  dayPillSelected: { backgroundColor: colors.primary },
  dayPillText: { fontSize: 13, fontWeight: '700', color: colors.mutedForeground },
  dayPillTextSelected: { color: colors.foreground },
  deleteContainer: { alignItems: 'center', marginTop: 8 },
  deleteButton: {
    backgroundColor: colors.destructive, borderRadius: 24,
    paddingVertical: 14, paddingHorizontal: 48,
  },
  deleteButtonText: { fontSize: 16, fontWeight: '600', color: colors.inverseText },
});
