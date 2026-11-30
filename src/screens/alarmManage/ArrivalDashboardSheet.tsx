import { useThemeColors } from '@/src/hooks/useThemeColors';
import { createAppointmentsApi, DashboardParticipant } from '@/src/api/appointments';
import { subscribeAppointmentGone } from '@/src/services/alarmEvents';
import { JourneyStatus } from '@/src/api/journeys';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { dlog } from '@/src/utils/deviceLogger';
import { formatAmPmClock } from '@/src/utils/timeFormat';
import { Feather, FontAwesome5, Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Text, TouchableOpacity, View } from 'react-native';

const appointmentsApi = createAppointmentsApi();

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

// 이 조회가 서버에 "내가 대시보드를 보는 중" 표시(TTL 40초)를 남겨 다른 참가자들의 폴링을 15초로 당긴다 —
// 이 주기를 늘리면 서버 TTL도 함께 검토할 것. 네이버지도 경로 카드와 동일한 15초.
const AUTO_REFRESH_INTERVAL_MS = 15000;

// 이 중 하나라도 있으면 다음 폴링에서 뭔가 바뀔 가능성이 있다는 뜻 — SCHEDULED/ARRIVED만
// 남은 경우는 다음 서비스데이 전환/스케줄러까지 아무것도 안 바뀌므로 폴링을 멈춘다.
const ACTIVE_PARTICIPANT_STATUSES: JourneyStatus[] = ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'];

const formatEstimatedArrival = formatAmPmClock;
const formatTargetTime = formatAmPmClock;

// groupColor는 호출부(참가자 목록)가 이미 구독·계산한 값을 prop으로 내려받는다 — 참가자
// 수만큼 반복되는 컴포넌트가 각자 useThemeColors()를 구독하면 테마 토글 때 인원 수만큼
// 불필요한 리렌더가 겹친다(MainCalendarScreen의 DayCell과 동일한 문제, 2026-11-13).
const TransportBadge = memo(function TransportBadge({ transport, groupColor }: { transport: 'TRANSIT' | 'DRIVING'; groupColor: string }) {
  if (transport === 'TRANSIT') {
    return <MaterialCommunityIcons name="bus-side" size={20} color={groupColor} />;
  }
  return <FontAwesome5 name="car-side" size={18} color={groupColor} />;
});

// SCHEDULED/READY/NEARDEST를 전부 "준비 중"으로 묶는다 — READY↔NEARDEST는 "스쳐 지나간
// 케이스"로 서로 되돌아갈 수 있는데(departingGeofenceTask.ts류와 동일한 상태머신), 둘을 다른
// 문구로 나누면 참가자 목록에서 그 되돌림이 그대로 보여 혼란스럽다. 같은 문구를 쓰면 전이
// 자체가 화면에 드러나지 않아 문제가 생기지 않는다.
function getStatusText(status: DashboardParticipant['participant_status'], estimatedArrival: string | null): string {
  switch (status) {
    case 'SCHEDULED':
    case 'READY':
    case 'NEARDEST':
      return '준비 중';
    case 'DEPARTING':
      return '출발 중';
    case 'MOVING':
      return estimatedArrival ? `${formatEstimatedArrival(estimatedArrival)} 도착 예정` : '계산 중…';
    case 'ARRIVED':
      return estimatedArrival ? `${formatEstimatedArrival(estimatedArrival)} 도착 완료` : '도착 완료';
    default:
      return '';
  }
}

interface Props {
  onClose: () => void;
  appointmentId: number;
}

export default function ArrivalDashboardSheet({ onClose, appointmentId }: Props) {
  const colors = useThemeColors();
  const alarmTypeMeta = useMemo(() => getAlarmTypeMeta(colors), [colors]);
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [destName, setDestName] = useState('');
  const [targetTime, setTargetTime] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [participants, setParticipants] = useState<DashboardParticipant[]>([]);
  const [hasActiveParticipant, setHasActiveParticipant] = useState(true);

  const autoRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearAutoRefreshTimer = useCallback(() => {
    if (autoRefreshTimerRef.current) {
      clearTimeout(autoRefreshTimerRef.current);
      autoRefreshTimerRef.current = null;
    }
  }, []);

  // 새로고침 버튼 가운데 보이는 15→0 카운트다운(네이버지도 경로 카드와 동일한 패턴).
  // 실제 새로고침 타이머(autoRefreshTimerRef, setTimeout)와 별개의 1초 틱으로 화면만
  // 갱신한다 — 두 타이머가 각자 흐르며 어긋나지 않도록, 매 틱마다 "다음 새로고침
  // 목표 시각"(nextRefreshAtRef)에서 남은 초를 역산한다(자체 카운터를 증감하지 않음).
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState<number | null>(null);
  const nextRefreshAtRef = useRef<number | null>(null);
  const countdownTickerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearCountdownTicker = useCallback(() => {
    if (countdownTickerRef.current) {
      clearInterval(countdownTickerRef.current);
      countdownTickerRef.current = null;
    }
    nextRefreshAtRef.current = null;
    setSecondsUntilRefresh(null);
  }, []);

  const startCountdown = useCallback((delayMs: number) => {
    clearCountdownTicker();
    nextRefreshAtRef.current = Date.now() + delayMs;
    setSecondsUntilRefresh(Math.ceil(delayMs / 1000));
    countdownTickerRef.current = setInterval(() => {
      if (nextRefreshAtRef.current == null) return;
      setSecondsUntilRefresh(Math.max(0, Math.ceil((nextRefreshAtRef.current - Date.now()) / 1000)));
    }, 1000);
  }, [clearCountdownTicker]);

  // silent: 자동 새로고침 전용 — 헤더 새로고침 스피너를 건드리지 않고 조용히 데이터만 갱신한다
  // (매번 아이콘이 깜빡이면 거슬림). manual은 사용자가 새로고침 버튼을 직접 눌렀을 때만.
  //
  // setInterval 대신 "매번 완료 후 다음 틱을 다시 예약"하는 방식을 쓴다 — 수동 새로고침도
  // 이 함수를 그대로 타기 때문에, 호출될 때마다 기존 타이머를 지우고 새로 거는 것만으로
  // "수동으로 누르면 자동새로고침 주기가 리셋된다"는 동작이 자연히 성립한다.
  const loadDashboard = useCallback(async (mode: 'initial' | 'manual' | 'silent' = 'manual') => {
    clearAutoRefreshTimer();
    if (mode === 'initial') setLoading(true);
    else if (mode === 'manual') setRefreshing(true);
    let hasActiveParticipant = true;
    try {
      const res = await appointmentsApi.getDashboard(appointmentId);
      if (res.data) {
        const d = res.data;
        setDestName(d.dest_name);
        setTargetTime(formatTargetTime(d.target_time));
        const dateObj = new Date(d.target_time);
        const month = dateObj.getMonth() + 1;
        const date = dateObj.getDate();
        const dayName = DAY_NAMES[dateObj.getDay()];
        setTargetDate(`${month}월 ${date}일 ${dayName}요일`);
        setParticipants(d.participants);
        hasActiveParticipant = d.participants.some((p) =>
          ACTIVE_PARTICIPANT_STATUSES.includes(p.participant_status)
        );
        setHasActiveParticipant(hasActiveParticipant);

        // 진행률/ETA 기능 실기기 테스트용 — 야외에서 USB 없이 걸어다니며 확인할 때,
        // AlarmTestScreen에서 나중에 시간순으로 훑어볼 수 있게 매 새로고침마다 한 줄씩 남긴다.
        d.participants.forEach((p) => {
          dlog('DASHBOARD', `appointmentId:${appointmentId} ${p.nickname}(${p.is_me ? '나' : '남'}) status:${p.participant_status} progress:${p.progress_percent ?? '-'}% eta:${p.estimated_arrival ?? '-'}`);
        });
      }
    } catch {}
    if (mode === 'initial') setLoading(false);
    else if (mode === 'manual') setRefreshing(false);

    // 진행 중인 참가자(READY/DEPARTING/MOVING/NEARDEST)가 하나도 없으면 더 갱신할 게 없어
    // 멈춘다. 화면이 백그라운드에 있는 동안도 새로 예약하지 않는다 — AppState 리스너가 복귀
    // 시점에 즉시 1회 갱신 + 재예약을 대신 맡는다.
    //
    // 예약 직전에 한 번 더 clearAutoRefreshTimer()를 호출한다 — 수동 새로고침과 자동 틱처럼
    // loadDashboard 호출 두 개가 동시에 진행 중일 때, 먼저 끝난 쪽이 건 타이머가 나중에 끝난
    // 쪽의 ref 덮어쓰기로 취소되지 않고 그대로 살아남아 추적 안 되는 여분의 새로고침을 만드는
    // 것을 막는다(함수 맨 앞의 clearAutoRefreshTimer()만으론 이 틈을 못 막음).
    if (hasActiveParticipant && AppState.currentState === 'active') {
      clearAutoRefreshTimer();
      autoRefreshTimerRef.current = setTimeout(() => loadDashboard('silent'), AUTO_REFRESH_INTERVAL_MS);
      startCountdown(AUTO_REFRESH_INTERVAL_MS);
    } else {
      clearCountdownTicker();
    }
  }, [appointmentId, clearAutoRefreshTimer, startCountdown, clearCountdownTicker]);

  useEffect(() => {
    loadDashboard('initial');
    return () => {
      clearAutoRefreshTimer();
      clearCountdownTicker();
    };
  }, [loadDashboard, clearAutoRefreshTimer, clearCountdownTicker]);

  // 화면(시트)이 떠 있어도 앱이 백그라운드로 가면 자동새로고침을 멈추고, 포그라운드로
  // 돌아오는 순간 즉시 1회 갱신한다 — 안 보는 동안의 폴링은 비용만 들고 의미가 없다.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        loadDashboard('silent');
      } else {
        clearAutoRefreshTimer();
        clearCountdownTicker();
      }
    });
    return () => subscription.remove();
  }, [loadDashboard, clearAutoRefreshTimer, clearCountdownTicker]);

  useEffect(() => subscribeAppointmentGone((goneId) => { if (goneId === appointmentId) onClose(); }), [appointmentId, onClose]);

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
      <View className="flex-row items-center justify-between px-5 py-4">
        <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={onClose}>
          <Feather name="x" size={22} className="text-foreground" />
        </TouchableOpacity>
        <Text className="text-base font-semibold text-foreground flex-1 text-center">멤버 도착 현황</Text>
        <TouchableOpacity
          className="items-center justify-center w-[50px] h-[50px] rounded-full bg-groupTint"
          onPress={() => loadDashboard('manual')}
          disabled={refreshing || !hasActiveParticipant}
        >
          {refreshing ? (
            <ActivityIndicator size="small" color={alarmTypeMeta.group.color} />
          ) : (
            <>
              <Ionicons name="reload-outline" size={36} color={!hasActiveParticipant ? colors.muted : alarmTypeMeta.group.color} />
              {secondsUntilRefresh != null && (
                // reload-outline 아이콘 글리프가 폰트 내부에서 완전히 중앙에 있지 않아(화살촉 때문에
                // 좌우 여백이 비대칭) 박스 기준 중앙에 두면 링보다 오른쪽으로 밀려 보임 — 보정용 오프셋.
                <View
                  className="absolute inset-0 items-center justify-center"
                  style={{ transform: [{ translateX: -1.5 }] }}
                  pointerEvents="none"
                >
                  <Text
                    className="text-[11px] font-bold text-center"
                    style={{ color: alarmTypeMeta.group.color }}
                  >
                    {secondsUntilRefresh}
                  </Text>
                </View>
              )}
            </>
          )}
        </TouchableOpacity>
      </View>

      {loading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color={alarmTypeMeta.group.color} />
        </View>
      ) : (
        <BottomSheetScrollView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
          showsVerticalScrollIndicator={false}
        >
          <View className="items-center mb-[10px]">
            <View className="bg-input rounded-[20px] px-4 py-2">
              <Text className="text-[13px] font-medium text-destructive">
                {targetDate} {targetTime}
              </Text>
            </View>
          </View>

          <View className="items-center mb-6">
            {/* 목적지 이름(카카오 검색 결과라 길 수 있음)에 maxWidth 없이 numberOfLines만 주면 텍스트
                줄바꿈 없이 잘리기 전에 pill 자체가 화면 폭을 넘어 그대로 넓어질 수 있다(2026-08-25 발견) —
                '90%'로 pill 폭 자체를 제한해야 말줄임(ellipsis)이 실제로 동작한다. */}
            <View className="max-w-[90%] bg-input rounded-[20px] px-5 py-2">
              <Text className="text-sm font-medium text-foreground" numberOfLines={1}>{destName}</Text>
            </View>
          </View>

          <View className="mb-4">
            <Text className="text-[15px] font-semibold text-foreground mb-2">멤버({participants.length})</Text>
            {participants.map((p, i) => (
              <View
                key={i}
                className="bg-input rounded-[14px] px-4 py-3.5 mb-2 items-center"
                style={p.is_me ? { borderWidth: 1.5, borderColor: alarmTypeMeta.group.color } : undefined}
              >
                <View className="flex-row items-center justify-between w-full mb-[10px]">
                  <Text className="text-[13px] text-mutedForeground">
                    {p.nickname}{p.is_me ? ' (나)' : ''}
                  </Text>
                  <TransportBadge transport={p.transport_type} groupColor={alarmTypeMeta.group.color} />
                </View>
                <Text className="text-[22px] font-bold text-foreground text-center">
                  {getStatusText(p.participant_status, p.estimated_arrival)}
                </Text>
                {/* MOVING일 때만 진행률 표시 — 서버가 동선 투영으로 계산한 값이라 100%여도
                    아직 "도착 완료"는 아닐 수 있다(지오펜스 반경 밖, 독립적인 신호). */}
                {p.participant_status === 'MOVING' && p.progress_percent != null && (
                  <>
                    <View className="w-full h-1.5 rounded-[3px] bg-border mt-[10px] overflow-hidden">
                      <View
                        className="h-full rounded-[3px]"
                        style={{ width: `${p.progress_percent}%`, backgroundColor: alarmTypeMeta.group.color }}
                      />
                    </View>
                    <Text
                      className="text-xs font-bold mt-1 text-right"
                      style={{ color: alarmTypeMeta.group.color }}
                    >
                      {p.progress_percent}%
                    </Text>
                  </>
                )}
              </View>
            ))}
          </View>
        </BottomSheetScrollView>
      )}
    </BottomSheet>
  );
}
