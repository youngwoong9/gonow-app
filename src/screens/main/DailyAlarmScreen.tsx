import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { getErrorMessage } from '@/src/api/client';
import { createAppointmentsApi } from '@/src/api/appointments';
import { createJourneysApi, getRepeatLabel, maskToRepeatDays, targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { createMembersApi } from '@/src/api/members';
import { alarmService } from '@/src/services/alarmService';
import { subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { toTransportMode, handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getAlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import SwipeableAlarmCard from '@/src/components/common/SwipeableAlarmCard';
import AlarmListCard from '@/src/components/common/AlarmListCard';
import AlarmCardSkeleton from '@/src/components/common/AlarmCardSkeleton';
import RouteCandidatesView from '@/src/screens/alarmManage/RouteCandidatesView';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  InteractionManager,
  Platform,
  StyleSheet,
  Text,
  ToastAndroid,
  TouchableOpacity,
  View,
} from 'react-native';

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const alarmsApi = createAlarmsApi();
const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();
const membersApi = createMembersApi();

type AlarmCard = {
  id: string;
  journeyId?: number;
  appointmentId?: number;
  ampm: string;
  time: string;
  place: string;
  destLat: number;
  destLng: number;
  enabled: boolean;
  transport: 'public' | 'car';
  departureAlarmTime: string | null;
  isLastMode?: boolean;
  // 원본 target_time(ISO) — getAlarmTimeDisplay의 "다음날 새벽" 판정용
  targetTime: string | null;
  // 막차 모드 target_time 확정 여부(getAlarmTimeDisplay의 hasTargetTime으로 전달) — 그 외
  // 알람 타입은 항상 undefined로 두고 기본값(true) 그대로 씀
  targetTimeKnown?: boolean;
  participantCount?: number;
  myStatus?: string;
  appointmentStatus?: string;
  // 개인/막차 전용 — 반복 요일 비트마스크(버그45, ARRIVED 파킹 판단용)
  repeatDays?: number;
};

function toAlarmCard(item: AlarmItem): AlarmCard {
  const { ampm, hour, minute } = targetTimeToAmpmHourMinute(item.target_time);
  return {
    id: String(item.journey_id ?? item.appointment_id),
    journeyId: item.journey_id ?? undefined,
    appointmentId: item.appointment_id ?? undefined,
    ampm,
    time: `${hour}:${minute}`,
    place: item.dest_name,
    destLat: item.dest_lat,
    destLng: item.dest_lng,
    enabled: item.is_active,
    transport: item.transport_type === 'TRANSIT' ? 'public' : 'car',
    departureAlarmTime: item.departure_alarm_time,
    isLastMode: item.alarm_type === 'LAST_TRANSIT',
    targetTime: item.target_time,
    targetTimeKnown: item.target_time != null,
    participantCount: item.participant_count ?? undefined,
    myStatus: item.my_status,
    appointmentStatus: item.appointment_status ?? undefined,
    repeatDays: item.repeat_days ?? undefined,
  };
}

interface Props {
  onClose: () => void;
  // 이 시트가 보여줄 날짜. MainCalendarScreen이 탭 시점에 동기적으로 아는 값을 그대로 넘긴다 —
  // useCalendarStore().selectedDate는 Fabric 크래시 회피를 위해 InteractionManager로 갱신이
  // 지연되어 있어서(2026-08-24), 그 값을 그대로 쓰면 시트가 뜨는 첫 프레임에 직전에 보고 있던
  // 날짜의 카드가 잠깐 보였다가 방금 탭한 날짜로 바뀌는 깜빡임이 있었다(2026-09-05 발견).
  initialDate: string;
  onPersonalAdd: () => void;
  onPersonalEdit: (journeyId: number, alarm: AlarmCard) => void;
  onGroupAdd: () => void;
  onGroupEdit: (appointmentId: number, alarm: AlarmCard) => void;
  onLastTransitAdd: () => void;
  onLastTransitEdit: (journeyId: number, alarm: AlarmCard) => void;
  onArrivalPress: (appointmentId: number) => void;
  // "다가오는 일정" 카드 탭 등 외부에서 특정 알람의 수정 화면으로 바로 이어서 열고 싶을 때
  // 사용 — 이 날짜의 알람 목록이 로드되면 해당 id를 찾아 카드 탭과 동일한 경로로 수정 시트를 연다.
  autoEditKind?: 'personal' | 'group' | 'lastTransit';
  autoEditId?: number;
}

export default function DailyAlarmScreen({ onClose, initialDate, onPersonalAdd, onPersonalEdit, onGroupAdd, onGroupEdit, onLastTransitAdd, onLastTransitEdit, onArrivalPress, autoEditKind, autoEditId }: Props) {
  const { selectedMonth, setSelectedDate, alarmVersion, bumpAlarmVersion } = useCalendarStore();
  // 최초 마운트 시점 값으로만 고정 — 이후 store의 selectedDate가 바뀌어도(InteractionManager로
  // 지연 갱신) 이 시트가 보여주는 날짜는 안 바뀐다(위 Props의 initialDate 주석 참고).
  const [viewDate] = useState(initialDate);
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  // DEPARTING 카드 문구 분기용 — 렌더 루프에서 키별 조회만 하도록 한 번만 구독
  const routeCandidatesByKey = useRouteCandidatesStore((s) => s.byKey);

  // 분류별 시트(PersonalAllAlarmSheet 등)와 동일한 바텀시트 셸 — 88% 스냅포인트 하나로 시작하고
  // 스와이프로 내리면 onChange(index -1)에서 onClose()를 불러 오버레이 자체를 닫는다. 터치
  // 즉시 시트부터 올리고, 카드 목록 로딩 중엔 AlarmCardSkeleton으로 대체한다(아래 loaded 참고).
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);
  const handleSheetChange = useCallback((index: number) => { if (index === -1) onClose(); }, [onClose]);

  // 후보 알림 카드(2026-09-02 착수) — 개인/막차/그룹 카드 메인 영역을 탭하면 수정화면 대신 이걸
  // 연다(수정은 카드 우측의 별도 연필 아이콘으로 이동). 이중 바텀시트 방지(2026-09-05) —
  // 별도 시트를 새로 띄우는 대신 이 시트 안에서 view만 'list'↔'candidates'로 전환한다.
  type ViewType = 'list' | 'candidates';
  const [view, setView] = useState<ViewType>('list');
  const [candidatesSheet, setCandidatesSheet] = useState<{ journeyId?: number; appointmentId?: number; destination: string; myStatus?: string; isDrivingJourney?: boolean; destLat?: number | null; destLng?: number | null } | null>(null);
  const openCandidates = (target: { journeyId?: number; appointmentId?: number; destination: string; myStatus?: string; isDrivingJourney?: boolean; destLat?: number | null; destLng?: number | null }) => {
    setCandidatesSheet(target);
    setView('candidates');
  };

  // list에서 곧장 진입하는 뷰라 뒤로가기(스와이프 포함)는 항상 list로 한 단계만 되돌린다 —
  // AllAlarmSheet류의 view 스택 되돌리기 패턴과 동일(2026-08-26).
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (view === 'list') return false;
      setView('list');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  const [personal, setPersonal] = useState<AlarmCard[]>([]);
  const [group, setGroup] = useState<AlarmCard[]>([]);
  const [lastTransit, setLastTransit] = useState<AlarmCard[]>([]);
  // 시트는 터치 즉시 열고, 카드 목록 API 응답을 기다리는 동안엔 AlarmCardSkeleton으로
  // 대체한다(응답 도착 시 그 자리에 실제 카드로 교체) — loaded는 그 전환 시점만 표시.
  const [loaded, setLoaded] = useState(false);

  const dateObj = new Date(viewDate);
  const month = dateObj.getMonth() + 1;
  const date = dateObj.getDate();
  const dayName = DAY_NAMES[dateObj.getDay()];

  // 재조회(loadAlarms)와 실시간 패치(subscribeAlarmLocationUpdate)가 거의 동시에 발생할 때,
  // 먼저 나간 재조회가 네트워크 지연으로 나중에 도착하면 이미 반영된 최신 패치를 덮어써버리는
  // 경쟁 조건이 있었다(2026-08-26 발견 — "가끔은 바로 반영, 가끔은 뒤로 갔다 와야 반영"되는
  // 비결정적 증상으로 나타남). 매 loadAlarms 호출과 패치마다 세대를 올려서, 응답이 도착했을
  // 때 그 사이 더 최신 정보가 이미 반영됐다면(세대가 바뀌었다면) 낡은 응답은 버린다.
  const loadGenRef = useRef(0);

  const loadAlarms = useCallback(async () => {
    const gen = ++loadGenRef.current;
    try {
      const res = await alarmsApi.getAlarms(viewDate);
      if (loadGenRef.current !== gen) return;
      // 서버 조회 쿼리(findAllByDisplayDate)가 반복 요일만 보고 매칭해서, 그 여정이 생성되기
      // 전(=앵커 plan_date보다 이른) 날짜를 조회해도 유령처럼 매칭되는 버그가 있다(2026-08-24
      // 발견). 조회한 날짜가 여정 앵커보다 이르면 클라이언트에서 걸러낸다.
      const data = (res.data ?? []).filter((a) => viewDate >= a.plan_date.split('T')[0]);
      setPersonal(data.filter((a) => a.alarm_type === 'PERSONAL').map(toAlarmCard));
      setGroup(data.filter((a) => a.alarm_type === 'GROUP').map(toAlarmCard));
      setLastTransit(data.filter((a) => a.alarm_type === 'LAST_TRANSIT').map(toAlarmCard));
    } catch {
    } finally {
      setLoaded(true);
    }
  }, [viewDate, alarmVersion]);

  useEffect(() => {
    loadAlarms();
  }, [loadAlarms]);

  // 생성/수정 직후엔 서버가 아직 GPS 응답을 못 받아서 departureAlarmTime이 비어있는 채로
  // 화면이 렌더된다 — 이후 alarmService가 실제 GPS 응답을 받는 시점(수 초~수십 초 뒤)에
  // 재조회 없이 그 값을 바로 반영한다(이전엔 화면을 나갔다 다시 들어와야만 갱신됐음).
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      // 진행 중인 낡은 재조회가 있다면 이 패치보다 늦게 도착해도 무시되게 세대를 올린다.
      loadGenRef.current++;
      const patch = (arr: AlarmCard[]) => arr.map((a) =>
        (update.journeyId != null && a.journeyId === update.journeyId) ||
        (update.appointmentId != null && a.appointmentId === update.appointmentId)
          ? { ...a, departureAlarmTime: update.departureAlarmTime, myStatus: update.status }
          : a
      );
      if (update.journeyId != null) {
        setPersonal(patch);
        setLastTransit(patch);
      } else if (update.appointmentId != null) {
        setGroup(patch);
      }
    });
  }, []);

  // "다가오는 일정" 카드 탭으로 진입한 경우, 이 날짜의 목록이 로드되면 해당 알람을 찾아 카드
  // 탭과 동일한 경로(후보 알림 카드)로 시트를 자동으로 연다. viewDate가 initialDate로 첫
  // 렌더부터 정확한 값이라 보통 첫 로드에서 바로 찾지만, API 응답이 늦을 수 있으니 못 찾으면
  // 다음 로드를 기다리는 방어 로직은 유지한다. 개인/막차/그룹 전부 카드 메인 탭과 동일하게
  // openCandidates로 연결한다(수정 화면 진입은 카드 우측 연필 아이콘 전용) — 그룹도
  // 2026-09-05부터 개인/막차와 동일하게 통일(이전엔 WAITING일 때만 수정 화면으로 갔었음).
  const consumedAutoEditRef = useRef(false);
  useEffect(() => {
    if (!autoEditKind || autoEditId == null || consumedAutoEditRef.current) return;
    if (autoEditKind === 'personal') {
      const alarm = personal.find((a) => a.journeyId === autoEditId);
      if (!alarm) return;
      consumedAutoEditRef.current = true;
      openCandidates({ journeyId: autoEditId, destination: alarm.place, myStatus: alarm.myStatus, isDrivingJourney: alarm.transport === 'car', destLat: alarm.destLat, destLng: alarm.destLng });
    } else if (autoEditKind === 'lastTransit') {
      const alarm = lastTransit.find((a) => a.journeyId === autoEditId);
      if (!alarm) return;
      consumedAutoEditRef.current = true;
      openCandidates({ journeyId: autoEditId, destination: alarm.place, myStatus: alarm.myStatus, destLat: alarm.destLat, destLng: alarm.destLng });
    } else if (autoEditKind === 'group') {
      const alarm = group.find((a) => a.appointmentId === autoEditId);
      if (!alarm) return;
      consumedAutoEditRef.current = true;
      openCandidates({ appointmentId: autoEditId, destination: alarm.place, myStatus: alarm.myStatus, isDrivingJourney: alarm.transport === 'car', destLat: alarm.destLat, destLng: alarm.destLng });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEditKind, autoEditId, personal, lastTransit, group]);

  const toggleAlarm = (setter: React.Dispatch<React.SetStateAction<AlarmCard[]>>, alarm: AlarmCard, alarmType: 'personal' | 'lastTransit' = 'personal') => {
    const newEnabled = !alarm.enabled;
    setter((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: newEnabled } : a));
    if (alarm.journeyId) {
      journeysApi.toggleActive(alarm.journeyId, newEnabled).catch(() => {
        setter((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: !newEnabled } : a));
      });
      if (!newEnabled) {
        alarmService.stop(alarm.journeyId);
      } else if (!!alarm.myStatus && ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'].includes(alarm.myStatus)) {
        alarmService.start({ alarmType, destination: alarm.place, journeyId: alarm.journeyId, destLat: alarm.destLat, destLng: alarm.destLng, transportMode: toTransportMode(alarm.transport === 'car'), isLastMode: alarm.isLastMode, repeatDays: alarm.repeatDays });
      }
    } else if (alarm.appointmentId) {
      appointmentsApi.toggleParticipantAlarm(alarm.appointmentId, newEnabled).catch(() => {
        setter((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: !newEnabled } : a));
      });
      alarmService.setActive(newEnabled, undefined, alarm.appointmentId);
    }
  };

  // DRIVING/TRANSIT 공통 카카오맵 딥링크 — 단일 딥링크 설계
  // (docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고). 길찾기 미리보기는 상태와
  // 무관하게 항상 가능하게 둔다(출발 전에도 경로를 미리 보고 싶을 수 있으므로).
  // 매번 새로 GPS를 잡아 열기까지 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts 참고),
  // 버튼이 멈춘 건지 헷갈리지 않도록 눌린 카드의 id만 로딩 표시한다.
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const handleNavigate = async (alarm: AlarmCard) => {
    setNavigatingId(alarm.id);
    try {
      await handleNavigateAlarm(alarm.destLat, alarm.destLng, alarm.transport === 'car');
    } finally {
      setNavigatingId(null);
    }
  };

  return (
    <BottomSheet ref={bottomSheetRef} index={0} snapPoints={snapPoints} onChange={handleSheetChange}
      onClose={onClose} enablePanDownToClose enableDynamicSizing={false}
      handleIndicatorStyle={styles.indicator} backgroundStyle={styles.background}>
      {view === 'list' && (
      <>
      {/* 헤더 */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => {
          // 오버레이를 먼저 닫고, 캘린더 쪽 selectedDate 갱신은 전환(오버레이 unmount)이 끝난
          // 뒤로 미룬다 — 라우트였던 시절 같은 틱에 실행하면 Fabric 크래시가 있었던 지점이라
          // (2026-08-24, "View already has a parent") 오버레이 전환으로 바뀐 뒤에도 보수적으로 유지.
          onClose();
          InteractionManager.runAfterInteractions(() => setSelectedDate(todayStr));
        }}>
          <Feather name="chevron-left" size={20} color="#1A1A1A" />
          <Text style={styles.backMonth}>{selectedMonth}월</Text>
        </TouchableOpacity>
      </View>

      {/* 날짜 */}
      <Text style={styles.dateTitle}>{month}월 {date}일 {dayName}요일</Text>

      <BottomSheetScrollView style={styles.scrollView} showsVerticalScrollIndicator={false}>
        {/* 개인 섹션 */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>개인</Text>
            <TouchableOpacity style={[styles.sectionAddBtn, { backgroundColor: ALARM_TYPE_META.personal.bg }]} onPress={onPersonalAdd}>
              <Feather name="plus" size={18} color={ALARM_TYPE_META.personal.color} />
            </TouchableOpacity>
          </View>
          {!loaded ? <AlarmCardSkeleton /> : personal.map((alarm) => (
            <SwipeableAlarmCard key={alarm.id} onDelete={async () => {
              if (!alarm.journeyId) return;
              try {
                await journeysApi.deleteJourney(alarm.journeyId); // 후보 카드 캐시 정리는 deleteJourney가 처리
                // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                alarmService.stop(alarm.journeyId);
              } catch (e) { Alert.alert('삭제 실패', getErrorMessage(e, '다시 시도해주세요.')); return; }
              setPersonal(prev => prev.filter(a => a.id !== alarm.id));
              bumpAlarmVersion();
            }}>
              <AlarmListCard
                type="personal"
                place={alarm.place}
                dimmed={viewDate < todayStr || (alarm.myStatus === 'ARRIVED' && viewDate === todayStr)}
                display={getAlarmTimeDisplay({
                  targetAmpm: alarm.ampm,
                  targetHour: alarm.time.split(':')[0],
                  targetMinute: alarm.time.split(':')[1],
                  targetTime: alarm.targetTime,
                  departureAlarmTime: alarm.departureAlarmTime,
                  planDate: viewDate,
                  myStatus: alarm.myStatus,
                  noCandidatesReason: alarm.journeyId != null ? routeCandidatesByKey[`j_${alarm.journeyId}`]?.noCandidatesReason : null,
                })}
                trailing={<>
                  {alarm.transport === 'public'
                    ? <MaterialCommunityIcons name="bus-side" size={15} color={ALARM_TYPE_META.personal.color} />
                    : <FontAwesome5 name="car-side" size={13} color={ALARM_TYPE_META.personal.color} />}
                  {getRepeatLabel(maskToRepeatDays(alarm.repeatDays ?? 0)) !== '안함' && (
                    <Text style={styles.repeatLabel}>· {getRepeatLabel(maskToRepeatDays(alarm.repeatDays ?? 0))}</Text>
                  )}
                </>}
                onPress={() => {
                  // 후보 알림 카드(2026-09-02 착수) — 메인 영역 탭은 이제 수정이 아니라 경로
                  // 후보 확인. 수정은 우측 연필 아이콘으로 이동(아래 onEditPress).
                  if (!alarm.journeyId) return;
                  openCandidates({ journeyId: alarm.journeyId, destination: alarm.place, myStatus: alarm.myStatus, isDrivingJourney: alarm.transport === 'car', destLat: alarm.destLat, destLng: alarm.destLng });
                }}
                onEditPress={() => {
                  if (alarm.myStatus === 'MOVING') {
                    Platform.OS === 'android'
                      ? ToastAndroid.show('이동 중에는 수정할 수 없어요.', ToastAndroid.SHORT)
                      : Alert.alert('', '이동 중에는 수정할 수 없어요.');
                    return;
                  }
                  alarm.journeyId && onPersonalEdit(alarm.journeyId, alarm);
                }}
                navigating={navigatingId === alarm.id}
                onNavigatePress={() => handleNavigate(alarm)}
                enabled={alarm.enabled}
                onToggle={() => toggleAlarm(setPersonal, alarm, 'personal')}
              />
            </SwipeableAlarmCard>
          ))}
        </View>

        {/* 그룹 섹션 */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>그룹</Text>
            <TouchableOpacity style={[styles.sectionAddBtn, { backgroundColor: ALARM_TYPE_META.group.bg }]} onPress={onGroupAdd}>
              <Feather name="plus" size={18} color={ALARM_TYPE_META.group.color} />
            </TouchableOpacity>
          </View>
          {!loaded ? <AlarmCardSkeleton /> : group.map((alarm) => {
            const isGroupActive = alarm.appointmentStatus !== 'WAITING';
            return (
            <SwipeableAlarmCard key={alarm.id} onDelete={async () => {
              if (!alarm.appointmentId) return;
              try {
                const [detailRes, profileRes] = await Promise.all([
                  appointmentsApi.getAppointment(alarm.appointmentId),
                  membersApi.getMyProfile(),
                ]);
                if (!detailRes.data || !profileRes.data) return;
                const myMemberId = profileRes.data.member_id;
                const isHost = detailRes.data.participants.some(p => p.member_id === myMemberId && p.is_host);
                // 실패하면 request()가 throw해서 아래 catch가 "삭제 실패" 알림을 띄운다 — 성공
                // 플래그는 2xx 응답에선 항상 true라(GlobalExceptionHandler가 실패를 전부 비2xx로
                // 응답하므로) 여기서 다시 확인할 필요가 없다.
                if (isHost) {
                  await appointmentsApi.deleteAppointment(alarm.appointmentId);
                } else {
                  await appointmentsApi.removeParticipant(alarm.appointmentId, myMemberId);
                }
                // alarmService.stop()이 내부적으로 ACTIVE_APPOINTMENTS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                alarmService.stop(undefined, alarm.appointmentId);
                // deleteAppointment(방장 분기)는 자체적으로 캐시를 비우지만, removeParticipant(탈퇴
                // 분기)는 "추방"과 함수가 같아서 API 계층에서 자동으로 못 비운다 — 이 분기(자진 탈퇴)
                // 한정으로 여기서 직접 비운다.
                useRouteCandidatesStore.getState().clear(`a_${alarm.appointmentId}`).catch(() => {});
              } catch (e) { Alert.alert('삭제 실패', getErrorMessage(e, '다시 시도해주세요.')); return; }
              setGroup(prev => prev.filter(a => a.id !== alarm.id));
              bumpAlarmVersion();
            }} icon="trash">
              <AlarmListCard
                type="group"
                place={alarm.place}
                dimmed={isGroupActive}
                display={getAlarmTimeDisplay({
                  targetAmpm: alarm.ampm,
                  targetHour: alarm.time.split(':')[0],
                  targetMinute: alarm.time.split(':')[1],
                  targetTime: alarm.targetTime,
                  departureAlarmTime: alarm.departureAlarmTime,
                  planDate: viewDate,
                  myStatus: alarm.myStatus,
                  noCandidatesReason: alarm.appointmentId != null ? routeCandidatesByKey[`a_${alarm.appointmentId}`]?.noCandidatesReason : null,
                })}
                trailing={alarm.transport === 'public'
                  ? <MaterialCommunityIcons name="bus-side" size={15} color={ALARM_TYPE_META.group.color} />
                  : <FontAwesome5 name="car-side" size={13} color={ALARM_TYPE_META.group.color} />}
                onPress={() => {
                  // 후보 알림 카드(2026-09-04) — 개인/막차와 동일하게 메인 영역 탭은 경로 후보
                  // 확인으로 바뀐다(수정은 우측 연필 아이콘으로 이동). 진행 중이어도 조회 자체는
                  // 막을 이유가 없으므로(RouteCandidatesView가 상태 기반으로 자체 read-only
                  // 처리함) isGroupActive 가드는 onEditPress 쪽으로만 둔다.
                  if (!alarm.appointmentId) return;
                  openCandidates({ appointmentId: alarm.appointmentId, destination: alarm.place, myStatus: alarm.myStatus, isDrivingJourney: alarm.transport === 'car', destLat: alarm.destLat, destLng: alarm.destLng });
                }}
                onEditPress={() => {
                  if (isGroupActive) {
                    Platform.OS === 'android'
                      ? ToastAndroid.show('약속이 진행 중에는 수정할 수 없어요.', ToastAndroid.SHORT)
                      : Alert.alert('', '약속이 진행 중에는 수정할 수 없어요.');
                    return;
                  }
                  alarm.appointmentId && onGroupEdit(alarm.appointmentId, alarm);
                }}
                onArrivalPress={() => { if (alarm.appointmentId) { onArrivalPress(alarm.appointmentId); } }}
                arrivalActive // 약속 진행 여부와 무관하게 언제든 도착 현황을 볼 수 있어야 함
                navigating={navigatingId === alarm.id}
                onNavigatePress={() => handleNavigate(alarm)}
                enabled={alarm.enabled}
                onToggle={() => toggleAlarm(setGroup, alarm)}
              />
            </SwipeableAlarmCard>
            );
          })}
        </View>

        {/* 막차 섹션 */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>막차</Text>
            <TouchableOpacity style={[styles.sectionAddBtn, { backgroundColor: ALARM_TYPE_META.lastTransit.bg }]} onPress={onLastTransitAdd}>
              <Feather name="plus" size={18} color={ALARM_TYPE_META.lastTransit.color} />
            </TouchableOpacity>
          </View>
          {!loaded ? <AlarmCardSkeleton /> : lastTransit.map((alarm) => (
            <SwipeableAlarmCard key={alarm.id} onDelete={async () => {
              if (!alarm.journeyId) return;
              try {
                await journeysApi.deleteJourney(alarm.journeyId); // 후보 카드 캐시 정리는 deleteJourney가 처리
                // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                alarmService.stop(alarm.journeyId);
              } catch (e) { Alert.alert('삭제 실패', getErrorMessage(e, '다시 시도해주세요.')); return; }
              setLastTransit(prev => prev.filter(a => a.id !== alarm.id));
              bumpAlarmVersion();
            }}>
              <AlarmListCard
                type="lastTransit"
                place={alarm.place}
                dimmed={viewDate < todayStr || (alarm.myStatus === 'ARRIVED' && viewDate === todayStr)}
                display={getAlarmTimeDisplay({
                  targetAmpm: alarm.ampm,
                  targetHour: alarm.time.split(':')[0],
                  targetMinute: alarm.time.split(':')[1],
                  targetTime: alarm.targetTime,
                  departureAlarmTime: alarm.departureAlarmTime,
                  planDate: viewDate,
                  isLastMode: alarm.isLastMode,
                  hasTargetTime: alarm.targetTimeKnown,
                  isRepeating: !!alarm.repeatDays,
                  myStatus: alarm.myStatus,
                  noCandidatesReason: alarm.journeyId != null ? routeCandidatesByKey[`j_${alarm.journeyId}`]?.noCandidatesReason : null,
                })}
                trailing={<>
                  <MaterialCommunityIcons name="bus-side" size={15} color={ALARM_TYPE_META.lastTransit.color} />
                  {getRepeatLabel(maskToRepeatDays(alarm.repeatDays ?? 0)) !== '안함' && (
                    <Text style={styles.repeatLabel}>· {getRepeatLabel(maskToRepeatDays(alarm.repeatDays ?? 0))}</Text>
                  )}
                </>}
                onPress={() => {
                  // 후보 알림 카드(2026-09-02 착수) — 개인 섹션과 동일하게 메인 탭은 경로
                  // 후보 확인, 수정은 우측 연필 아이콘으로 이동.
                  if (!alarm.journeyId) return;
                  openCandidates({ journeyId: alarm.journeyId, destination: alarm.place, myStatus: alarm.myStatus, destLat: alarm.destLat, destLng: alarm.destLng });
                }}
                onEditPress={() => {
                  if (alarm.myStatus === 'MOVING') {
                    Platform.OS === 'android'
                      ? ToastAndroid.show('이동 중에는 수정할 수 없어요.', ToastAndroid.SHORT)
                      : Alert.alert('', '이동 중에는 수정할 수 없어요.');
                    return;
                  }
                  alarm.journeyId && onLastTransitEdit(alarm.journeyId, alarm);
                }}
                navigating={navigatingId === alarm.id}
                onNavigatePress={() => handleNavigate(alarm)}
                enabled={alarm.enabled}
                onToggle={() => toggleAlarm(setLastTransit, alarm, 'lastTransit')}
              />
            </SwipeableAlarmCard>
          ))}
        </View>
      </BottomSheetScrollView>
      </>
      )}

      {/* ── 경로 후보(2026-09-05, 이중 바텀시트 방지로 같은 시트 내부 view로 전환) ── */}
      {view === 'candidates' && candidatesSheet && (
        <RouteCandidatesView
          onBack={() => setView('list')}
          journeyId={candidatesSheet.journeyId}
          appointmentId={candidatesSheet.appointmentId}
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
  indicator: { backgroundColor: '#DDDDDD', width: 40 },
  background: { backgroundColor: '#FFFFFF', borderRadius: 20 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F0F0',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    gap: 2,
  },
  backMonth: {
    fontSize: 15,
    fontWeight: '500',
    color: '#1A1A1A',
  },
  dateTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: '#FF453A',
    paddingHorizontal: 20,
    marginBottom: 20,
  },
  scrollView: { flex: 1 },
  section: {
    paddingHorizontal: 20,
    marginBottom: 28,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1A1A1A',
  },
  sectionAddBtn: {
    width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center',
  },

  repeatLabel: { fontSize: 12, color: '#888888' },
});