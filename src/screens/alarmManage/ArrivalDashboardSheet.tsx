import { createAppointmentsApi, DashboardParticipant } from '@/src/api/appointments';
import { ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { formatAmPmClock } from '@/src/utils/timeFormat';
import { Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

const appointmentsApi = createAppointmentsApi();

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

// 실제 좌표 갱신 주기(MOVING 기준 플라스크 동적 interval)보다 빠르게 돌려봐야 체감 차이가
// 없어 네이버지도 경로 카드와 동일한 15초로 고정.
const AUTO_REFRESH_INTERVAL_MS = 15000;

const formatEstimatedArrival = formatAmPmClock;
const formatTargetTime = formatAmPmClock;

function TransportBadge({ transport }: { transport: 'TRANSIT' | 'DRIVING' }) {
  if (transport === 'TRANSIT') {
    return <MaterialCommunityIcons name="bus-side" size={20} color={ALARM_TYPE_META.group.color} />;
  }
  return <FontAwesome5 name="car-side" size={18} color={ALARM_TYPE_META.group.color} />;
}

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
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['88%'], []);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [destName, setDestName] = useState('');
  const [targetTime, setTargetTime] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [participants, setParticipants] = useState<DashboardParticipant[]>([]);

  const autoRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearAutoRefreshTimer = useCallback(() => {
    if (autoRefreshTimerRef.current) {
      clearTimeout(autoRefreshTimerRef.current);
      autoRefreshTimerRef.current = null;
    }
  }, []);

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
    let allArrived = false;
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
        allArrived = d.participants.length > 0 &&
          d.participants.every((p) => p.participant_status === 'ARRIVED');
      }
    } catch {}
    if (mode === 'initial') setLoading(false);
    else if (mode === 'manual') setRefreshing(false);

    // 전원 도착했으면 더 갱신할 게 없어 멈춘다. 화면이 백그라운드에 있는 동안도 새로 예약하지
    // 않는다 — AppState 리스너가 복귀 시점에 즉시 1회 갱신 + 재예약을 대신 맡는다.
    //
    // 예약 직전에 한 번 더 clearAutoRefreshTimer()를 호출한다 — 수동 새로고침과 자동 틱처럼
    // loadDashboard 호출 두 개가 동시에 진행 중일 때, 먼저 끝난 쪽이 건 타이머가 나중에 끝난
    // 쪽의 ref 덮어쓰기로 취소되지 않고 그대로 살아남아 추적 안 되는 여분의 새로고침을 만드는
    // 것을 막는다(함수 맨 앞의 clearAutoRefreshTimer()만으론 이 틈을 못 막음).
    if (!allArrived && AppState.currentState === 'active') {
      clearAutoRefreshTimer();
      autoRefreshTimerRef.current = setTimeout(() => loadDashboard('silent'), AUTO_REFRESH_INTERVAL_MS);
    }
  }, [appointmentId, clearAutoRefreshTimer]);

  useEffect(() => {
    loadDashboard('initial');
    return () => clearAutoRefreshTimer();
  }, [loadDashboard, clearAutoRefreshTimer]);

  // 화면(시트)이 떠 있어도 앱이 백그라운드로 가면 자동새로고침을 멈추고, 포그라운드로
  // 돌아오는 순간 즉시 1회 갱신한다 — 안 보는 동안의 폴링은 비용만 들고 의미가 없다.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        loadDashboard('silent');
      } else {
        clearAutoRefreshTimer();
      }
    });
    return () => subscription.remove();
  }, [loadDashboard, clearAutoRefreshTimer]);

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
      <View style={styles.header}>
        <TouchableOpacity style={styles.headerBtn} onPress={onClose}>
          <Feather name="x" size={22} color="#1A1A1A" />
        </TouchableOpacity>
        <Text style={styles.title}>멤버 도착 현황</Text>
        <TouchableOpacity
          style={[styles.headerBtn, styles.refreshBtn]}
          onPress={() => loadDashboard('manual')}
          disabled={refreshing}
        >
          {refreshing
            ? <ActivityIndicator size="small" color={ALARM_TYPE_META.group.color} />
            : <Feather name="refresh-cw" size={18} color={ALARM_TYPE_META.group.color} />
          }
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={ALARM_TYPE_META.group.color} />
        </View>
      ) : (
        <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.datePillContainer}>
            <View style={styles.datePill}>
              <Text style={styles.datePillText}>
                {targetDate} {targetTime}
              </Text>
            </View>
          </View>

          <View style={styles.destinationContainer}>
            <View style={styles.destinationPill}>
              <Text style={styles.destinationText} numberOfLines={1}>{destName}</Text>
            </View>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>멤버({participants.length})</Text>
            {participants.map((p, i) => (
              <View key={i} style={[styles.memberCard, p.is_me && styles.memberCardMe]}>
                <View style={styles.memberCardTop}>
                  <Text style={styles.memberName}>
                    {p.nickname}{p.is_me ? ' (나)' : ''}
                  </Text>
                  <TransportBadge transport={p.transport_type} />
                </View>
                <Text style={styles.arrivalTime}>
                  {getStatusText(p.participant_status, p.estimated_arrival)}
                </Text>
              </View>
            ))}
          </View>
        </BottomSheetScrollView>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  indicator: { backgroundColor: '#DDDDDD', width: 40 },
  background: { backgroundColor: '#FFFFFF', borderRadius: 20 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
  },
  headerBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: '#E0E0E0', alignItems: 'center', justifyContent: 'center',
  },
  refreshBtn: { backgroundColor: '#FFF3E0' },
  title: { fontSize: 16, fontWeight: '600', color: '#1A1A1A', flex: 1, textAlign: 'center' },
  loadingContainer: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: 16, paddingBottom: Platform.OS === 'ios' ? 40 : 24 },
  datePillContainer: { alignItems: 'center', marginBottom: 10 },
  datePill: { backgroundColor: '#F5F5F5', borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8 },
  datePillText: { fontSize: 13, fontWeight: '500', color: '#FF453A' },
  destinationContainer: { alignItems: 'center', marginBottom: 24 },
  // 목적지 이름(카카오 검색 결과라 길 수 있음)에 maxWidth 없이 numberOfLines만 주면 텍스트
  // 줄바꿈 없이 잘리기 전에 pill 자체가 화면 폭을 넘어 그대로 넓어질 수 있다(2026-08-25 발견) —
  // '90%'로 pill 폭 자체를 제한해야 말줄임(ellipsis)이 실제로 동작한다.
  destinationPill: { maxWidth: '90%', backgroundColor: '#F5F5F5', borderRadius: 20, paddingHorizontal: 20, paddingVertical: 8 },
  destinationText: { fontSize: 14, fontWeight: '500', color: '#1A1A1A' },
  section: { marginBottom: 16 },
  sectionTitle: { fontSize: 15, fontWeight: '600', color: '#1A1A1A', marginBottom: 8 },
  memberCard: {
    backgroundColor: '#F5F5F5', borderRadius: 14,
    paddingHorizontal: 16, paddingVertical: 14,
    marginBottom: 8, alignItems: 'center',
  },
  memberCardMe: { borderWidth: 1.5, borderColor: ALARM_TYPE_META.group.color },
  memberCardTop: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    width: '100%', marginBottom: 10,
  },
  memberName: { fontSize: 13, color: '#888888' },
  arrivalTime: { fontSize: 22, fontWeight: '700', color: '#1A1A1A', textAlign: 'center' },
});
