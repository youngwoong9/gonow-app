import { useRouteCandidateSelection } from '@/src/hooks/useRouteCandidateSelection';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { type TransitPriorityType } from '@/src/api/members';
import { useRealtimeArrival } from '@/src/hooks/useRealtimeArrival';
import type { ArrivalLeg, LegArrival } from '@/src/api/arrival';
import {
  SORT_OPTIONS,
  compareCandidates,
  isDeadlinePassed,
  CandidateCard,
  RouteCandidatesHeader,
  NoCandidatesView,
} from '@/src/components/alarmManage/routeCandidateShared';
import { useThemeColors } from '@/src/hooks/useThemeColors';
import { dlog } from '@/src/utils/deviceLogger';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

// 목록 화면 실시간 도착정보 전환 기준(네이버지도 "1시간 이내 출발" 실측값과 동일,
// docs/planning/realtime-departure-alarm-adjustment.md 참고).
const REALTIME_WINDOW_MS = 60 * 60 * 1000;

// BottomSheet 내부 view 전환이 아니라 일반 화면(Expo Router 라우트)이다 — 개인/그룹/막차
// 알람 생성·수정 화면 전환과 동일한 철학으로 "경로 후보 목록/지도는 화면전환, 타임라인은
// 바텀시트"로 재정리했다. 대중교통 목록 전용 화면이다 — 자가용 알람은 호출부(각 알람 카드
// 탭 핸들러)가 애초에 이 화면이 아니라 /route-driving-map으로 바로 보낸다.
export default function RouteCandidatesListScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const params = useLocalSearchParams<{ journeyId?: string; appointmentId?: string; destination: string; myStatus?: string; displayDate?: string; isLastMode?: string; destLat?: string; destLng?: string }>();
  const journeyId = params.journeyId ? Number(params.journeyId) : undefined;
  const appointmentId = params.appointmentId ? Number(params.appointmentId) : undefined;
  const destination = params.destination;
  const myStatus = params.myStatus;
  const destLat = params.destLat ? Number(params.destLat) : null;
  const destLng = params.destLng ? Number(params.destLng) : null;

  const { storeKey, data, isReadOnly, nowTick, selectingIndex, isCandidateCurrent, handleSelect } = useRouteCandidateSelection({ journeyId, appointmentId, myStatus });

  // NO_ROUTE 문구 분기(페리 거부 등) 실기기 테스트용 — noCandidatesReason이 어떻게 바뀌는지
  // logcat만으로 확인하기 위함. 자가용 알람은 이 화면을 아예 거치지 않고 바로
  // /route-driving-map으로 이동하므로(호출부 참고) 여기는 대중교통 전용이다.
  useEffect(() => {
    dlog('ROUTE_SHAPE', `[경로없음 분기] noCandidatesReason:${data?.noCandidatesReason} candidates:${data?.candidates.length ?? 'null'}`);
  }, [data?.noCandidatesReason, data?.candidates.length]);
  // 경로 카드 대안 노선(alt_lines, 2026-11-06) 실기기 검증용 — 플라스크가 leg.lanes
  // 기반으로 채운 값이 실제로 응답에 실려 오는지, 몇 건이나 되는지 logcat으로 바로
  // 확인하기 위함(화면으로만 보면 "대안이 원래 없어서 안 보이는 건지" "응답 자체가
  // 안 왔는지" 구분이 안 됨). bus_type/bus_lane_color까지 같이 찍어서(2026-11-08) 같은
  // 구간의 대안 노선이 서로 다른 유형/색으로 각각 정확히 오는지(lane0 통일 안 되는지)도
  // 텍스트만으로 확인 가능하게 한다.
  useEffect(() => {
    if (!data) return;
    const withAlt = data.candidates.flatMap((c) =>
      (c.segments ?? []).filter((s) => s.type === 'BUS' && s.alt_lines && s.alt_lines.length > 1)
        .map((s) => `${c.route_id}:${s.alt_lines!.map((a) => `${a.name}(${a.bus_type ?? '-'}/${a.bus_lane_color ?? '-'})`).join('/')}`),
    );
    dlog('ROUTE_SHAPE', `[대안노선] alt_lines 있는 BUS구간 ${withAlt.length}건${withAlt.length ? ' - ' + withAlt.join(', ') : ''}`);
  }, [data]);
  // 목록 화면 실시간 도착정보 — 네이버지도의 "1시간 이내 출발이면 실시간" 패턴을
  // 역산 구조(GoNow)에 맞춰 적용한다. 카드별로 각자의 출발 마감 기준으로 독립 판정하면
  // 카드마다 실시간/정적이 섞여 지저분해 보이고 새로고침 버튼의 대상 범위도 계속 바뀌어
  // 불안정해지므로, 후보 전체(탭 필터 무관) 중 가장 이른 출발 마감(departure_deadline)이
  // 1시간 이내로 들어오면 화면 전체를 일괄로 실시간 모드로 전환한다
  // (docs/planning/realtime-departure-alarm-adjustment.md 참고). DRIVING은
  // departure_deadline이 항상 null이라 자연히 제외된다.
  const minDeadline = useMemo(() => {
    const deadlines = (data?.candidates ?? [])
      .map((c) => c.departure_deadline)
      .filter((d): d is string => !!d)
      .map((d) => new Date(d).getTime());
    return deadlines.length > 0 ? Math.min(...deadlines) : null;
  }, [data?.candidates]);
  // minDeadline 하나만 보는 값이라(위 카드별 흐림 처리와 달리 "N개 각각" 문제가 없음) 폴링이
  // 아니라 정확히 "minDeadline - 1시간" 시점 1회만 깨어나는 타이머를 쓴다 — API 폴링 시작
  // 여부를 좌우하는 비중 있는 트리거라 정밀도가 값어치가 있는 경우.
  const [isScreenRealtimeMode, setIsScreenRealtimeMode] = useState(false);
  useEffect(() => {
    if (minDeadline == null) {
      setIsScreenRealtimeMode(false);
      return;
    }
    const delay = minDeadline - REALTIME_WINDOW_MS - Date.now();
    if (delay <= 0) {
      setIsScreenRealtimeMode(true);
      return;
    }
    setIsScreenRealtimeMode(false);
    const timer = setTimeout(() => setIsScreenRealtimeMode(true), delay);
    return () => clearTimeout(timer);
  }, [minDeadline]);
  const wasScreenRealtimeModeRef = useRef(isScreenRealtimeMode);
  useEffect(() => {
    if (wasScreenRealtimeModeRef.current !== isScreenRealtimeMode) {
      dlog('ARRIVAL', `[목록 일괄전환] ${isScreenRealtimeMode ? 'ON' : 'OFF'} minDeadline=${minDeadline ? new Date(minDeadline).toLocaleTimeString() : 'null'}`);
      wasScreenRealtimeModeRef.current = isScreenRealtimeMode;
    }
  }, [isScreenRealtimeMode, minDeadline]);

  // 실시간 모드일 때 전체 후보(탭 필터 무관)의 첫 leg(= 승차 노드)만 모아 한 번에
  // 배치 조회한다 — 상세 화면(선택된 카드의 전체 leg)과 달리 "모든 카드의 첫 leg
  // 하나씩"이다(arrival.ts의 기존 설계 의도 그대로). 탭을 전환해도 이미 전체를
  // 조회해뒀으므로 재요청이 없다. useMemo로 감싸 isScreenRealtimeMode/data가 안 바뀌면
  // 매 렌더 새 배열을 안 만든다 — useRealtimeArrival 자체는 내용 기반 키(legsKey)로
  // 재구독을 판단해 새 배열이어도 불필요한 재조회는 안 하지만, 그와 별개로 Map/forEach
  // 재계산 자체를 아끼기 위함.
  const { firstLegs, firstLegCandidateIndices } = useMemo(() => {
    const indices: number[] = [];
    const legs: ArrivalLeg[] = [];
    if (isScreenRealtimeMode) {
      (data?.candidates ?? []).forEach((candidate, index) => {
        const leg = candidate.ride_lane_legs?.[0];
        if (leg) {
          indices.push(index);
          legs.push(leg);
        }
      });
    }
    return { firstLegs: legs, firstLegCandidateIndices: indices };
  }, [isScreenRealtimeMode, data?.candidates]);
  // firstLegArrivals는 firstLegs와 길이·순서가 항상 1:1이다(useRealtimeArrival 계약) —
  // 같은 순서로 쌓은 firstLegCandidateIndices로 candidate 원래 인덱스에 되돌려 매핑한다.
  const {
    arrivals: firstLegArrivals,
    secondsUntilRefresh: firstLegCountdown,
    refreshing: firstLegRefreshing,
    refresh: refreshFirstLegArrivals,
    restart: restartFirstLegArrivals,
  } = useRealtimeArrival(firstLegs, '목록');
  // "동선 보기"(상세) 화면은 이제 별도 라우트(/route-map-detail)라서 거기서 돌아올 때
  // "화면 복귀"(포커스 재획득)로 명확히 감지할 수 있다 — 기존엔 같은 컴포넌트 안의 state
  // 토글이라 뒤로가기/복귀 시점을 직접 감지해야 했지만, 지금은 useFocusEffect가 그 역할을
  // 대신한다. 유저가 누른 게 아니라 화면 복귀라서 refresh(manual, 캐시 우회)가 아니라
  // restart(silent, 기존 15초 캐시 존중)를 쓴다(AppState 포그라운드 복귀와 동일한 이유).
  const restartFirstLegArrivalsRef = useRef(restartFirstLegArrivals);
  restartFirstLegArrivalsRef.current = restartFirstLegArrivals;
  const isFirstFocusRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (isFirstFocusRef.current) {
        isFirstFocusRef.current = false;
        return;
      }
      restartFirstLegArrivalsRef.current();
    }, [])
  );
  const firstLegArrivalByIndex = useMemo(() => {
    const map = new Map<number, LegArrival | null>();
    firstLegCandidateIndices.forEach((candidateIndex, i) => {
      map.set(candidateIndex, firstLegArrivals[i] ?? null);
    });
    return map;
  }, [firstLegCandidateIndices, firstLegArrivals]);

  // 이동수단 탭(전체/버스/지하철/버스+지하철) —
  // 후보 자체가 SUBWAY+BUS+MIXED 혼합 풀이라 candidate.transit_type으로 바로 필터링 가능.
  const [activeTab, setActiveTab] = useState<'ALL' | 'BUS' | 'SUBWAY' | 'MIXED'>('ALL');
  useEffect(() => {
    setActiveTab('ALL');
  }, [storeKey]);

  // 정렬 옵션 — 기본값은 회원 전역 설정(MemberSetting.priorityType)이다. 네이버
  // 지도의 "최적경로순"(기본, 종합 기준)에 대응하는 별도 옵션을 만드는 대신, "회원이 평소
  // 중요하게 여기는 축"을 그대로 초기 정렬로 쓴다 — 이미 대표 카드/배지 선정에 쓰는 것과
  // 같은 기준이라 화면 전체가 일관돼 보인다. memberSettingStore(로그인 시 채워지고 설정
  // 저장 시 갱신됨)에서 동기적으로 읽어오므로 네트워크 응답을 기다릴 필요가
  // 없다 — 매번 getMyProfile()을 호출해서 응답 오기 전엔 틀린 기본값으로 먼저 그렸다가
  // 실제 값으로 다시 정렬되는 깜빡임이 있었는데, 그 원인 자체(매번 새로 조회)를 없앴다.
  const storedPriorityType = useMemberSettingStore((s) => s.transitPriorityType);
  const [sortOption, setSortOption] = useState<TransitPriorityType>(storedPriorityType ?? 'MIN_TIME');
  // 유저가 직접 정렬 칩을 탭한 뒤에는 저장소 값이 뒤늦게 바뀌어도(예: 이 화면이 열려있는
  // 동안 드물게 refresh가 뒤늦게 도착) 그 선택을 덮어쓰면 안 된다.
  const userPickedSortRef = useRef(false);
  // storeKey(다른 여정/약속의 후보 화면으로 전환)가 바뀌면 activeTab과 동일하게 유저 선택
  // 기록을 리셋하고 저장소 기준 기본값으로 되돌린다.
  useEffect(() => {
    userPickedSortRef.current = false;
    setSortOption(storedPriorityType ?? 'MIN_TIME');
  }, [storeKey]);
  // 저장소 값이 나중에 바뀌면(드물게 로그인 refresh가 이 화면보다 늦게 끝났거나, 설정 화면에서
  // 방금 바꾼 경우) 유저가 그 사이 직접 고르지 않았을 때만 반영한다.
  useEffect(() => {
    if (!userPickedSortRef.current) setSortOption(storedPriorityType ?? 'MIN_TIME');
  }, [storedPriorityType]);
  // 정상 흐름(로그인 시 refresh)에선 저장소가 이미 채워져 있어 아래가 실행되지 않는다 —
  // 콜드스타트 타이밍 등으로 드물게 비어있는 경우에만 폴백으로 한 번 채운다.
  useEffect(() => {
    if (storedPriorityType === null) useMemberSettingStore.getState().refresh();
  }, [storedPriorityType]);

  const busCount = data?.candidates.filter((c) => c.transit_type === 'BUS').length ?? 0;
  const subwayCount = data?.candidates.filter((c) => c.transit_type === 'SUBWAY').length ?? 0;
  const mixedCount = data?.candidates.filter((c) => c.transit_type === 'MIXED').length ?? 0;

  // 원래 인덱스를 유지해야 selectingIndex 스피너/현재 알림 판정이 필터링·정렬 후에도
  // 어긋나지 않는다.
  const visibleCandidates = (data?.candidates ?? [])
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => activeTab === 'ALL' || candidate.transit_type === activeTab)
    .sort((a, b) => compareCandidates(a.candidate, b.candidate, sortOption));

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'bottom']}>
      <RouteCandidatesHeader onBack={() => router.back()} destination={destination} />

      {!data || data.candidates.length === 0 ? (
        <NoCandidatesView data={data} isDriving={false} destLat={destLat} destLng={destLng} myStatus={myStatus} displayDate={params.displayDate} isLastMode={params.isLastMode === '1'} />
      ) : (
        <>
          <View className="flex-row gap-2 px-4 pb-3">
            {([
              { key: 'ALL' as const, label: '전체', count: data.candidates.length },
              { key: 'BUS' as const, label: '버스', count: busCount },
              { key: 'SUBWAY' as const, label: '지하철', count: subwayCount },
              { key: 'MIXED' as const, label: '버스+지하철', count: mixedCount },
            ]).map((tab) => (
              <TouchableOpacity
                key={tab.key}
                className={`px-3 py-1.5 rounded-[14px] ${activeTab === tab.key ? 'bg-inverseSurface' : 'bg-input'}`}
                onPress={() => setActiveTab(tab.key)}
              >
                <Text className={`text-[13px] font-semibold ${activeTab === tab.key ? 'text-inverseText' : 'text-mutedForeground'}`}>
                  {tab.label} {tab.count}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* 정렬 칩은 오른쪽으로 분리한다 — 바로 위 이동수단 탭과 둘 다 왼쪽 정렬이면 같은
              줄로 이어진 것처럼 보여 "필터"와 "정렬"이 서로 다른 컨트롤이라는 게 한눈에
              구분이 안 됐다(네이버/카카오맵도 필터는 왼쪽, 정렬은 오른쪽으로 분리). */}
          <View className="flex-row justify-end gap-2 px-4 pb-3">
            {SORT_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt.key}
                className={`px-3 py-1.5 rounded-[14px] border ${sortOption === opt.key ? 'border-personal bg-personalTint' : 'border-border'}`}
                onPress={() => { userPickedSortRef.current = true; setSortOption(opt.key); }}
              >
                <Text className={`text-xs font-semibold ${sortOption === opt.key ? 'text-personal' : 'text-mutedForeground'}`}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
            {visibleCandidates.length === 0 ? (
              <Text className="text-sm text-mutedForeground text-center leading-5 mt-10">해당 이동수단의 경로 후보가 없어요.</Text>
            ) : (
              visibleCandidates.map(({ candidate, index }) => (
                <CandidateCard
                  key={index}
                  candidate={candidate}
                  firstLegArrival={firstLegArrivalByIndex.get(index) ?? null}
                  isCurrent={isCandidateCurrent(candidate)}
                  selecting={selectingIndex === index}
                  // 전체 잠금(isReadOnly)과 별개로, 이 카드 자신의 출발 마감이 이미 지났다면
                  // 아직 다른 카드는 선택 가능한 상태여도 이 카드만 먼저 잠근다 — "현재 알림"
                  // 카드는 dimmed 판정에서 항상 예외라(CandidateCard의 dimmed=disabled&&!isCurrent)
                  // 계속 참고 가능.
                  disabled={isReadOnly || isDeadlinePassed(candidate, nowTick)}
                  onPress={() => handleSelect(index, candidate)}
                  onViewRoute={() => {
                    const altSummary = (candidate.segments ?? [])
                      .filter((s) => s.type === 'BUS' && s.alt_lines && s.alt_lines.length > 1)
                      .map((s) => s.alt_lines!.map((a) => a.name).join('/'))
                      .join(', ');
                    dlog('ROUTE_SHAPE', `[탭] "동선 보기" route_id=${candidate.route_id} transit_type=${candidate.transit_type} 대안노선=${altSummary || '없음'}`);
                    // route_id(플라스크가 물리적 경로 기준으로 매긴 식별자)로 넘긴다 — 화면이
                    // 뜨는 사이 폴링으로 목록 순서가 바뀌어도 같은 경로를 정확히 추적한다.
                    router.push({
                      pathname: '/route-map-detail',
                      params: {
                        routeId: candidate.route_id!,
                        ...(journeyId != null && { journeyId: String(journeyId) }),
                        ...(appointmentId != null && { appointmentId: String(appointmentId) }),
                        destination,
                      },
                    });
                  }}
                />
              ))
            )}
            {isReadOnly && (
              <Text className="text-[11px] text-mutedForeground text-center mt-1">이미 이동이 시작되어 대표 경로를 바꿀 수 없어요.</Text>
            )}
          </ScrollView>
        </>
      )}

      {/* 새로고침 FAB — 상세 화면(RouteMapDetailScreen)과 동일하게 화면 루트에 고정 좌표로
          얹는다. 실시간 모드로 전환된 뒤에만(firstLegs가 채워진 뒤) 노출한다. */}
      {isScreenRealtimeMode && firstLegs.length > 0 && (
        <TouchableOpacity
          className="absolute right-4 bottom-[34px] w-[50px] h-[50px] rounded-full bg-card items-center justify-center"
          style={{ zIndex: 9999, elevation: 10, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4 }}
          onPress={refreshFirstLegArrivals}
          disabled={firstLegRefreshing}
          hitSlop={8}
        >
          {firstLegRefreshing ? (
            <ActivityIndicator size="small" color={colors.secondary} />
          ) : (
            <>
              <Ionicons name="reload-outline" size={28} className="text-secondary" />
              {firstLegCountdown != null && (
                <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
                  <Text className="text-[11px] font-bold text-secondary text-center">{firstLegCountdown}</Text>
                </View>
              )}
            </>
          )}
        </TouchableOpacity>
      )}
    </SafeAreaView>
  );
}
