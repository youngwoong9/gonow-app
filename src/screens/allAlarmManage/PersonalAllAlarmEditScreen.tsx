import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import MiniCalendar from '@/src/components/common/MiniCalendar';
import { SegmentedToggle } from '@/src/components/common/SegmentedToggle';
import { WheelPicker } from '@/src/components/common/WheelPicker';
import { getErrorMessage } from '@/src/api/client';
import { createJourneysApi, ensureFutureDateTime, JourneyDetail, maskToRepeatDays, PersonalJourneyPayload, repeatDaysToMask, targetTimeToAmpmHourMinute, toTargetTime } from '@/src/api/journeys';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { alarmService } from '@/src/services/alarmService';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { usePlaces } from '@/src/hooks/usePlaces';
import { buildCurrentSelection, REGISTERED_HOME_ID, withRegisteredHome } from '@/src/utils/addressSearchHelpers';
import { sameStringSet } from '@/src/utils/formDirty';
import { useCalendarStore } from '@/src/store/calendarStore';
import { Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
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

const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
const REPEAT_DAYS = [
  { short: '월', full: '월요일마다' },
  { short: '화', full: '화요일마다' },
  { short: '수', full: '수요일마다' },
  { short: '목', full: '목요일마다' },
  { short: '금', full: '금요일마다' },
  { short: '토', full: '토요일마다' },
  { short: '일', full: '일요일마다' },
];
const AMPM = ['오전', '오후'];
const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
// 5분 단위(캐시 적중률 — subway_schedule.py의 MODE_DEADLINE 캐시 키가 분 단위까지 포함함)
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

type Transport = 'public' | 'car';
type ViewType = 'edit' | 'place' | 'date';

interface Alarm {
  id: string;
  journeyId?: number;
  ampm: string;
  hour: string;
  minute: string;
  dest_name: string;
  dest_address: string;
  dest_lat?: number;
  dest_lng?: number;
  repeat: string[];
  enabled: boolean;
  transport: Transport;
  date: string;
}

function fromJourneyDetail(d: JourneyDetail, planDate: string): Alarm {
  const { ampm, hour, minute } = targetTimeToAmpmHourMinute(d.target_time);
  return {
    id: String(d.journey_id),
    journeyId: d.journey_id,
    ampm, hour, minute,
    dest_name: d.dest_name,
    dest_address: d.dest_address,
    dest_lat: d.dest_lat,
    dest_lng: d.dest_lng,
    repeat: maskToRepeatDays(d.repeat_days),
    enabled: d.is_active,
    transport: d.transport_type === 'TRANSIT' ? 'public' : 'car',
    // plan_date는 서비스데이로 정규화돼 target_time 날짜와 다를 수 있다(자정 넘긴 목표시각) —
    // 실제 날짜는 target_time 기준으로 써야 재저장 시 값이 밀리지 않는다.
    date: d.target_time ? d.target_time.slice(0, 10) : planDate,
  };
}

function formatDateLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getFullYear()}년 ${String(d.getMonth() + 1).padStart(2, '0')}월 ${String(d.getDate()).padStart(2, '0')}일 ${DAY_LABEL[d.getDay()]}요일`;
}

// 이 화면은 백그라운드 GPS 추적 때문에 자정을 넘겨서도 계속 떠 있을 수 있는 앱(모듈은 앱
// 시작/마지막 리로드 시점에 딱 한 번만 평가됨)이라, 모듈 최상단 상수로 고정해두면 자정이
// 지나도 값이 안 바뀌는 버그가 생긴다 — "추가" 시 기본 날짜가 어제로 뜨게 됨. 호출 시점마다
// 새로 계산한다(LastTransitAllAlarmSheet.tsx와 동일 이유, 2026-08-25 발견).
function getTodayStr(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

const DEFAULT_ALARM: Alarm = {
  id: '', ampm: '오전', hour: '7', minute: '00',
  dest_name: '', dest_address: '', dest_lat: undefined, dest_lng: undefined,
  repeat: ['안함'], enabled: true, transport: 'public', date: '',
};

// BottomSheet가 아니라 일반 화면이다 — PersonalAlarmEditScreen.tsx 상단 주석 참고(WheelPicker가
// BottomSheetScrollView 안에서 스와이프를 못 받던 문제의 근본 해결). PersonalAllAlarmSheet.tsx의
// 'list' 뷰는 그대로 바텀시트로 남고, 여기(이전의 'edit'/'place'/'date' 뷰)만 분리됐다 — 저장/삭제
// 성공 시 bumpAlarmVersion()만 호출하면 list 시트가 자기 alarmVersion 구독으로 알아서
// 새로고침된다(같은 컴포넌트가 아니게 됐으므로 여기서 직접 loadAlarms()를 부르지 않는다).
export default function PersonalAllAlarmEditScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ journeyId?: string }>();
  const editJourneyId = params.journeyId ? Number(params.journeyId) : undefined;
  const colors = useThemeColors();
  const alarmTypeMeta = getAlarmTypeMeta(colors);
  const { bumpAlarmVersion } = useCalendarStore();
  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('edit');
  const [editAlarm, setEditAlarm] = useState<Alarm>(DEFAULT_ALARM);
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 목적지 검색 화면 진입 시점의 스냅샷 — tempPlace(탭할 때마다 바뀜)와 분리해서, 목록 순서/
  // "현재 설정된 주소" 배지가 탭 중에 흔들리지 않게 한다(addressSearchHelpers.ts 참고).
  const [initialSelection, setInitialSelection] = useState<SearchResult | null>(null);
  const [saving, setSaving] = useState(false);
  const isEditMode = !!editAlarm.id;
  // 수정 화면에서 아무것도 안 바꾸고 저장하면(특히 이동 중) 서버가 출발지/상태를 불필요하게
  // 리셋한다 — 원본 스냅샷과 비교해 완전 무변경이면 버튼 자체를 막아 그 요청이 안 나가게 한다.
  const [originalAlarm, setOriginalAlarm] = useState<Alarm | null>(null);
  const isUnchanged = isEditMode && originalAlarm != null
    && editAlarm.dest_name === originalAlarm.dest_name
    && editAlarm.dest_address === originalAlarm.dest_address
    && editAlarm.dest_lat === originalAlarm.dest_lat
    && editAlarm.dest_lng === originalAlarm.dest_lng
    && editAlarm.date === originalAlarm.date
    && editAlarm.ampm === originalAlarm.ampm
    && editAlarm.hour === originalAlarm.hour
    && editAlarm.minute === originalAlarm.minute
    && editAlarm.transport === originalAlarm.transport
    && sameStringSet(editAlarm.repeat, originalAlarm.repeat);

  useEffect(() => { loadPlaces().catch(() => {}); }, [loadPlaces]);

  // place/date 화면에서 뒤로가기(스와이프 포함)를 하면 edit으로 안 돌아가고 화면이 통째로
  // 닫혀버리는 문제 방지 — place/date에서는 이 핸들러가 먼저 소비해서 edit으로 한 단계만
  // 되돌리고, edit에서는 등록하지 않아 기본 동작(router.back())에 맡긴다.
  useEffect(() => {
    if (Platform.OS !== 'android' || view === 'edit') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView('edit');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  useEffect(() => {
    if (editJourneyId) {
      openEdit({ ...DEFAULT_ALARM, id: String(editJourneyId), journeyId: editJourneyId });
    } else {
      setEditAlarm({ ...DEFAULT_ALARM, ...targetTimeToAmpmHourMinute(new Date().toISOString()), minute: '00', date: getTodayStr() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openEdit = async (alarm: Alarm) => {
    if (alarm.journeyId) {
      try {
        const res = await journeysApi.getJourney(alarm.journeyId);
        const resolved = fromJourneyDetail(res.data, alarm.date);
        setEditAlarm(resolved);
        setOriginalAlarm(resolved);
      } catch {
        setEditAlarm(alarm);
      }
    } else {
      setEditAlarm(alarm);
    }
  };

  const openPlace = () => {
    const current = buildCurrentSelection('current_dest', editAlarm.dest_name, editAlarm.dest_address, editAlarm.dest_lat, editAlarm.dest_lng);
    setTempPlace(current);
    setInitialSelection(current);
    setView('place');
  };

  const handlePlaceConfirm = () => {
    if (tempPlace?.lat && tempPlace?.lng) {
      setEditAlarm((prev) => ({ ...prev, dest_name: tempPlace.name, dest_address: tempPlace.address, dest_lat: tempPlace.lat, dest_lng: tempPlace.lng }));
      // 등록된 귀가지 칩은 Member.home에서 온 값이라 즐겨찾기(Place)로 다시 저장할 필요가
      // 없다 — 그대로 저장하면 같은 주소의 중복 즐겨찾기가 생긴다.
      if (tempPlace.id !== REGISTERED_HOME_ID) savePlace(tempPlace).catch(() => {});
    }
    setView('edit');
  };

  const handleSave = async () => {
    if (!editAlarm.dest_name) { Alert.alert('목적지를 선택해주세요.'); return; }
    if (!isEditMode && (!editAlarm.dest_lat || !editAlarm.dest_lng)) { Alert.alert('목적지를 선택해주세요.'); return; }
    if (!editAlarm.date) { Alert.alert('날짜를 선택해주세요.'); return; }
    if (!(await checkCoreAlarmPermissions())) return;
    setSaving(true);
    try {
      const rawTime = toTargetTime(editAlarm.date, editAlarm.ampm, editAlarm.hour, editAlarm.minute);
      const isPast = new Date(rawTime) <= new Date();
      const hasRepeat = !editAlarm.repeat.includes('안함') && editAlarm.repeat.length > 0;
      const repeatMask = repeatDaysToMask(editAlarm.repeat);
      if (isPast && !hasRepeat) {
        Alert.alert('시간 오류', '이미 지난 시간입니다. 시간을 다시 설정해주세요.');
        setSaving(false);
        return;
      }
      const { plan_date, target_time } = hasRepeat
        ? ensureFutureDateTime(editAlarm.date, rawTime, repeatMask)
        : { plan_date: editAlarm.date, target_time: rawTime };

      const payload: PersonalJourneyPayload = {
        plan_date,
        target_time,
        dest_name: editAlarm.dest_name,
        dest_address: editAlarm.dest_address,
        dest_lat: editAlarm.dest_lat!,
        dest_lng: editAlarm.dest_lng!,
        transport_type: editAlarm.transport === 'public' ? 'TRANSIT' : 'DRIVING',
        repeat_days: repeatMask,
      };

      if (isEditMode && editAlarm.journeyId) {
        // priority_override는 이제 서버(Journey 엔티티)가 수정 시점에 직접 리셋한다
        // (JourneyService.updatePersonalJourney 참고) — 프론트가 따로 지울 것 없음. 후보 카드
        // 캐시 정리도 updatePersonal이 처리한다.
        const res = await journeysApi.updatePersonal(editAlarm.journeyId, payload);
        if (res.data.journey_status === 'READY') {
          alarmService.start({ alarmType: 'personal', destination: payload.dest_name, journeyId: editAlarm.journeyId, destLat: editAlarm.dest_lat, destLng: editAlarm.dest_lng, transportMode: toTransportMode(editAlarm.transport === 'car'), repeatDays: payload.repeat_days });
        } else if (res.data.journey_status === 'SCHEDULED') {
          alarmService.stop(editAlarm.journeyId);
        }
      } else {
        const res = await journeysApi.createPersonal(payload);
        if (res.data.journey_status === 'READY') {
          alarmService.start({ alarmType: 'personal', destination: payload.dest_name, journeyId: res.data.journey_id, destLat: editAlarm.dest_lat, destLng: editAlarm.dest_lng, transportMode: toTransportMode(editAlarm.transport === 'car'), repeatDays: payload.repeat_days });
        }
      }
      bumpAlarmVersion();
      router.back();
    } catch (e) {
      Alert.alert('저장 실패', getErrorMessage(e, '다시 시도해주세요.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (editAlarm.journeyId) {
      try {
        await journeysApi.deleteJourney(editAlarm.journeyId);
        // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
        alarmService.stop(editAlarm.journeyId);
      } catch (e) { Alert.alert('삭제 실패', getErrorMessage(e, '다시 시도해주세요.')); return; }
    }
    bumpAlarmVersion();
    router.back();
  };

  const toggleRepeat = (day: string) => {
    setEditAlarm((prev) => {
      if (day === '안함') return { ...prev, repeat: ['안함'] };
      const has = prev.repeat.includes(day);
      let next = has ? prev.repeat.filter((r) => r !== day) : prev.repeat.filter((r) => r !== '안함').concat(day);
      if (next.length === 0) next = ['안함'];
      return { ...prev, repeat: next };
    });
  };

  return (
    <SafeAreaView className="flex-1 bg-card" edges={['top', 'bottom']}>
      {/* ── 수정/추가 ── */}
      {view === 'edit' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => router.back()}><Feather name="x" size={22} className="text-foreground" /></TouchableOpacity>
            <Text className="text-base font-semibold text-foreground" numberOfLines={1}>{isEditMode ? '개인 알람 수정' : '개인 알람 추가'}</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.personal.color, opacity: isUnchanged ? 0.4 : 1 }} onPress={handleSave} disabled={saving || isUnchanged}>
              {saving ? <ActivityIndicator size="small" color={colors.inverseText} /> : <Feather name="check" size={20} className="text-inverseText" />}
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 }} showsVerticalScrollIndicator={false}>
            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">어디로 가시나요?</Text>
              <TouchableOpacity className="flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px] mb-4" onPress={openPlace} activeOpacity={0.7}>
                <Feather name="map-pin" size={17} color={alarmTypeMeta.personal.color} />
                <Text className="flex-1 text-[15px] font-semibold text-foreground" numberOfLines={1}>{editAlarm.dest_name || '목적지 선택'}</Text>
                <Feather name="chevron-right" size={16} className="text-mutedForeground" />
              </TouchableOpacity>
            </View>

            <TouchableOpacity className="flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px] mb-4" onPress={() => setView('date')} activeOpacity={0.7}>
              <Feather name="calendar" size={17} color={alarmTypeMeta.personal.color} />
              <Text className="flex-1 text-[15px] font-semibold text-foreground">{editAlarm.date ? formatDateLabel(editAlarm.date) : '날짜 선택'}</Text>
              <Feather name="chevron-right" size={16} className="text-mutedForeground" />
            </TouchableOpacity>

            <View className="bg-input rounded-[18px] p-3 mb-4">
              <Text className="text-xs font-semibold text-mutedForeground text-center">목표 시각</Text>
              <View className="flex-row bg-input rounded-[14px] overflow-hidden mt-2">
                <View className="flex-1">
                  <WheelPicker items={AMPM} value={editAlarm.ampm} onChange={(v) => setEditAlarm((prev) => ({ ...prev, ampm: v }))} loop={false} />
                </View>
                <View className="flex-1">
                  <WheelPicker items={HOURS} value={editAlarm.hour} onChange={(v) => setEditAlarm((prev) => ({ ...prev, hour: v }))} />
                </View>
                <View className="w-3 items-center justify-center">
                  <Text className="text-xl font-extrabold text-foreground">:</Text>
                </View>
                <View className="flex-1">
                  <WheelPicker items={MINUTES} value={editAlarm.minute} onChange={(v) => setEditAlarm((prev) => ({ ...prev, minute: v }))} />
                </View>
              </View>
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

            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">이동 수단</Text>
              <SegmentedToggle
                value={editAlarm.transport}
                onChange={(v) => setEditAlarm((prev) => ({ ...prev, transport: v }))}
                options={[
                  { value: 'public', label: '대중교통', icon: (sel) => <MaterialCommunityIcons name="bus-side" size={16} className={sel ? 'text-primaryForeground' : 'text-mutedForeground'} /> },
                  { value: 'car', label: '자가용', icon: (sel) => <FontAwesome5 name="car-side" size={14} className={sel ? 'text-primaryForeground' : 'text-mutedForeground'} /> },
                ]}
              />
            </View>

            {isEditMode && (
              <View className="items-center mt-2">
                <TouchableOpacity className="bg-destructive rounded-[24px] py-[14px] px-12" onPress={handleDelete}><Text className="text-base font-semibold text-inverseText">알람삭제</Text></TouchableOpacity>
              </View>
            )}
          </ScrollView>
        </>
      )}

      {/* ── 날짜 선택 ── */}
      {view === 'date' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('edit')}><Feather name="chevron-left" size={22} className="text-foreground" /></TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">날짜 선택</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.personal.color }} onPress={() => setView('edit')}><Feather name="check" size={20} className="text-inverseText" /></TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 }} showsVerticalScrollIndicator={false}>
            <MiniCalendar
              selectedDate={editAlarm.date}
              onSelectDate={(date) => { setEditAlarm((prev) => ({ ...prev, date })); setView('edit'); }}
            />
          </ScrollView>
        </>
      )}

      {/* ── 목적지 ── */}
      {view === 'place' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('edit')}><Feather name="chevron-left" size={22} className="text-foreground" /></TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">목적지</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.personal.color }} onPress={handlePlaceConfirm}><Feather name="check" size={20} className="text-inverseText" /></TouchableOpacity>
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
