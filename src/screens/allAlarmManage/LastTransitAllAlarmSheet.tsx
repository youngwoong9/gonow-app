import { colors } from '@/src/config/theme';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import MiniCalendar from '@/src/components/common/MiniCalendar';
import SwipeableAlarmCard from '@/src/components/common/SwipeableAlarmCard';
import AlarmListCard from '@/src/components/common/AlarmListCard';
import AlarmCardSkeleton from '@/src/components/common/AlarmCardSkeleton';
import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { createJourneysApi, ensureFutureDateTime, getRepeatLabel, LastTransitJourneyPayload, JourneyDetail, maskToRepeatDays, nextOccurrenceDate, repeatDaysToMask, targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { alarmService } from '@/src/services/alarmService';
import RouteCandidatesView from '@/src/screens/alarmManage/RouteCandidatesView';
import { extractApiErrorMessage } from '@/src/utils/notifications';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { toTransportMode, handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getAlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { usePlaces } from '@/src/hooks/usePlaces';
import { buildCurrentSelection, REGISTERED_HOME_ID, withRegisteredHome } from '@/src/utils/addressSearchHelpers';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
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

type ViewType = 'list' | 'edit' | 'homePlace' | 'date' | 'candidates';

interface LastTransitAlarm {
  id: string;
  journeyId?: number;
  home_name: string;
  home_address: string;
  home_lat?: number;
  home_lng?: number;
  repeat: string[];
  enabled: boolean;
  date: string;
  isActive?: boolean;
  myStatus?: string;
  departureAlarmTime: string | null;
  // 원본 target_time(ISO) — getAlarmTimeDisplay의 "다음날 새벽" 판정용
  targetTime: string | null;
  // 막차 target_time 확정 여부(getAlarmTimeDisplay의 hasTargetTime으로 전달)
  targetTimeKnown?: boolean;
}

interface Props { onClose: () => void; initialEditId?: number; }

function fromAlarmItem(item: AlarmItem): LastTransitAlarm {
  return {
    id: String(item.journey_id),
    journeyId: item.journey_id ?? undefined,
    home_name: item.dest_name,
    home_address: '',
    home_lat: item.dest_lat,
    home_lng: item.dest_lng,
    repeat: maskToRepeatDays(item.repeat_days ?? 0),
    enabled: item.is_active,
    // UI 표시 기준(calendar_date, 없으면 막차라 plan_date로 대체) — MainCalendarScreen과 동일 규칙
    date: item.calendar_date ?? item.plan_date,
    isActive: ['MOVING'].includes(item.my_status),
    myStatus: item.my_status,
    departureAlarmTime: item.departure_alarm_time,
    targetTime: item.target_time,
    targetTimeKnown: item.target_time != null,
  };
}

function fromJourneyDetail(d: JourneyDetail, planDate: string): LastTransitAlarm {
  return {
    id: String(d.journey_id),
    journeyId: d.journey_id,
    home_name: d.dest_name,
    home_address: d.dest_address,
    home_lat: d.dest_lat,
    home_lng: d.dest_lng,
    repeat: maskToRepeatDays(d.repeat_days),
    enabled: d.is_active,
    // target_time은 서버 재계산 결과일 뿐이라 plan_date(=어느 밤인지)를 그대로 쓴다.
    date: planDate,
    departureAlarmTime: null,
    targetTime: d.target_time,
    targetTimeKnown: d.target_time != null,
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
// 지나도 값이 안 바뀌는 버그가 생긴다(2026-08-25 발견 — 막차 "이미 지남" 판정에 이 값을
// 쓰는데, 날짜가 하루 밀려서 판정이 틀어질 수 있었음). 호출 시점마다 새로 계산한다.
function getTodayStr(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

function isRepeatingAlarm(repeat: string[]): boolean {
  return !repeat.includes('안함') && repeat.length > 0;
}

const DEFAULT_ALARM: LastTransitAlarm = {
  id: '', home_name: '', home_address: '', home_lat: undefined, home_lng: undefined,
  repeat: ['안함'], enabled: true, date: '',
  departureAlarmTime: null, targetTime: null,
};

export default function LastTransitAllAlarmSheet({ onClose, initialEditId }: Props) {
  const bottomSheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['88%'], []);
  const { bumpAlarmVersion, alarmVersion } = useCalendarStore();
  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('list');
  const [alarms, setAlarms] = useState<LastTransitAlarm[]>([]);
  // 시트는 터치 즉시 열고, 카드 목록 API 응답을 기다리는 동안엔 AlarmCardSkeleton으로
  // 대체한다(응답 도착 시 그 자리에 실제 카드로 교체) — loaded는 그 전환 시점만 표시.
  const [loaded, setLoaded] = useState(false);
  const [editAlarm, setEditAlarm] = useState<LastTransitAlarm>(DEFAULT_ALARM);
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 귀가지 검색 화면 진입 시점의 스냅샷 — tempPlace(탭할 때마다 바뀜)와 분리해서, 목록 순서/
  // "현재 설정된 주소" 배지가 탭 중에 흔들리지 않게 한다(addressSearchHelpers.ts 참고).
  const [initialSelection, setInitialSelection] = useState<SearchResult | null>(null);
  const [saving, setSaving] = useState(false);
  // 후보 알림 카드(2026-09-04) — DailyAlarmScreen과 동일한 패턴을 여기(타입별 전체 목록
  // 시트)에도 적용. 이 화면은 이번 세션 초반엔 빠져있었던 곳이라 뒤늦게 추가.
  const [candidatesSheet, setCandidatesSheet] = useState<{ journeyId: number; destination: string; myStatus?: string; destLat?: number; destLng?: number } | null>(null);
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
      const res = await alarmsApi.getAlarmsByType('LAST_TRANSIT');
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
    // 새 막차 알람은 목적지가 거의 항상 "집"이라 등록된 귀가지로 기본값을 채운다(수정 가능).
    const { homeName, homeAddress, homeLat, homeLng } = useMemberSettingStore.getState();
    setEditAlarm({
      ...DEFAULT_ALARM,
      date: getTodayStr(),
      ...(homeName ? { home_name: homeName, home_address: homeAddress ?? '', home_lat: homeLat ?? undefined, home_lng: homeLng ?? undefined } : {}),
    });
    setView('edit');
  };

  const openEdit = async (alarm: LastTransitAlarm) => {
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

  const openHomePlace = () => {
    const current = buildCurrentSelection('current_home', editAlarm.home_name, editAlarm.home_address, editAlarm.home_lat, editAlarm.home_lng);
    setTempPlace(current);
    setInitialSelection(current);
    setView('homePlace');
  };

  const handleHomePlaceConfirm = () => {
    if (tempPlace?.lat && tempPlace?.lng) {
      setEditAlarm((prev) => ({ ...prev, home_name: tempPlace.name, home_address: tempPlace.address, home_lat: tempPlace.lat, home_lng: tempPlace.lng }));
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
      const todayStr = getTodayStr();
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
      await loadAlarms();
      bumpAlarmVersion();
      setView('list');
    } catch (e: any) {
      Alert.alert('저장 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!editAlarm.home_name) { Alert.alert('귀가지를 선택해주세요.'); return; }
    if (!isEditMode && (!editAlarm.home_lat || !editAlarm.home_lng)) { Alert.alert('귀가지를 선택해주세요.'); return; }
    if (!editAlarm.date) { Alert.alert('날짜를 선택해주세요.'); return; }
    if (!(await checkCoreAlarmPermissions())) return;

    await saveWithBaseDate(editAlarm.date);
  };

  const handleDelete = async () => {
    if (editAlarm.journeyId) {
      try {
        await journeysApi.deleteJourney(editAlarm.journeyId);
        // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
        alarmService.stop(editAlarm.journeyId);
      } catch (e: any) { Alert.alert('삭제 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.')); return; }
    }
    setAlarms((prev) => prev.filter((a) => a.id !== editAlarm.id));
    bumpAlarmVersion();
    setView('list');
  };

  const toggleAlarm = (alarm: LastTransitAlarm) => {
    const newEnabled = !alarm.enabled;
    setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: newEnabled } : a));
    if (alarm.journeyId) {
      journeysApi.toggleActive(alarm.journeyId, newEnabled).catch(() => {
        setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: !newEnabled } : a));
      });
      if (!newEnabled) {
        alarmService.stop(alarm.journeyId);
      } else if (!!alarm.myStatus && ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'].includes(alarm.myStatus)) {
        alarmService.start({ alarmType: 'lastTransit', destination: alarm.home_name, journeyId: alarm.journeyId, destLat: alarm.home_lat, destLng: alarm.home_lng, transportMode: toTransportMode(false), isLastMode: true, repeatDays: repeatDaysToMask(alarm.repeat) });
      }
    }
  };

  // 막차는 항상 대중교통 — 단일 딥링크 설계 (docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고)

  // 매번 새로 GPS를 잡아 열기까지 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts 참고),
  // 버튼이 멈춘 건지 헷갈리지 않도록 눌린 카드의 id만 로딩 표시한다.
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const handleNavigate = async (alarm: LastTransitAlarm) => {
    setNavigatingId(alarm.id);
    try {
      await handleNavigateAlarm(alarm.home_lat, alarm.home_lng, false);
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
            <Text style={styles.title}>막차</Text>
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
              const { ampm, hour, minute } = targetTimeToAmpmHourMinute(alarm.targetTime);
              const display = getAlarmTimeDisplay({
                targetAmpm: ampm,
                targetHour: hour,
                targetMinute: minute,
                targetTime: alarm.targetTime,
                departureAlarmTime: alarm.departureAlarmTime,
                planDate: nextOccurrenceDate(alarm.date, repeatDaysToMask(alarm.repeat)),
                isLastMode: true,
                hasTargetTime: alarm.targetTimeKnown,
                isRepeating: isRepeatingAlarm(alarm.repeat),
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
                  } catch (e: any) { Alert.alert('삭제 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.')); return; }
                }
                setAlarms((prev) => prev.filter((a) => a.id !== alarm.id));
                bumpAlarmVersion();
              }}>
                <AlarmListCard
                  type="lastTransit"
                  place={alarm.home_name}
                  dateLabel={alarm.date ? formatCardDate(alarm.date) : undefined}
                  dimmed={dimmed}
                  display={display}
                  trailing={<>
                    <MaterialCommunityIcons name="bus-side" size={15} color={ALARM_TYPE_META.lastTransit.color} />
                    {getRepeatLabel(alarm.repeat) !== '안함' && (
                      <Text style={styles.repeatLabel}>· {getRepeatLabel(alarm.repeat)}</Text>
                    )}
                  </>}
                  onPress={() => {
                    // 후보 알림 카드(2026-09-04) — DailyAlarmScreen과 동일하게 메인 영역
                    // 탭은 수정 대신 경로 후보 확인. 수정은 우측 연필 아이콘으로 이동. 이중
                    // 바텀시트 방지(2026-09-05) — 별도 시트 대신 같은 시트 내부 view 전환.
                    if (!alarm.journeyId) return;
                    setCandidatesSheet({ journeyId: alarm.journeyId, destination: alarm.home_name, myStatus: alarm.myStatus, destLat: alarm.home_lat, destLng: alarm.home_lng });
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
            <Text style={styles.title}>{isEditMode ? '막차 알람 수정' : '막차 알람 추가'}</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
              {saving ? <ActivityIndicator size="small" color={colors.inverseText} /> : <Feather name="check" size={20} color={colors.inverseText} />}
            </TouchableOpacity>
          </View>

          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <TouchableOpacity style={styles.fieldRow} onPress={() => setView('date')} activeOpacity={0.7}>
              <Feather name="calendar" size={17} color={ALARM_TYPE_META.lastTransit.color} />
              <Text style={styles.fieldValue}>{editAlarm.date ? formatDateLabel(editAlarm.date) : '날짜 선택'}</Text>
              <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
            </TouchableOpacity>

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

      {/* ── 귀가지 ── */}
      {view === 'homePlace' && (
        <>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setView('edit')}><Feather name="chevron-left" size={22} color={colors.foreground} /></TouchableOpacity>
            <Text style={styles.title}>귀가지</Text>
            <TouchableOpacity style={styles.saveBtn} onPress={handleHomePlaceConfirm}><Feather name="check" size={20} color={colors.inverseText} /></TouchableOpacity>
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
  fab: {
    position: 'absolute', right: 20, bottom: 24, width: 56, height: 56, borderRadius: 20,
    backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4,
  },
  saveBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: ALARM_TYPE_META.lastTransit.color, alignItems: 'center', justifyContent: 'center' },
  datePillContainer: { alignItems: 'center', marginBottom: 12 },
  datePill: { backgroundColor: colors.border, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 7 },
  datePillText: { fontSize: 13, fontWeight: '600', color: colors.destructive },
  content: { paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
  repeatLabel: { fontSize: 12, color: colors.mutedForeground },
  lastTransitInfo: { alignItems: 'center', paddingVertical: 24, backgroundColor: colors.input, borderRadius: 16, marginBottom: 16 },
  lastTransitBig: { fontSize: 36, fontWeight: '700', color: colors.foreground, marginBottom: 10 },
  lastTransitDesc: { fontSize: 13, color: colors.mutedForeground, textAlign: 'center', lineHeight: 20, paddingHorizontal: 24 },
  fieldGroup: { marginBottom: 16 },
  fieldGroupLabel: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground, marginBottom: 8 },
  fieldRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.input, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 14, marginBottom: 16,
  },
  fieldValue: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.foreground },
  dayPillRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dayPill: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.input, alignItems: 'center', justifyContent: 'center' },
  dayPillSelected: { backgroundColor: colors.primary },
  dayPillText: { fontSize: 13, fontWeight: '700', color: colors.mutedForeground },
  dayPillTextSelected: { color: colors.foreground },
  deleteContainer: { alignItems: 'center', marginTop: 8 },
  deleteButton: { backgroundColor: colors.destructive, borderRadius: 24, paddingVertical: 14, paddingHorizontal: 48 },
  deleteButtonText: { fontSize: 16, fontWeight: '600', color: colors.inverseText },
});
