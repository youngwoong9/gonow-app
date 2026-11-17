import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { createJourneysApi, ensureFutureDateTime, LastTransitJourneyPayload, JourneyDetail, maskToRepeatDays, repeatDaysToMask } from '@/src/api/journeys';
import { alarmService } from '@/src/services/alarmService';
import { extractApiErrorMessage } from '@/src/utils/notifications';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { usePlaces } from '@/src/hooks/usePlaces';
import { buildCurrentSelection, REGISTERED_HOME_ID, withRegisteredHome } from '@/src/utils/addressSearchHelpers';
import { sameStringSet } from '@/src/utils/formDirty';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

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

const DEFAULT_ALARM: LastTransitAlarm = {
  id: '', home_name: '', home_address: '', home_lat: undefined, home_lng: undefined,
  repeat: ['안함'], enabled: true,
};

// BottomSheet가 아니라 일반 화면이다 — PersonalAlarmEditScreen.tsx 상단 주석 참고(WheelPicker가
// BottomSheetScrollView 안에서 스와이프를 못 받던 문제의 근본 해결). 막차는 WheelPicker를 안 써서
// 그 버그 자체는 없었지만, 개인/그룹과 구조를 통일하기 위해 동일하게 전체 화면으로 전환한다.
export default function LastTransitAlarmEditScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode: 'add' | 'edit'; journeyId?: string; place?: string }>();
  const initialMode = params.mode === 'edit' ? 'edit' : 'add';
  const editJourneyId = params.journeyId ? Number(params.journeyId) : undefined;
  const colors = useThemeColors();
  const alarmTypeMeta = getAlarmTypeMeta(colors);
  const { selectedDate, bumpAlarmVersion } = useCalendarStore();

  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('edit');
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 귀가지 검색 화면 진입 시점의 스냅샷 — tempPlace(탭할 때마다 바뀜)와 분리해서, 목록 순서/
  // "현재 설정된 주소" 배지가 탭 중에 흔들리지 않게 한다(addressSearchHelpers.ts 참고).
  const [initialSelection, setInitialSelection] = useState<SearchResult | null>(null);
  const [editAlarm, setEditAlarm] = useState<LastTransitAlarm>(() => {
    if (initialMode === 'edit' && editJourneyId && params.place) {
      return { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId, home_name: params.place };
    }
    // 새 막차 알람은 목적지가 거의 항상 "집"이라 등록된 귀가지로 기본값을 채운다(수정 가능) —
    // 개인/그룹 모드와 달리 유일하게 디폴트 자동 채움을 적용하는 이유.
    const { homeName, homeAddress, homeLat, homeLng } = useMemberSettingStore.getState();
    return {
      ...DEFAULT_ALARM,
      ...(homeName ? { home_name: homeName, home_address: homeAddress ?? '', home_lat: homeLat ?? undefined, home_lng: homeLng ?? undefined } : {}),
    };
  });
  const [saving, setSaving] = useState(false);
  const isEditMode = !!editAlarm.id;
  // 수정 화면에서 아무것도 안 바꾸고 저장하면(특히 이동 중) 서버가 출발지/상태를 불필요하게
  // 리셋한다 — 원본 스냅샷과 비교해 완전 무변경이면 버튼 자체를 막아 그 요청이 안 나가게 한다.
  const [originalAlarm, setOriginalAlarm] = useState<LastTransitAlarm | null>(null);
  const isUnchanged = isEditMode && originalAlarm != null
    && editAlarm.home_name === originalAlarm.home_name
    && editAlarm.home_address === originalAlarm.home_address
    && editAlarm.home_lat === originalAlarm.home_lat
    && editAlarm.home_lng === originalAlarm.home_lng
    && sameStringSet(editAlarm.repeat, originalAlarm.repeat);

  // homePlace 화면(귀가지 검색)에서 뒤로가기(스와이프 포함)를 하면 edit으로 안 돌아가고 화면이
  // 통째로 닫혀버리는 문제 방지 — homePlace에서는 이 핸들러가 먼저 소비해서 edit으로 한 단계만
  // 되돌리고, edit에서는 등록하지 않아 기본 동작(router.back())에 맡긴다.
  useEffect(() => {
    if (Platform.OS !== 'android' || view !== 'homePlace') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView('edit');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  useEffect(() => {
    loadPlaces().catch(() => {});
  }, [loadPlaces]);

  useEffect(() => {
    if (initialMode === 'edit' && editJourneyId) {
      const base = params.place
        ? { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId, home_name: params.place }
        : { ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId };
      openEdit(base);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openEdit = async (alarm: LastTransitAlarm) => {
    if (alarm.journeyId) {
      try {
        const res = await journeysApi.getJourney(alarm.journeyId);
        const resolved = fromJourneyDetail(res.data);
        setEditAlarm(resolved);
        setOriginalAlarm(resolved);
      } catch {
        setEditAlarm(alarm);
      }
    } else {
      setEditAlarm(alarm);
    }
  };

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
      router.back();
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
    router.back();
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
    <SafeAreaView className="flex-1 bg-card" edges={['top', 'bottom']}>
      {/* ── 수정/추가 화면 ── */}
      {view === 'edit' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => router.back()}>
              <Feather name="x" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground" numberOfLines={1}>{isEditMode ? '막차 알람 수정' : '막차 알람 추가'}</Text>
            <TouchableOpacity
              className="w-9 h-9 rounded-full items-center justify-center"
              style={{ backgroundColor: alarmTypeMeta.lastTransit.color, opacity: isUnchanged ? 0.4 : 1 }}
              onPress={handleSave}
              disabled={saving || isUnchanged}
            >
              {saving
                ? <ActivityIndicator size="small" color={colors.inverseText} />
                : <Feather name="check" size={20} className="text-inverseText" />
              }
            </TouchableOpacity>
          </View>

          <ScrollView
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 }}
            showsVerticalScrollIndicator={false}
          >
            <View className="items-center py-6 bg-input rounded-2xl mb-4">
              <Text className="text-[36px] font-bold text-foreground mb-[10px]">막차</Text>
              <Text className="text-[13px] text-mutedForeground text-center leading-5 px-6">설정한 귀가지까지의 막차를 기준으로 알람을 드립니다.</Text>
            </View>

            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">귀가지</Text>
              <TouchableOpacity
                className="flex-row items-center gap-[10px] bg-input rounded-2xl px-[14px] py-[14px]"
                onPress={openHomePlace}
                activeOpacity={0.7}
              >
                <Feather name="map-pin" size={17} color={alarmTypeMeta.lastTransit.color} />
                <Text className="flex-1 text-[15px] font-semibold text-foreground">{editAlarm.home_name || '귀가지 선택'}</Text>
                <Feather name="chevron-right" size={16} className="text-mutedForeground" />
              </TouchableOpacity>
            </View>

            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">반복</Text>
              <View className="flex-row justify-between">
                {REPEAT_DAYS.map(({ short, full }) => {
                  const selected = editAlarm.repeat.includes(full);
                  return (
                    <TouchableOpacity
                      key={full}
                      className={`w-9 h-9 rounded-full items-center justify-center ${selected ? 'bg-primary' : 'bg-input'}`}
                      onPress={() => toggleRepeat(full)}
                    >
                      <Text className={`text-[13px] font-bold ${selected ? 'text-primaryForeground' : 'text-mutedForeground'}`}>{short}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {isEditMode && (
              <View className="items-center mt-2">
                <TouchableOpacity className="bg-destructive rounded-3xl py-3.5 px-12" onPress={handleDelete}>
                  <Text className="text-base font-semibold text-inverseText">알람삭제</Text>
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>
        </>
      )}

      {/* ── 귀가지 선택 화면 ── */}
      {view === 'homePlace' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('edit')}>
              <Feather name="chevron-left" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">귀가지</Text>
            <TouchableOpacity
              className="w-9 h-9 rounded-full items-center justify-center"
              style={{ backgroundColor: alarmTypeMeta.lastTransit.color }}
              onPress={handleHomePlaceConfirm}
            >
              <Feather name="check" size={20} className="text-inverseText" />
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
    </SafeAreaView>
  );
}
