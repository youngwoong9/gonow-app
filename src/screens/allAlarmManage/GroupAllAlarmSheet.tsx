import { useThemeColors } from '@/src/hooks/useThemeColors';
import SwipeableAlarmCard from '@/src/components/common/SwipeableAlarmCard';
import AlarmListCard from '@/src/components/common/AlarmListCard';
import AlarmCardSkeleton from '@/src/components/common/AlarmCardSkeleton';
import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { createAppointmentsApi } from '@/src/api/appointments';
import { getErrorMessage } from '@/src/api/client';
import { alarmService } from '@/src/services/alarmService';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { toTransportMode, handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getAlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { createMembersApi } from '@/src/api/members';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useAppointmentDeletionGuard } from '@/src/hooks/useAppointmentDeletionGuard';
import { Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BackHandler,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

const alarmsApi = createAlarmsApi();
const appointmentsApi = createAppointmentsApi();
const membersApi = createMembersApi();

const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
function formatCardDate(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${DAY_LABEL[d.getDay()]}요일`;
}

type MemberTransport = 'public' | 'car';
interface Member {
  id: string;
  name: string;
  isMe: boolean;
  isHost?: boolean;
  transport?: MemberTransport;
}

type Transport = 'public' | 'car';

interface GroupAlarm {
  id: string;
  appointmentId?: number;
  ampm: string;
  hour: string;
  minute: string;
  place: string;
  place_address?: string;
  place_lat?: number;
  place_lng?: number;
  enabled: boolean;
  members: Member[];
  inviteCode: string;
  transport: Transport;
  date: string;
  isCurrentUserHost?: boolean;
  myStatus?: string;
  departureAlarmTime: string | null;
  targetTime: string | null;
}

function fromAlarmItem(item: AlarmItem): GroupAlarm {
  const { ampm, hour, minute } = targetTimeToAmpmHourMinute(item.target_time);
  return {
    id: String(item.appointment_id),
    appointmentId: item.appointment_id ?? undefined,
    ampm, hour, minute,
    place: item.dest_name,
    place_lat: item.dest_lat,
    place_lng: item.dest_lng,
    enabled: item.is_active,
    members: Array.from({ length: item.participant_count ?? 1 }, (_, i) => ({
      id: String(i),
      name: i === 0 ? '나' : `멤버${i}`,
      isMe: i === 0,
    })),
    inviteCode: '',
    transport: item.transport_type === 'TRANSIT' ? 'public' : 'car',
    // UI 표시 기준(calendar_date) — 그룹은 항상 non-null이지만 방어적으로 plan_date 대체 유지
    date: item.calendar_date ?? item.plan_date,
    myStatus: item.my_status,
    departureAlarmTime: item.departure_alarm_time,
    targetTime: item.target_time,
  };
}

interface Props {
  onClose: () => void;
  onArrivalPress?: (alarm: GroupAlarm) => void;
  initialEditId?: number;
  // 그룹 초대 유니버설 링크로 들어온 경우(MainCalendarScreen이 소비해서 넘겨줌) — 참여 화면을
  // 초대코드가 이미 채워진 채로 바로 연다(2026-09-05, 이전엔 날짜별 오버레이를 거쳐서 취소 시
  // 그날 날짜별 목록이라는 엉뚱한 화면에 남는 문제가 있었음 — 그룹 탭이 훨씬 자연스럽다).
  initialInviteCode?: string;
  // initialInviteCode를 소비했음을 부모에게 알린다 — 부모가 즉시 지워야, 이 시트를 나중에
  // (초대와 무관하게) 다시 열었을 때 같은 코드로 join 뷰가 또 자동으로 뜨지 않는다.
  onInviteCodeConsumed?: () => void;
}

type ViewType = 'list' | 'join';

// className으로 못 옮기는 곳(서드파티 컴포넌트 전용 prop·Platform.OS 분기)에만 쓰는 정적 스타일.
const contentStyle = { paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 };

export default function GroupAllAlarmSheet({ onClose, onArrivalPress, initialEditId, initialInviteCode, onInviteCodeConsumed }: Props) {
  const router = useRouter();
  const colors = useThemeColors();
  const alarmTypeMeta = useMemo(() => getAlarmTypeMeta(colors), [colors]);
  // 라이트/다크에 따라 값이 바뀌어야 해서 모듈 상수가 아니라 렌더마다 계산한다.
  const indicatorStyle = { backgroundColor: colors.border, width: 40 };
  const backgroundStyle = { backgroundColor: colors.card, borderRadius: 20 };
  const bottomSheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['88%'], []);

  const { alarmVersion, bumpAlarmVersion } = useCalendarStore();
  // 약속 삭제/추방 FCM 안내는 useAppointmentDeletionGuard()로 공용화됨(목록 화면은
  // appointmentId 없이 호출 — 포커스 중일 때만 안내).
  useAppointmentDeletionGuard();

  const [view, setView] = useState<ViewType>('list');
  const [alarms, setAlarms] = useState<GroupAlarm[]>([]);
  // 시트는 터치 즉시 열고, 카드 목록 API 응답을 기다리는 동안엔 AlarmCardSkeleton으로
  // 대체한다(응답 도착 시 그 자리에 실제 카드로 교체) — loaded는 그 전환 시점만 표시.
  const [loaded, setLoaded] = useState(false);
  // DEPARTING 카드 문구 분기용
  const routeCandidatesByKey = useRouteCandidatesStore((s) => s.byKey);

  // 참가자별 호스트 여부까지 N+1 조회하는 무거운 재조회라, alarmVersion이 짧은 간격으로 여러 번
  // 올라가면(GPS 응답 연속 수신 등) 먼저 나간 재조회가 나중 것보다 늦게 도착해 최신 상태를
  // 덮어쓸 수 있다(2026-08-26 — 개인/막차와 동일 계열 경쟁 조건). 세대가 바뀐 뒤 도착한 낡은
  // 응답은 버린다.
  const loadGenRef = useRef(0);

  const loadAlarms = useCallback(async () => {
    const gen = ++loadGenRef.current;
    try {
      const [alarmsRes, profileRes] = await Promise.all([
        alarmsApi.getAlarmsByType('GROUP'),
        membersApi.getMyProfile(),
      ]);
      const items = alarmsRes.data ?? [];
      const myMemberId = profileRes.data?.member_id;
      const resolved = await Promise.all(
        items.map(async (item) => {
          const base = fromAlarmItem(item);
          if (!item.appointment_id || myMemberId == null) return { ...base, isCurrentUserHost: true };
          try {
            const detail = await appointmentsApi.getAppointment(item.appointment_id);
            const isHost = detail.data
              ? detail.data.participants.some((p) => p.member_id === myMemberId && p.is_host)
              : true;
            return { ...base, isCurrentUserHost: isHost };
          } catch {
            return { ...base, isCurrentUserHost: true };
          }
        }),
      );
      if (loadGenRef.current !== gen) return;
      setAlarms(resolved);
    } catch {
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => { loadAlarms(); }, [loadAlarms, alarmVersion]);

  // 생성/수정 직후·후보 알림 카드 탭 직후엔 서버가 아직 반영 안 됐거나 alarmVersion이 안
  // 오를 수 있어 목록의 "준비 시작 HH:MM"이 낡은 채로 남는다 — Personal/LastTransitAllAlarmSheet와
  // 동일하게 실제 GPS 응답/대표 경로 교체 시점에 재조회 없이 바로 반영한다(2026-09-04 —
  // 그룹 후보 알림 카드 확장 때 이 구독이 빠져있었던 걸 재검토 중 발견).
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      if (update.appointmentId == null) return;
      loadGenRef.current++;
      setAlarms((prev) => prev.map((a) =>
        a.appointmentId === update.appointmentId
          ? { ...a, departureAlarmTime: update.departureAlarmTime, myStatus: update.status }
          : a
      ));
    });
  }, []);

  // 이 시트는 새 화면(라우트)이 아니라 MainCalendarScreen 위에 얹힌 오버레이라, MainCalendarScreen
  // 이 하단바 시트 전체를 닫는 뒤로가기 핸들러를 별도로 갖고 있다(2026-08-25). 그 핸들러가
  // "시트가 열려 있으면 통째로 닫는다"는 식으로만 판단해서, join까지 들어간 상태로
  // 뒤로가기(스와이프 포함)를 하면 list로 안 돌아가고 시트 전체가 닫혀버렸다(2026-08-26 발견).
  // list로 한 단계만 되돌리고, list에서 누르면 그제서야 상위 핸들러가 시트 전체를 닫도록 넘긴다.
  // 경로 후보 확인(candidates)은 /route-candidates 전체 화면 라우트다.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (view === 'list') return false;
      setView('list');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  // 알람 생성/수정(전체 화면 라우트, GroupAllAlarmEditScreen.tsx 참고)은 이 목록 시트와
  // 별도 컴포넌트다 — appointmentId만 넘겨서 그 화면이 직접 상세 조회한다.
  const consumedEditIdRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!initialEditId || alarms.length === 0) return;
    if (consumedEditIdRef.current === initialEditId) return;
    const match = alarms.find((a) => a.appointmentId === initialEditId);
    if (match) {
      consumedEditIdRef.current = initialEditId;
      router.push({ pathname: '/group-all-alarm-edit', params: { appointmentId: String(initialEditId) } });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditId, alarms]);

  const [inviteCode, setInviteCode] = useState('');
  const [inviteError, setInviteError] = useState('');
  const [joinTransport, setJoinTransport] = useState<Transport>('public');

  useEffect(() => {
    if (!initialInviteCode) return;
    setInviteCode(initialInviteCode);
    setView('join');
    onInviteCodeConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInviteCode]);

  const handleSheetChange = useCallback((index: number) => {
    if (index === -1) onClose();
  }, [onClose]);

  const openJoin = () => { setView('join'); };
  const handleJoin = async () => {
    if (inviteCode.trim().length === 0) { setInviteError('초대코드를 입력해주세요.'); return; }
    if (!(await checkCoreAlarmPermissions())) return;
    try {
      const res = await appointmentsApi.joinAppointment(
        inviteCode.trim(),
        joinTransport === 'public' ? 'TRANSIT' : 'DRIVING',
      );
      if (res.data) {
        if (res.data.participant_status === 'READY') {
          const detail = await appointmentsApi.getAppointment(res.data.appointment_id);
          if (detail.data) {
            alarmService.start({ alarmType: 'group', destination: detail.data.dest_name, appointmentId: res.data.appointment_id, destLat: detail.data.dest_lat, destLng: detail.data.dest_lng, transportMode: toTransportMode(joinTransport === 'car') });
          }
        }
        setInviteCode('');
        setInviteError('');
        setJoinTransport('public');
        await loadAlarms();
        bumpAlarmVersion();
        setView('list');
      } else {
        setInviteError('참여에 실패했습니다.');
      }
    } catch (e) {
      setInviteError(getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
    }
  };
  const toggleAlarm = async (id: string) => {
    const alarm = alarms.find((a) => a.id === id);
    if (!alarm?.appointmentId) return;
    const newValue = !alarm.enabled;
    setAlarms((prev) => prev.map((a) => a.id === id ? { ...a, enabled: newValue } : a));
    try {
      await appointmentsApi.toggleParticipantAlarm(alarm.appointmentId, newValue);
      alarmService.setActive(newValue, undefined, alarm.appointmentId);
    } catch {
      setAlarms((prev) => prev.map((a) => a.id === id ? { ...a, enabled: alarm.enabled } : a));
    }
  };

  // DRIVING/TRANSIT 공통 카카오맵 딥링크 — 단일 딥링크 설계 (docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고)

  // 매번 새로 GPS를 잡아 열기까지 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts 참고),
  // 버튼이 멈춘 건지 헷갈리지 않도록 눌린 카드의 id만 로딩 표시한다.
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const handleNavigate = async (alarm: GroupAlarm) => {
    setNavigatingId(alarm.id);
    try {
      await handleNavigateAlarm(alarm.place_lat, alarm.place_lng, alarm.transport === 'car');
    } finally {
      setNavigatingId(null);
    }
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
      handleIndicatorStyle={indicatorStyle}
      backgroundStyle={backgroundStyle}
    >
      {/* ── 목록 화면 ── */}
      {view === 'list' && (
        <View className="flex-1">
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={onClose}>
              <Feather name="x" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">그룹</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.group.color }} onPress={openJoin}>
              <Feather name="user-plus" size={18} className="text-inverseText" />
            </TouchableOpacity>
          </View>

          <View className="items-center mb-4">
            <View className="bg-border rounded-[20px] px-6 py-[6px]">
              <Text className="text-[13px] font-medium text-destructive">전체</Text>
            </View>
          </View>

          <BottomSheetScrollView contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false}>
            {!loaded ? <AlarmCardSkeleton /> : [...alarms].sort((a, b) => {
              if (!a.date) return 1;
              if (!b.date) return -1;
              return a.date.localeCompare(b.date);
            }).map((alarm) => (
              <SwipeableAlarmCard key={alarm.id} icon={alarm.isCurrentUserHost === false ? 'log-out' : 'trash'} colors={colors} onDelete={async () => {
                if (!alarm.appointmentId) return;
                try {
                  const [detailRes, profileRes] = await Promise.all([
                    appointmentsApi.getAppointment(alarm.appointmentId),
                    membersApi.getMyProfile(),
                  ]);
                  if (!detailRes.data || !profileRes.data) return;
                  const myMemberId = profileRes.data.member_id;
                  const isHost = detailRes.data.participants.some(
                    (p) => p.member_id === myMemberId && p.is_host,
                  );
                  if (isHost) {
                    await appointmentsApi.deleteAppointment(alarm.appointmentId); // 후보 카드 캐시 정리는 deleteAppointment가 처리
                    // alarmService.stop()이 내부적으로 ACTIVE_APPOINTMENTS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                    alarmService.stop(undefined, alarm.appointmentId);
                    await loadAlarms(); bumpAlarmVersion();
                  } else {
                    // "추방"과 함수가 같은 removeParticipant는 API 계층에서 자동으로 캐시를 못 비운다
                    // (appointments.ts clearAppointmentCandidates 주석 참고) — 이 분기(자진 탈퇴)
                    // 한정으로 여기서 직접 비운다.
                    await appointmentsApi.removeParticipant(alarm.appointmentId, myMemberId);
                    alarmService.stop(undefined, alarm.appointmentId);
                    useRouteCandidatesStore.getState().clear(`a_${alarm.appointmentId}`).catch(() => {});
                    await loadAlarms(); bumpAlarmVersion();
                  }
                } catch {}
              }}>
                <AlarmListCard
                  colors={colors}
                  meta={alarmTypeMeta.group}
                  place={alarm.place}
                  dateLabel={alarm.date ? formatCardDate(alarm.date) : undefined}
                  display={getAlarmTimeDisplay({
                    targetAmpm: alarm.ampm,
                    targetHour: alarm.hour,
                    targetMinute: alarm.minute,
                    targetTime: alarm.targetTime,
                    departureAlarmTime: alarm.departureAlarmTime,
                    planDate: alarm.date,
                    myStatus: alarm.myStatus,
                    noCandidatesReason: alarm.appointmentId != null ? routeCandidatesByKey[`a_${alarm.appointmentId}`]?.noCandidatesReason : null,
                  })}
                  trailing={alarm.transport === 'public'
                    ? <MaterialCommunityIcons name="bus-side" size={15} color={alarmTypeMeta.group.color} />
                    : <FontAwesome5 name="car-side" size={13} color={alarmTypeMeta.group.color} />}
                  onPress={() => {
                    // 후보 알림 카드 — Personal/LastTransitAllAlarmSheet와 동일하게 메인 영역
                    // 탭은 경로 후보 확인, 수정은 우측 연필 아이콘으로 이동. 자가용은 대중교통
                    // 목록 화면(/route-candidates)을 거치지 않고 바로 지도 화면으로 보낸다.
                    if (!alarm.appointmentId) return;
                    router.push({
                      pathname: alarm.transport === 'car' ? '/route-driving-map' : '/route-candidates',
                      params: {
                        appointmentId: String(alarm.appointmentId),
                        destination: alarm.place,
                        ...(alarm.myStatus != null && { myStatus: alarm.myStatus }),
                        ...(alarm.place_lat != null && { destLat: String(alarm.place_lat) }),
                        ...(alarm.place_lng != null && { destLng: String(alarm.place_lng) }),
                      },
                    });
                  }}
                  onEditPress={() => {
                    if (!alarm.appointmentId) return;
                    router.push({ pathname: '/group-all-alarm-edit', params: { appointmentId: String(alarm.appointmentId) } });
                  }}
                  onArrivalPress={() => onArrivalPress?.(alarm)}
                  arrivalActive // 약속 진행 여부와 무관하게 언제든 도착 현황을 볼 수 있어야 함
                  navigating={navigatingId === alarm.id}
                  onNavigatePress={() => handleNavigate(alarm)}
                  enabled={alarm.enabled}
                  onToggle={() => toggleAlarm(alarm.id)}
                />
              </SwipeableAlarmCard>
            ))}
          </BottomSheetScrollView>
          <TouchableOpacity
            className="absolute right-5 w-14 h-14 rounded-[20px] bg-primary items-center justify-center"
            style={{ bottom: 24 + insets.bottom, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4 }}
            onPress={() => router.push({ pathname: '/group-all-alarm-edit', params: {} })}
            activeOpacity={0.85}
          >
            <Feather name="plus" size={24} className="text-primaryForeground" />
          </TouchableOpacity>
        </View>
      )}

      {/* ── 추가 선택 화면 ── */}
      {/* ── 초대코드 참여 화면 ── */}
      {view === 'join' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('list')}>
              <Feather name="chevron-left" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">초대코드로 참여</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.group.color }} onPress={handleJoin}>
              <Feather name="check" size={20} className="text-inverseText" />
            </TouchableOpacity>
          </View>
          <BottomSheetScrollView contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false}>
            <Text className="text-[13px] font-semibold text-mutedForeground mb-2">초대코드 입력</Text>
            <View className={`bg-input rounded-xl px-4 h-[52px] justify-center border-[1.5px] ${inviteError ? 'border-destructive' : 'border-transparent'}`}>
              <TextInput
                className="text-base text-foreground"
                style={{ letterSpacing: 2 }}
                placeholder="초대코드를 입력하세요"
                placeholderTextColor={colors.mutedForeground}
                value={inviteCode}
                onChangeText={(t) => { setInviteCode(t); setInviteError(''); }}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
            {inviteError !== '' && (
              <Text className="text-xs text-destructive mt-1.5">{inviteError}</Text>
            )}
            <Text className="text-[13px] text-mutedForeground mt-3 text-center">방장에게 받은 8자리 초대코드를 입력해주세요.</Text>

            <Text className="text-[13px] font-semibold text-mutedForeground mb-2 mt-6">이동수단</Text>
            <View className="bg-input rounded-xl px-4">
              <TouchableOpacity className="flex-row items-center justify-between h-[50px]" onPress={() => setJoinTransport('public')}>
                <Text className="text-[15px] text-foreground">대중교통</Text>
                {joinTransport === 'public' && <Feather name="check" size={18} color={alarmTypeMeta.group.color} />}
              </TouchableOpacity>
              <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />
              <TouchableOpacity className="flex-row items-center justify-between h-[50px]" onPress={() => setJoinTransport('car')}>
                <Text className="text-[15px] text-foreground">자가용</Text>
                {joinTransport === 'car' && <Feather name="check" size={18} color={alarmTypeMeta.group.color} />}
              </TouchableOpacity>
            </View>
          </BottomSheetScrollView>
        </>
      )}
    </BottomSheet>
  );
}
