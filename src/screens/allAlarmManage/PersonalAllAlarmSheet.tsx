import { colors } from '@/src/config/theme';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import MiniCalendar from '@/src/components/common/MiniCalendar';
import { SegmentedToggle } from '@/src/components/common/SegmentedToggle';
import SwipeableAlarmCard from '@/src/components/common/SwipeableAlarmCard';
import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { getErrorMessage } from '@/src/api/client';
import { createJourneysApi, ensureFutureDateTime, getRepeatLabel, JourneyDetail, maskToRepeatDays, nextOccurrenceDate, PersonalJourneyPayload, repeatDaysToMask, targetTimeToAmpmHourMinute, toTargetTime } from '@/src/api/journeys';
import { ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { alarmService } from '@/src/services/alarmService';
import RouteCandidatesView from '@/src/screens/alarmManage/RouteCandidatesView';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { toTransportMode, handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getAlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import AlarmListCard from '@/src/components/common/AlarmListCard';
import AlarmCardSkeleton from '@/src/components/common/AlarmCardSkeleton';
import { usePlaces } from '@/src/hooks/usePlaces';
import { buildCurrentSelection, REGISTERED_HOME_ID, withRegisteredHome } from '@/src/utils/addressSearchHelpers';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { Picker } from '@react-native-picker/picker';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Platform, StyleSheet, Text, ToastAndroid, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const journeysApi = createJourneysApi();
const alarmsApi = createAlarmsApi();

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
const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

type Transport = 'public' | 'car';
type ViewType = 'list' | 'edit' | 'place' | 'date' | 'candidates';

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
  isActive?: boolean;
  myStatus?: string;
  departureAlarmTime: string | null;
  targetTime: string | null;
}

interface Props { onClose: () => void; initialEditId?: number; }

function fromAlarmItem(item: AlarmItem): Alarm {
  const { ampm, hour, minute } = targetTimeToAmpmHourMinute(item.target_time);
  return {
    id: String(item.journey_id),
    journeyId: item.journey_id ?? undefined,
    ampm, hour, minute,
    dest_name: item.dest_name,
    dest_address: '',
    dest_lat: item.dest_lat,
    dest_lng: item.dest_lng,
    repeat: maskToRepeatDays(item.repeat_days ?? 0),
    enabled: item.is_active,
    transport: item.transport_type === 'TRANSIT' ? 'public' : 'car',
    // UI 표시 기준(calendar_date, 개인은 항상 non-null이지만 방어적으로 plan_date 대체 유지)
    date: item.calendar_date ?? item.plan_date,
    isActive: ['MOVING'].includes(item.my_status),
    myStatus: item.my_status,
    departureAlarmTime: item.departure_alarm_time,
    targetTime: item.target_time,
  };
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
    departureAlarmTime: null,
    targetTime: d.target_time,
  };
}

function formatDateLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getFullYear()}년 ${String(d.getMonth() + 1).padStart(2, '0')}월 ${String(d.getDate()).padStart(2, '0')}일 ${DAY_LABEL[d.getDay()]}요일`;
}
function formatCardDate(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${DAY_LABEL[d.getDay()]}요일`;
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
  departureAlarmTime: null, targetTime: null,
};

export default function PersonalAllAlarmSheet({ onClose, initialEditId }: Props) {
  const bottomSheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['88%'], []);
  const { bumpAlarmVersion, alarmVersion } = useCalendarStore();
  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('list');
  const [alarms, setAlarms] = useState<Alarm[]>([]);
  // 시트는 터치 즉시 열고, 카드 목록 API 응답을 기다리는 동안엔 AlarmCardSkeleton으로
  // 대체한다(응답 도착 시 그 자리에 실제 카드로 교체) — loaded는 그 전환 시점만 표시.
  const [loaded, setLoaded] = useState(false);
  const [editAlarm, setEditAlarm] = useState<Alarm>(DEFAULT_ALARM);
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 목적지 검색 화면 진입 시점의 스냅샷 — tempPlace(탭할 때마다 바뀜)와 분리해서, 목록 순서/
  // "현재 설정된 주소" 배지가 탭 중에 흔들리지 않게 한다(addressSearchHelpers.ts 참고).
  const [initialSelection, setInitialSelection] = useState<SearchResult | null>(null);
  const [saving, setSaving] = useState(false);
  // 후보 알림 카드(2026-09-04) — DailyAlarmScreen과 동일한 패턴을 여기(타입별 전체 목록
  // 시트)에도 적용. 이 화면은 이번 세션 초반엔 빠져있었던 곳이라 뒤늦게 추가.
  const [candidatesSheet, setCandidatesSheet] = useState<{ journeyId: number; destination: string; myStatus?: string; isDrivingJourney?: boolean; destLat?: number; destLng?: number } | null>(null);
  // DEPARTING 카드 문구 분기용
  const routeCandidatesByKey = useRouteCandidatesStore((s) => s.byKey);
  const isEditMode = !!editAlarm.id;

  useEffect(() => { loadPlaces().catch(() => {}); }, [loadPlaces]);

  // 재조회(loadAlarms)와 실시간 패치(subscribeAlarmLocationUpdate)가 거의 동시에 발생할 때,
  // 먼저 나간 재조회가 네트워크 지연으로 나중에 도착하면 이미 반영된 최신 패치를 덮어써버리는
  // 경쟁 조건 방지용(2026-08-26). 매 loadAlarms 호출과 패치마다 세대를 올려서, 그 사이 더
  // 최신 정보가 이미 반영됐다면(세대가 바뀌었다면) 낡은 응답은 버린다.
  const loadGenRef = useRef(0);

  const loadAlarms = useCallback(async () => {
    const gen = ++loadGenRef.current;
    try {
      const res = await alarmsApi.getAlarmsByType('PERSONAL');
      if (loadGenRef.current !== gen) return;
      setAlarms((res.data ?? []).map(fromAlarmItem));
    } catch {
    } finally {
      setLoaded(true);
    }
    // alarmVersion 의존 이유: alarmService가 GPS 응답을 받을 때마다(target_time 등 로컬 패치로는
    // 못 따라잡는 값 포함) 이 값을 올려서 여기서도 다시 불러오게 한다.
  }, [alarmVersion]);

  useEffect(() => { loadAlarms(); }, [loadAlarms]);

  // 생성/수정 직후엔 서버가 아직 GPS 응답을 못 받아서 departureAlarmTime이 비어있는 채로
  // 카드가 렌더된다 — alarmService가 실제 GPS 응답을 받는 시점에 재조회 없이 바로 반영한다.
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      if (update.journeyId == null) return;
      loadGenRef.current++;
      setAlarms((prev) => prev.map((a) =>
        a.journeyId === update.journeyId
          ? { ...a, departureAlarmTime: update.departureAlarmTime, myStatus: update.status }
          : a
      ));
    });
  }, []);

  // 이 시트는 새 화면(라우트)이 아니라 MainCalendarScreen 위에 얹힌 오버레이라, MainCalendarScreen
  // 이 하단바 시트 전체를 닫는 뒤로가기 핸들러를 별도로 갖고 있다(2026-08-25). 그 핸들러가
  // "시트가 열려 있으면 통째로 닫는다"는 식으로만 판단해서, 이 시트 안에서 카드를 눌러 수정
  // 화면(edit)까지 들어간 상태로 뒤로가기(스와이프 포함)를 하면 목록(list)으로 안 돌아가고
  // 시트 전체가 닫혀버렸다(2026-08-26 발견). view 스택 한 단계만 되돌리고, list에서 누르면
  // 그제서야 상위 핸들러가 시트 전체를 닫도록 이번 이벤트를 소비하지 않고 넘긴다.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (view === 'list') return false;
      // candidates는 list에서 곧장 진입하므로 edit이 아니라 list로 되돌린다.
      setView(view === 'edit' || view === 'candidates' ? 'list' : 'edit');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  const consumedEditIdRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!initialEditId || alarms.length === 0) return;
    if (consumedEditIdRef.current === initialEditId) return;
    const match = alarms.find((a) => a.journeyId === initialEditId);
    if (match) {
      consumedEditIdRef.current = initialEditId;
      openEdit(match);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditId, alarms]);

  const handleSheetChange = useCallback((index: number) => { if (index === -1) onClose(); }, [onClose]);

  const openAdd = () => {
    setEditAlarm({ ...DEFAULT_ALARM, ...targetTimeToAmpmHourMinute(new Date().toISOString()), minute: '00', date: getTodayStr() });
    setView('edit');
  };

  const openEdit = async (alarm: Alarm) => {
    if (alarm.isActive) return;
    if (alarm.journeyId) {
      try {
        const res = await journeysApi.getJourney(alarm.journeyId);
        setEditAlarm(fromJourneyDetail(res.data, alarm.date));
      } catch {
        setEditAlarm(alarm);
      }
    } else {
      setEditAlarm(alarm);
    }
    setView('edit');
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
      await loadAlarms();
      bumpAlarmVersion();
      setView('list');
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
    setAlarms((prev) => prev.filter((a) => a.id !== editAlarm.id));
    bumpAlarmVersion();
    setView('list');
  };

  const toggleAlarm = (alarm: Alarm) => {
    const newEnabled = !alarm.enabled;
    setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: newEnabled } : a));
    if (alarm.journeyId) {
      journeysApi.toggleActive(alarm.journeyId, newEnabled).catch(() => {
        setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: !newEnabled } : a));
      });
      if (!newEnabled) {
        alarmService.stop(alarm.journeyId);
      } else if (!!alarm.myStatus && ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'].includes(alarm.myStatus)) {
        alarmService.start({ alarmType: 'personal', destination: alarm.dest_name, journeyId: alarm.journeyId, destLat: alarm.dest_lat, destLng: alarm.dest_lng, transportMode: toTransportMode(alarm.transport === 'car'), repeatDays: repeatDaysToMask(alarm.repeat) });
      }
    }
  };

  // DRIVING/TRANSIT 공통 카카오맵 딥링크 — 단일 딥링크 설계 (docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고)

  // 매번 새로 GPS를 잡아 열기까지 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts 참고),
  // 버튼이 멈춘 건지 헷갈리지 않도록 눌린 카드의 id만 로딩 표시한다.
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const handleNavigate = async (alarm: Alarm) => {
    setNavigatingId(alarm.id);
    try {
      await handleNavigateAlarm(alarm.dest_lat, alarm.dest_lng, alarm.transport === 'car');
    } finally {
      setNavigatingId(null);
    }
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
    <BottomSheet ref={bottomSheetRef} index={0} snapPoints={snapPoints} onChange={handleSheetChange}
      onClose={onClose} enablePanDownToClose enableDynamicSizing={false}
      handleIndicatorStyle={styles.indicator} backgroundStyle={styles.background}>

      {/* ── 목록 ── */}
      {view === 'list' && (
        <View style={{ flex: 1 }}>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={onClose}><Feather name="x" size={22} color={colors.foreground} /></TouchableOpacity>
            <Text style={styles.title}>개인</Text>
            <View style={{ width: 36 }} />
          </View>
          <View style={styles.datePillContainer}>
            <View style={styles.datePill}><Text style={styles.datePillText}>전체</Text></View>
          </View>
          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            {!loaded ? <AlarmCardSkeleton /> : [...alarms].sort((a, b) => {
              if (!a.date) return 1; if (!b.date) return -1;
              return a.date.localeCompare(b.date);
            }).map((alarm) => {
              const display = getAlarmTimeDisplay({
                targetAmpm: alarm.ampm,
                targetHour: alarm.hour,
                targetMinute: alarm.minute,
                targetTime: alarm.targetTime,
                departureAlarmTime: alarm.departureAlarmTime,
                planDate: nextOccurrenceDate(alarm.date, repeatDaysToMask(alarm.repeat)),
                myStatus: alarm.myStatus,
                noCandidatesReason: alarm.journeyId != null ? routeCandidatesByKey[`j_${alarm.journeyId}`]?.noCandidatesReason : null,
              });
              // MOVING은 편집 자체를 막는다(alarm.isActive) — 도착 완료는 더 이상 흐림 처리하지
              // 않는다(언제든 편집 가능한 카드를 "비활성"처럼 보여주는 신호가 돼 오해를 줬음).
              const dimmed = alarm.isActive;
              return (
              <SwipeableAlarmCard key={alarm.id} onDelete={async () => {
                if (alarm.journeyId) {
                  try {
                    await journeysApi.deleteJourney(alarm.journeyId);
                    // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                    alarmService.stop(alarm.journeyId);
                  } catch (e) { Alert.alert('삭제 실패', getErrorMessage(e, '다시 시도해주세요.')); return; }
                }
                setAlarms((prev) => prev.filter((a) => a.id !== alarm.id));
                bumpAlarmVersion();
              }}>
                <AlarmListCard
                  type="personal"
                  place={alarm.dest_name}
                  dateLabel={alarm.date ? formatCardDate(alarm.date) : undefined}
                  dimmed={dimmed}
                  display={display}
                  trailing={<>
                    {alarm.transport === 'public'
                      ? <MaterialCommunityIcons name="bus-side" size={15} color={ALARM_TYPE_META.personal.color} />
                      : <FontAwesome5 name="car-side" size={13} color={ALARM_TYPE_META.personal.color} />
                    }
                    {getRepeatLabel(alarm.repeat) !== '안함' && (
                      <Text style={styles.repeatLabel}>· {getRepeatLabel(alarm.repeat)}</Text>
                    )}
                  </>}
                  onPress={() => {
                    // 후보 알림 카드(2026-09-04) — DailyAlarmScreen과 동일하게 메인 영역
                    // 탭은 수정 대신 경로 후보 확인. 수정은 우측 연필 아이콘으로 이동.
                    // 이중 바텀시트 방지(2026-09-05) — 별도 시트를 새로 띄우지 않고 같은
                    // 시트 안에서 view만 전환한다.
                    if (!alarm.journeyId) return;
                    setCandidatesSheet({ journeyId: alarm.journeyId, destination: alarm.dest_name, myStatus: alarm.myStatus, isDrivingJourney: alarm.transport === 'car', destLat: alarm.dest_lat, destLng: alarm.dest_lng });
                    setView('candidates');
                  }}
                  onEditPress={() => {
                    if (alarm.isActive) {
                      Platform.OS === 'android'
                        ? ToastAndroid.show('이동 중에는 수정할 수 없어요.', ToastAndroid.SHORT)
                        : Alert.alert('', '이동 중에는 수정할 수 없어요.');
                      return;
                    }
                    openEdit(alarm);
                  }}
                  navigating={navigatingId === alarm.id}
                  onNavigatePress={() => handleNavigate(alarm)}
                  enabled={alarm.enabled}
                  onToggle={() => toggleAlarm(alarm)}
                />
              </SwipeableAlarmCard>
              );
            })}
          </BottomSheetScrollView>
          <TouchableOpacity style={[styles.fab, { bottom: 24 + insets.bottom }]} onPress={openAdd} activeOpacity={0.85}>
            <Feather name="plus" size={24} color={colors.foreground} />
          </TouchableOpacity>
        </View>
      )}

      {/* ── 수정/추가 ── */}
      {view === 'edit' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setView('list')}><Feather name="x" size={22} color={colors.foreground} /></TouchableOpacity>
            <Text style={styles.title}>{isEditMode ? '개인 알람 수정' : '개인 알람 추가'}</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
              {saving ? <ActivityIndicator size="small" color={colors.inverseText} /> : <Feather name="check" size={20} color={colors.inverseText} />}
            </TouchableOpacity>
          </View>

          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.fieldGroup}>
              <Text style={styles.fieldGroupLabel}>어디로 가시나요?</Text>
              <TouchableOpacity style={styles.fieldRow} onPress={openPlace} activeOpacity={0.7}>
                <Feather name="map-pin" size={17} color={ALARM_TYPE_META.personal.color} />
                <Text style={styles.fieldValue} numberOfLines={1}>{editAlarm.dest_name || '목적지 선택'}</Text>
                <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity style={styles.fieldRow} onPress={() => setView('date')} activeOpacity={0.7}>
              <Feather name="calendar" size={17} color={ALARM_TYPE_META.personal.color} />
              <Text style={styles.fieldValue}>{editAlarm.date ? formatDateLabel(editAlarm.date) : '날짜 선택'}</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
            </TouchableOpacity>

            <View style={styles.timeCard}>
              <Text style={styles.timeCardLabel}>목표 시각</Text>
              <View style={styles.pickerContainer}>
                <Picker selectedValue={editAlarm.ampm} onValueChange={(v) => setEditAlarm((prev) => ({ ...prev, ampm: v }))} style={styles.picker} itemStyle={styles.pickerItem}>
                  <Picker.Item label="오전" value="오전" color={colors.foreground} /><Picker.Item label="오후" value="오후" color={colors.foreground} />
                </Picker>
                <Picker selectedValue={editAlarm.hour} onValueChange={(v) => setEditAlarm((prev) => ({ ...prev, hour: v }))} style={styles.picker} itemStyle={styles.pickerItem}>
                  {HOURS.map((h) => <Picker.Item key={h} label={h} value={h} color={colors.foreground} />)}
                </Picker>
                <Picker selectedValue={editAlarm.minute} onValueChange={(v) => setEditAlarm((prev) => ({ ...prev, minute: v }))} style={styles.picker} itemStyle={styles.pickerItem}>
                  {MINUTES.map((m) => <Picker.Item key={m} label={m} value={m} color={colors.foreground} />)}
                </Picker>
              </View>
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

            <View style={styles.fieldGroup}>
              <Text style={styles.fieldGroupLabel}>이동 수단</Text>
              <SegmentedToggle
                value={editAlarm.transport}
                onChange={(v) => setEditAlarm((prev) => ({ ...prev, transport: v }))}
                options={[
                  { value: 'public', label: '대중교통', icon: (sel) => <MaterialCommunityIcons name="bus-side" size={16} color={sel ? colors.foreground : colors.mutedForeground} /> },
                  { value: 'car', label: '자가용', icon: (sel) => <FontAwesome5 name="car-side" size={14} color={sel ? colors.foreground : colors.mutedForeground} /> },
                ]}
              />
            </View>

            {isEditMode && (
              <View style={styles.deleteContainer}>
                <TouchableOpacity style={styles.deleteButton} onPress={handleDelete}><Text style={styles.deleteButtonText}>알람삭제</Text></TouchableOpacity>
              </View>
            )}
          </BottomSheetScrollView>
        </>
      )}

      {/* ── 날짜 선택 ── */}
      {view === 'date' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setView('edit')}><Feather name="chevron-left" size={22} color={colors.foreground} /></TouchableOpacity>
            <Text style={styles.title}>날짜 선택</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={() => setView('edit')}><Feather name="check" size={20} color={colors.inverseText} /></TouchableOpacity>
          </View>
          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <MiniCalendar
              selectedDate={editAlarm.date}
              onSelectDate={(date) => { setEditAlarm((prev) => ({ ...prev, date })); setView('edit'); }}
            />
          </BottomSheetScrollView>
        </>
      )}

      {/* ── 목적지 ── */}
      {view === 'place' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setView('edit')}><Feather name="chevron-left" size={22} color={colors.foreground} /></TouchableOpacity>
            <Text style={styles.title}>목적지</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handlePlaceConfirm}><Feather name="check" size={20} color={colors.inverseText} /></TouchableOpacity>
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

      {/* ── 경로 후보(2026-09-05, 이중 바텀시트 방지로 같은 시트 내부 view로 전환) ── */}
      {view === 'candidates' && candidatesSheet && (
        <RouteCandidatesView
          onBack={() => setView('list')}
          journeyId={candidatesSheet.journeyId}
          destination={candidatesSheet.destination}
          myStatus={candidatesSheet.myStatus}
          isDrivingJourney={candidatesSheet.isDrivingJourney}
          destLat={candidatesSheet.destLat}
          destLng={candidatesSheet.destLng}
        />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  indicator: { backgroundColor: colors.border, width: 40 },
  background: { backgroundColor: colors.card, borderRadius: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16 },
  headerBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  saveBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: ALARM_TYPE_META.personal.color, alignItems: 'center', justifyContent: 'center' },
  fab: {
    position: 'absolute', right: 20, bottom: 24, width: 56, height: 56, borderRadius: 20,
    backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4,
  },
  datePillContainer: { alignItems: 'center', marginBottom: 12 },
  datePill: { backgroundColor: colors.border, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 7 },
  datePillText: { fontSize: 13, fontWeight: '600', color: colors.destructive },
  content: { paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
  repeatLabel: { fontSize: 12, color: colors.mutedForeground },
  pickerContainer: { flexDirection: 'row', backgroundColor: colors.input, borderRadius: 14, overflow: 'hidden', height: Platform.OS === 'ios' ? 200 : 56, marginTop: 8 },
  picker: { flex: 1 },
  pickerItem: { fontSize: 20, color: colors.foreground, height: 200 },
  fieldGroup: { marginBottom: 16 },
  fieldGroupLabel: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground, marginBottom: 8 },
  fieldRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.input, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 14, marginBottom: 16,
  },
  fieldValue: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.foreground },
  timeCard: { backgroundColor: colors.input, borderRadius: 18, padding: 12, marginBottom: 16 },
  timeCardLabel: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground, textAlign: 'center' },
  dayPillRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dayPill: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.input, alignItems: 'center', justifyContent: 'center' },
  dayPillSelected: { backgroundColor: colors.primary },
  dayPillText: { fontSize: 13, fontWeight: '700', color: colors.mutedForeground },
  dayPillTextSelected: { color: colors.foreground },
  deleteContainer: { alignItems: 'center', marginTop: 8 },
  deleteButton: { backgroundColor: colors.destructive, borderRadius: 24, paddingVertical: 14, paddingHorizontal: 48 },
  deleteButtonText: { fontSize: 16, fontWeight: '600', color: colors.inverseText },
});
