import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { createJourneysApi, type RouteCandidate } from '@/src/api/journeys';
import { ARRIVAL_STATUS_LABEL, timedArrivals, type ArrivalLeg } from '@/src/api/arrival';
import { useRealtimeArrival } from '@/src/hooks/useRealtimeArrival';
import { getSubwayLineColor, getSubwayLineName, BUS_SEGMENT_COLOR } from '@/src/utils/transitLineInfo';
import {
  PRIORITY_LABELS,
  NO_LINE_NAME_LABEL,
  BusTypeBadge,
  SegmentBar,
  RouteCandidatesHeader,
  formatDurationMin,
  formatArrivalClock,
  formatMinutesUntil,
  formatBoardingClock24,
  shortLineName,
} from '@/src/components/alarmManage/routeCandidateShared';
import { formatColonClock } from '@/src/utils/timeFormat';
import { useMyLocationOverlay, fitCameraToCoords, RouteEndpointMarker, StationMarker } from '@/src/components/alarmManage/routeMapShared';
import { useThemeColors, useIsDarkMode, type ThemeColors } from '@/src/hooks/useThemeColors';
import { dlog } from '@/src/utils/deviceLogger';
import { loadRouteShapeCached, routeShapeCacheKey } from '@/src/utils/routeShapeCache';
import { Feather, Ionicons, MaterialIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import {
  NaverMapPathOverlay,
  NaverMapView,
  type NaverMapViewRef,
} from '@mj-studio/react-native-naver-map';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const journeysApi = createJourneysApi();

// 대중교통 후보 카드의 "동선 보기" — 자가용(RouteDrivingMapScreen)과 달리 캐러셀 없이 이
// 후보 하나만 지도에 그린다. 도보(회색)와 노선별 승차 구간(막대바와 동일한
// 색 — SUBWAY는 공식 노선색, BUS는 유형색)을 색깔별로 나눠 그린다 — drawSegments 참고.
// SUBWAY의 환승 도보(역 구내)는 원본 ODsay 응답 자체에 좌표가 없어 앞뒤 구간을 잇는
// 직선으로 자연히 근사되지만, BUS/MIXED의 모든 도보(최초/환승/최종)는 maasRP가 실제
// 도로 기반 좌표를 이미 주므로 coord_segments로 그 경계를 받아 전부 회색 점선으로
// 그린다. TRANSIT_ROUTE_PATH_COLOR 단색 폴백은 ride_lane_legs
// 자체가 없는 구버전 캐시 등 예외 상황에만 쓰인다.
//
// 전체 화면 라우트다 — candidate는 props로 안 받고, routeId 파라미터로
// useRouteCandidatesStore 캐시에서 직접 조회한다(복잡한 객체를 라우터 params로 직렬화할
// 필요가 없어짐). RN Modal이 아니라 진짜 화면이라 GestureHandlerRootView를 따로 감쌀
// 필요가 없다(루트 GestureHandlerRootView 트리 안에 이미 있음) — 타임라인 BottomSheet는
// 그대로 유지.
//
// "검문소/알맹이" 분리 — candidate는 화면이 열려 있는 동안 폴링으로 캐시가 교체되면
// 사라질 수 있는 값이라(위 store 조회 설계의 유일한 엣지케이스), 그 분기를 본체 안에서
// 처리하면 Hook 호출 개수가 렌더마다 달라져 Rules of Hooks를 어기게 된다. 그래서 이
// 컴포넌트(검문소)는 candidate 존재 여부만 확인하고, 있을 때만 아래 RouteMapDetailContent
// (알맹이 — candidate를 필수 prop으로 받아 그 안의 모든 Hook이 항상 동일한 개수로 호출됨)를
// 렌더한다.
export default function RouteMapDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ journeyId?: string; appointmentId?: string; destination: string; routeId: string }>();
  const journeyId = params.journeyId ? Number(params.journeyId) : undefined;
  const appointmentId = params.appointmentId ? Number(params.appointmentId) : undefined;
  const destination = params.destination;
  const routeId = params.routeId;

  const storeKey = journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  const data = useRouteCandidatesStore((s) => s.getCandidates(storeKey));
  const originName = data?.originName ?? null;
  // route_id(서버가 물리적 경로 기준으로 매긴 식별자, 모든
  // 후보에 항상 채워 보냄)로 찾는다 — 화면이 뜨는 사이 폴링으로 배열 순서가 바뀌어도 같은
  // 경로를 정확히 추적한다. 목록 화면에서 "동선 보기"를 누른 그 순간엔 항상 존재했던
  // 후보지만, 화면이 뜬 사이 폴링으로 캐시가 교체돼 그 route_id가 더 이상 없을 수 있는
  // 극단적 엣지케이스는 아래 가드로 방어한다.
  const candidate = data?.candidates.find((c) => c.route_id === routeId);

  if (!candidate) {
    return (
      <SafeAreaView className="flex-1 bg-background items-center justify-center px-8" edges={['top', 'bottom']}>
        <Text className="text-sm text-mutedForeground text-center leading-5 mb-4">경로 정보를 불러올 수 없어요.</Text>
        <TouchableOpacity className="bg-inverseSurface rounded-3xl py-3 px-6" onPress={() => router.back()}>
          <Text className="text-sm font-semibold text-inverseText">뒤로 가기</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <RouteMapDetailContent
      candidate={candidate}
      destination={destination}
      originName={originName}
      onBack={() => router.back()}
    />
  );
}

function RouteMapDetailContent({ candidate, destination, originName, onBack }: { candidate: RouteCandidate; destination: string; originName: string | null; onBack: () => void }) {
  const colors = useThemeColors();
  const isDarkMode = useIsDarkMode();
  const themedStyles = getThemedStyles(colors);
  // ride_lane_legs 자체가 없는 예외 상황(구버전 캐시 등) 전용 단색 폴백(자가용 초록과 구분)
  const TRANSIT_ROUTE_PATH_COLOR = colors.secondary;
  const WALK_ROUTE_PATH_COLOR = colors.personal;
  const mapRef = useRef<NaverMapViewRef>(null);
  const { myPosition, locationOverlay } = useMyLocationOverlay();

  // SUBWAY/BUS 공통 — 승차 구간 좌표를 후보 응답에 안 실어보낸다 — 이 화면이 열릴
  // 때(=유저가 실제로 "동선 보기"를 눌렀을 때)만 온디맨드로 받아온다(서버가 후보 계산 때
  // 저장해 둔 값을 읽을 뿐 외부 호출은 없다). 응답은 요청 legs와 길이·순서가 항상 같다(실패한 leg는 null) — 색은
  // 이 응답이 아니라 같은 인덱스의
  // 요청 legs(= candidate.ride_lane_legs)의 mode/bus_type으로 결정한다.
  const [rideLegs, setRideLegs] = useState<({ line_name: string; coords: { lat: number; lng: number }[] } | null)[] | null>(null);
  const [loadingRideCoords, setLoadingRideCoords] = useState(false);
  const legs = candidate.ride_lane_legs;

  useEffect(() => {
    if (!legs || legs.length === 0) return;
    let cancelled = false;
    setLoadingRideCoords(true);
    const modes = legs.map((l) => l.mode ?? 'SUBWAY').join(',');
    dlog('ROUTE_SHAPE', `[요청] route_id=${candidate.route_id} legs=${legs.length}(${modes})`);
    const { promise, hit } = loadRouteShapeCached(
      routeShapeCacheKey(candidate.route_id, legs),
      () => journeysApi.getSubwayRouteShape(legs).then((res) => res.data?.legs ?? []),
    );
    if (hit) dlog('ROUTE_SHAPE', `[메모리 캐시 히트] route_id=${candidate.route_id}`);
    promise
      .then((result) => {
        if (!cancelled) setRideLegs(result);
        const failed = result.filter((r) => !r || r.coords.length < 2).length;
        dlog('ROUTE_SHAPE', `[응답] route_id=${candidate.route_id} 성공=${result.length - failed}/${result.length} 실패=${failed}`);
      })
      .catch((e) => {
        if (!cancelled) setRideLegs([]);
        dlog('ROUTE_SHAPE', `[실패] route_id=${candidate.route_id} 네트워크/파싱 오류 — ${e}`);
      })
      .finally(() => { if (!cancelled) setLoadingRideCoords(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.route_id]);

  // 도보 + 노선별 승차 구간을 색깔별로 나눠서 그릴 세그먼트 목록. kind로 도보/승차를
  // 구분해 렌더링 시 서로 다른 patternImage(도보=동그란 점, 승차=화살표)를 적용한다 —
  // 네이버맵 네이티브 앱의 도보 경로가 촘촘한 원형 점선인 것과 동일한 스타일
  // (NaverMapPathOverlay의 pattern 정수배열 API는 이 래퍼가 노출하지 않고, 대신
  // patternImage+patternInterval로 이미지 자체를 반복시키는 방식만 제공).
  // ride_lane_legs 자체가 없으면(구버전 캐시 등) candidate.coords 전체를 단색 화살표
  // 한 줄로 그린다.
  const drawSegments = useMemo(() => {
    const base = candidate.coords ?? [];
    if (!legs || legs.length === 0) {
      return base.length >= 2 ? [{ coords: base, color: TRANSIT_ROUTE_PATH_COLOR, kind: 'ride' as const }] : [];
    }
    const segments: { coords: { lat: number; lng: number }[]; color: string; kind: 'walk' | 'ride' }[] = [];

    const coordSegments = candidate.coord_segments;
    if (coordSegments && coordSegments.length > 0) {
      // BUS/MIXED 일반형 — coords를 coord_segments 순서대로 그대로 잘라나가며,
      // WALK는 바로 그리고 RIDE는 같은 순번의 rideLegs로 교체한다(실패/미도착 시 저밀도
      // 원본 좌표로 폴백 — 온디맨드 조회가 없거나 실패해도 그 구간만 거칠게라도 보여줌).
      let offset = 0;
      let rideIdx = 0;
      for (const seg of coordSegments) {
        const chunk = base.slice(offset, offset + seg.count);
        offset += seg.count;
        if (seg.kind === 'WALK') {
          if (chunk.length >= 2) segments.push({ coords: chunk, color: WALK_ROUTE_PATH_COLOR, kind: 'walk' });
          continue;
        }
        const requestLeg = legs[rideIdx];
        const fetched = rideLegs?.[rideIdx];
        rideIdx += 1;
        // BUS는 고정색(2026-11-07, 막대바/타임라인과 동일 — requestLeg.bus_type은 여러
        // 유형이 섞인 leg에서 어느 게 나올지 보장 없는 값이라 유형색을 그대로 쓰지 않는다).
        const color = requestLeg?.mode === 'BUS' ? BUS_SEGMENT_COLOR : getSubwayLineColor(requestLeg?.lane_id);
        const rideCoords = fetched && fetched.coords.length >= 2 ? fetched.coords : chunk;
        if (rideCoords.length >= 2) segments.push({ coords: rideCoords, color, kind: 'ride' });
      }
      return segments;
    }

    // SUBWAY 기존 방식 — 처음/마지막 도보만 구분(coord_segments가 없는 경우의 폴백).
    const headCount = candidate.walk_to_board_point_count ?? 0;
    const tailCount = candidate.walk_from_alight_point_count ?? 0;
    const walkToBoard = base.slice(0, headCount);
    const walkFromAlight = tailCount > 0 ? base.slice(base.length - tailCount) : [];
    if (walkToBoard.length >= 2) segments.push({ coords: walkToBoard, color: WALK_ROUTE_PATH_COLOR, kind: 'walk' });
    legs.forEach((requestLeg, i) => {
      const fetched = rideLegs?.[i];
      if (!fetched || fetched.coords.length < 2) return;
      const color = requestLeg.mode === 'BUS' ? BUS_SEGMENT_COLOR : getSubwayLineColor(requestLeg.lane_id);
      segments.push({ coords: fetched.coords, color, kind: 'ride' });
    });
    if (walkFromAlight.length >= 2) segments.push({ coords: walkFromAlight, color: WALK_ROUTE_PATH_COLOR, kind: 'walk' });
    return segments;
    // TRANSIT_ROUTE_PATH_COLOR/WALK_ROUTE_PATH_COLOR(colors.secondary/colors.personal)도
    // 의존성에 포함해야 한다 — 빠지면 화면이 열린 채로 다크/라이트 모드를 전환해도
    // 이미 그려둔 경로선 색이 그대로 남아(다음 rideLegs 갱신 전까지) 테마와 안 맞는다.
  }, [candidate.coords, candidate.coord_segments, candidate.walk_to_board_point_count, candidate.walk_from_alight_point_count, legs, rideLegs, TRANSIT_ROUTE_PATH_COLOR, WALK_ROUTE_PATH_COLOR]);

  // drawSegments가 바뀔 때마다(=rideLegs 도착/재계산) 실제로 몇 개의 walk/ride 구간이
  // 그려졌는지 기록 — "색은 맞는데 도보 점선이 아예 안 보인다" 같은 증상을 로그만으로
  // 구분할 수 있게 한다.
  useEffect(() => {
    const walkCount = drawSegments.filter((s) => s.kind === 'walk').length;
    const rideCount = drawSegments.filter((s) => s.kind === 'ride').length;
    dlog('ROUTE_SHAPE', `[렌더] route_id=${candidate.route_id} walk구간=${walkCount} ride구간=${rideCount} coord_segments유무=${!!candidate.coord_segments}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawSegments]);

  // 승차역/환승역 알약 마커 목록 — 최종 하차역은 제외한다(출발/도착 핀이 이미
  // 도착 지점을 표시하므로 중복). leg[0].startName(최초 승차역) + 마지막 leg를 제외한 각
  // leg의 endName(환승역)만 뽑는다 — 중간 환승역은 "leg[i].endName == leg[i+1].startName"이
  // 항상 성립하므로(같은 물리적 역), 마지막 leg만 건너뛰면 중복 없이 전부 나온다. 좌표는
  // 온디맨드로 받아온 rideLegs[i]의 첫/끝 좌표를 쓴다 — leg 자체의 좌표(candidate.ride_lane_legs)엔
  // 좌표가 없고 이름만 있다(동선 보기 온디맨드 조회 설계).
  const stationMarkers = useMemo(() => {
    if (!legs || legs.length === 0 || !rideLegs) return [];
    const markers: { lat: number; lng: number; name: string; color: string; mode: 'SUBWAY' | 'BUS' }[] = [];
    legs.forEach((leg, i) => {
      const fetched = rideLegs[i];
      if (!fetched || fetched.coords.length < 2) return;
      if (i === 0 && leg.start_name) {
        const mode = leg.mode === 'BUS' ? 'BUS' : 'SUBWAY';
        const color = mode === 'BUS' ? BUS_SEGMENT_COLOR : getSubwayLineColor(leg.lane_id);
        markers.push({ lat: fetched.coords[0].lat, lng: fetched.coords[0].lng, name: leg.start_name, color, mode });
      }
      if (i < legs.length - 1 && leg.end_name) {
        // 환승역은 방금 타고 온 노선(leg)이 아니라 "다음에 갈아탈 노선"(nextLeg) 색으로
        // 표시한다 — 7호선으로 도착해도 4호선으로 갈아타면 4호선 색이어야 함.
        const nextLeg = legs[i + 1];
        const mode = nextLeg.mode === 'BUS' ? 'BUS' : 'SUBWAY';
        const color = mode === 'BUS' ? BUS_SEGMENT_COLOR : getSubwayLineColor(nextLeg.lane_id);
        // 좌표도 색과 마찬가지로 "다음 leg"를 기준으로 삼는다 — leg i(방금 탄 구간)와
        // leg i+1(갈아탈 구간)은 각자 독립적인 leg 단위 좌표라, leg i의 끝점이
        // leg i+1이 실제로 그려지는 시작점과 다를 수 있다(색은
        // 다음 노선인데 위치는 "방금 탄 구간 끝"에 찍혀서 환승 직전처럼 보이는 문제).
        // leg i+1 좌표가 아직 없으면(온디맨드 로딩
        // 중/실패) leg i의 끝점으로 폴백한다.
        const nextFetched = rideLegs[i + 1];
        const anchor = nextFetched && nextFetched.coords.length >= 2
          ? nextFetched.coords[0]
          : fetched.coords[fetched.coords.length - 1];
        markers.push({ lat: anchor.lat, lng: anchor.lng, name: leg.end_name, color, mode });
      }
    });
    return markers;
  }, [legs, rideLegs]);

  const fullCoords = useMemo(() => drawSegments.flatMap((s) => s.coords), [drawSegments]);
  const origin = fullCoords[0];
  const destinationPoint = fullCoords[fullCoords.length - 1];
  // 캐러셀이 없어 화면 하단을 비워둘 필요가 없으므로, 자가용 지도(pivot y:0.38, 하단
  // 캐러셀 회피용)와 달리 화면 정중앙에 경로를 둔다.
  const refit = () => fitCameraToCoords(mapRef, fullCoords, { x: 0.5, y: 0.5 });

  // 온디맨드 승차 구간 좌표가 늦게 도착하면(지도 초기화 이후) 경로가 넓어지므로 다시 피팅.
  useEffect(() => {
    if (rideLegs && rideLegs.length > 0) refit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rideLegs]);

  // 실시간 도착정보 — 이 상세 화면은 탭해서 들어온 "그 카드 하나"의 SUBWAY/BUS leg
  // 전부(승차+환승역마다)를 대상으로 한다(2026-10-27 BUS 추가). 목록 화면(첫 leg만)과
  // 달리 여기선 환승 구간까지 전부 보여줘야 실제로 "지금 타러 가는 길" 안내가 된다.
  const legsForArrival = useMemo(() => (legs ?? []) as ArrivalLeg[], [legs]);
  const {
    arrivals: legArrivals,
    loading: arrivalLoading,
    secondsUntilRefresh: arrivalCountdown,
    refreshing: arrivalRefreshing,
    refresh: refreshArrivals,
  } = useRealtimeArrival(legsForArrival, '상세');

  // 목록 화면 카드 상단부(지속시간/도착시각/뱃지)와 동일 — 타임라인 맨 위에 그대로 재사용
  const priorityLabels = (candidate.priority_types ?? []).map((t) => PRIORITY_LABELS[t]).filter(Boolean);

  // 승차 전/환승/도착 도보까지 포함한 전체 타임라인 — candidate.segments(백엔드가 이미
  // 보내주는 전체 순서, 추가 API 호출 없음)를 순회해서 WALK/TRANSFER_WALK는 소요시간만
  // 보여주는 도보 행으로, SUBWAY/BUS는 기존 실시간 도착정보 행으로 렌더링한다. ride
  // 세그먼트의 등장 순서는 legsForArrival(ride_lane_legs)과 항상 1:1로 같다 — 둘 다 같은
  // 백엔드 추출 로직의 산출물이고, stationMarkers 등 기존 코드도 이미 이 순서 일치를 전제로 한다.
  // 네이버지도 참고 — "구간"이 아니라 "지점(노드)" 단위로 줄을 세운다. 각 노드는
  // 출발/승차/하차/도착 중 하나이고, 그 아래로 이어지는 선(edge)이 도보인지 승차인지에
  // 따라 선 스타일과 그 노드의 아이콘이 함께 정해진다(이 edge는 다음 노드까지 이어지는
  // 하나의 구간을 나타내므로, 그 구간 정보(도보 N분/실시간 도착 카드)도 이 노드의
  // 콘텐츠 칸에 함께 표시된다 — 점선/실선 길이와 내용이 항상 정확히 겹친다).
  type TimelineNode =
    | { kind: 'origin' }
    | { kind: 'destination' }
    | { kind: 'board'; leg: ArrivalLeg; legIndex: number }
    | { kind: 'alight'; leg: ArrivalLeg; legIndex: number };
  // 지하철 승하차 출구 — candidate.board_exit_no/alight_exit_no는 역별이 아니라
  // "맨 처음 타는 지하철"/"맨 마지막 내리는 지하철" 단 한 곳에만 붙는 값이다(RouteSummary와
  // 동일 전제, 위 참고). 그래서 중간 환승 도보에는 출구 정보가 없다.
  type TimelineExitLabel = { stationName: string; exitNo: string; preposition: '까지' | '에서' };
  type TimelineEdge =
    | { kind: 'walk'; durationMin: number; distanceMeter: number | null; exitLabel: TimelineExitLabel | null }
    | { kind: 'ride'; leg: ArrivalLeg; legIndex: number; durationMin: number };
  type TimelineRow = { node: TimelineNode; edge: TimelineEdge | null };

  const timelineRows = useMemo(() => {
    const segments = candidate.segments ?? [];
    const rows: TimelineRow[] = [{ node: { kind: 'origin' }, edge: null }];
    let rideIdx = 0;

    let firstSubwayLegIndex = -1;
    let lastSubwayLegIndex = -1;
    legsForArrival.forEach((leg, idx) => {
      if (leg.mode !== 'BUS') {
        if (firstSubwayLegIndex === -1) firstSubwayLegIndex = idx;
        lastSubwayLegIndex = idx;
      }
    });

    // 직전 지하철 하차의 출구 정보 — 바로 다음에 만드는 도보 edge에 "~에서" 라벨로 얹힌다.
    let pendingAlightExit: { stationName: string; exitNo: string } | null = null;
    const makeWalkEdge = (durationMin: number, distanceMeter: number | null = null): TimelineEdge => {
      const exitLabel: TimelineExitLabel | null = pendingAlightExit ? { ...pendingAlightExit, preposition: '에서' } : null;
      pendingAlightExit = null;
      return { kind: 'walk', durationMin, distanceMeter, exitLabel };
    };

    segments.forEach((seg) => {
      if (seg.type === 'WALK' || seg.type === 'TRANSFER_WALK') {
        rows[rows.length - 1].edge = makeWalkEdge(seg.duration_min, seg.distance_meter ?? null);
      } else if (seg.type === 'SUBWAY' || seg.type === 'BUS') {
        const leg = legsForArrival[rideIdx];
        if (leg) {
          // 도보 구간 없이 바로 승차로 이어지는 경우(환승 거리 0m 등) 직전 노드의
          // edge가 아직 비어있을 수 있다 — 0분 도보로 채워 선이 끊기지 않게 한다.
          if (!rows[rows.length - 1].edge) rows[rows.length - 1].edge = makeWalkEdge(0);
          if (rideIdx === firstSubwayLegIndex && candidate.board_exit_no) {
            const prevEdge = rows[rows.length - 1].edge;
            if (prevEdge?.kind === 'walk') {
              prevEdge.exitLabel = { stationName: leg.start_name, exitNo: candidate.board_exit_no, preposition: '까지' };
            }
          }
          rows.push({ node: { kind: 'board', leg, legIndex: rideIdx }, edge: { kind: 'ride', leg, legIndex: rideIdx, durationMin: seg.duration_min } });
          rows.push({ node: { kind: 'alight', leg, legIndex: rideIdx }, edge: null });
          if (rideIdx === lastSubwayLegIndex && candidate.alight_exit_no) {
            pendingAlightExit = { stationName: leg.end_name, exitNo: candidate.alight_exit_no };
          }
        }
        rideIdx += 1;
      }
    });
    if (!rows[rows.length - 1].edge) rows[rows.length - 1].edge = makeWalkEdge(0);
    rows.push({ node: { kind: 'destination' }, edge: null });
    return rows;
  }, [candidate.segments, candidate.board_exit_no, candidate.alight_exit_no, legsForArrival]);

  // edge 하나의 선 스타일 — 도보는 항상 회색 점선, 승차는 노선색(SUBWAY, lane_id 기반)/
  // 버스 고정색(BUS, 2026-11-07) 실선. 노드 아이콘 배경색도 이 값을 그대로 써서 아이콘-선-
  // 다음 아이콘이 끊김없이 이어진다. BUS는 막대바(segmentColor)와 동일하게 고정색 —
  // 노선 자체의 색은 아래 노선 번호 뱃지(busNumberBadge)가 그 행 단위 값으로 따로
  // 보여준다(leg 단위가 아니라 arrival_bus_lane_colors 기반, arrival.ts 참고).
  const timelineEdgeStyle = (edge: TimelineEdge | null): { dotted: boolean; color: string } =>
    edge && edge.kind === 'ride'
      ? { dotted: false, color: edge.leg.mode === 'BUS' ? BUS_SEGMENT_COLOR : getSubwayLineColor(edge.leg.lane_id) }
      : { dotted: true, color: colors.muted };

  // 아이콘 아래로 이어지는 선 — 이 노드 자신의 edge(나가는 구간) 하나가 다음 노드
  // 아이콘 자리까지 전담해서 그린다(위쪽 절반을 따로 안 둔다 — 아이콘은 항상 행 맨
  // 위에 고정이라 "들어오는 구간"은 이전 행의 이 선이 이미 끝까지 그려준다).
  const timelineLineStyle = (style: { dotted: boolean; color: string }, hidden: boolean) => [
    styles.timelineLine,
    style.dotted ? [themedStyles.timelineLineWalk, { borderLeftColor: style.color }] : { backgroundColor: style.color },
    hidden && styles.timelineLineHidden,
  ];

  const timelineNodeIcon = (node: TimelineNode, edge: TimelineEdge | null): { name: React.ComponentProps<typeof MaterialIcons>['name']; color: string } => {
    if (node.kind === 'origin') return { name: 'place', color: colors.success };
    if (node.kind === 'destination') return { name: 'flag', color: colors.destructive };
    const style = timelineEdgeStyle(edge);
    const name = edge?.kind === 'ride' ? (edge.leg.mode === 'BUS' ? 'directions-bus' : 'directions-subway') : 'directions-walk';
    return { name, color: style.color };
  };

  const timelineNodeLabel = (node: TimelineNode) => {
    switch (node.kind) {
      case 'origin': return originName ?? '출발';
      case 'destination': return destination;
      // SUBWAY만 호선명을 붙인다(2026-11-08) — 한 leg엔 노선이 하나뿐이라 lane_id가
      // 항상 정확하다(BUS처럼 대안이 섞일 일이 없음). 이름은 lane_id로 직접 매핑한다
      // (transitLineInfo.ts, 위 LineNameSpan 주석 참고). BUS는 그대로 역명만 — 유형은
      // 실시간 도착 카드의 배지가 보여준다.
      case 'board':
        return node.leg.mode === 'SUBWAY'
          ? `${getSubwayLineName(node.leg.lane_id) ?? NO_LINE_NAME_LABEL} ${node.leg.start_name} 승차`
          : `${node.leg.start_name} 승차`;
      case 'alight': return `${node.leg.end_name} 하차`;
    }
  };

  // "OO역 방면" — 승차 노드에만(SUBWAY만). RouteSummary의 directionLabel과 달리 "~행"은
  // 안 보여준다 — 실시간 도착 카드가 바로 아래 이어지는 타임라인 상세 화면이라, 같은
  // 정보를 두 번 보여주는 대신 "~행"은 실시간 카드 쪽에만 맡긴다.
  const timelineDirectionLabel = (node: TimelineNode): string | null =>
    node.kind === 'board' && node.leg.mode === 'SUBWAY' && node.leg.next_stop_name
      ? `${node.leg.next_stop_name} 방면`
      : null;

  // 정류장 ARS 번호(네이버지도 참고, 2026-11-08) — 동명 정류장이 여러 개일 때 구분하거나
  // 현장 표지판과 대조하는 보조 정보. BUS 전용(SUBWAY는 ARS 개념 자체가 없어 항상
  // null) — stops[0]이 승차 지점, stops 마지막이 하차 지점이라 kind별로 그대로 꺼낸다.
  const timelineArsId = (node: TimelineNode): string | null => {
    if (node.kind !== 'board' && node.kind !== 'alight') return null;
    const stops = node.leg.stops;
    if (!stops || stops.length === 0) return null;
    const stop = node.kind === 'board' ? stops[0] : stops[stops.length - 1];
    return stop.ars_id ?? null;
  };

  // "빠른환승: N-M" — 승차 노드에만(SUBWAY만). 환승 관련 구간에만 실제로 채워지고
  // 최종 하차 구간은 항상 없음(네이버지도 참고, "빠른하차"는 ODsay가 못 줘서 제외).
  const timelineFastTransferLabel = (node: TimelineNode): string | null =>
    node.kind === 'board' && node.leg.mode === 'SUBWAY' && node.leg.fast_transfer
      ? `빠른환승: ${node.leg.fast_transfer}`
      : null;

  // 네이버지도 참고 — "N개 정류장/역 이동" 펼치기 토글 상태. legIndex 단위(ride_lane_legs와
  // 동일 인덱스)로 관리한다.
  const [expandedLegs, setExpandedLegs] = useState<Set<number>>(new Set());
  const toggleStopsExpanded = (legIndex: number) => {
    setExpandedLegs((prev) => {
      const next = new Set(prev);
      if (next.has(legIndex)) next.delete(legIndex); else next.add(legIndex);
      return next;
    });
  };

  // edge(= 다음 노드까지 이어지는 구간) 내용 — 도보는 소요시간 한 줄, 승차는 기존
  // 실시간 도착정보 카드를 그대로 재사용한다.
  const renderTimelineEdgeContent = (edge: TimelineEdge | null) => {
    if (!edge) return null;
    if (edge.kind === 'walk') {
      // 걷는 구간이 없으면 출구 문구도 숨긴다 — "N번 출구까지"만 남으면 문장이 끊겨 보인다.
      if (edge.durationMin <= 0) return null;
      const exit = edge.exitLabel;
      // distance_meter는 maasRP 기반 도보에만 있다(시간표 기반 지하철 단독 후보는 거리
      // 소스가 없어 null) — 없으면 네이버처럼 거리 없이 분만 보여준다.
      const walkText = edge.distanceMeter != null
        ? `도보 ${edge.distanceMeter}m · ${edge.durationMin}분`
        : `도보 ${edge.durationMin}분`;
      return (
        <Text className="text-xs text-mutedForeground font-semibold">
          {exit && (
            <>
              {exit.stationName} <Text className="text-exitHighlight font-extrabold">{exit.exitNo}</Text>번 출구{exit.preposition}{'\n'}
            </>
          )}
          {walkText}
        </Text>
      );
    }
    const arr = legArrivals[edge.legIndex];
    const firstTimed = arr ? timedArrivals(arr)[0] : undefined;
    return (
      <>
        {firstTimed && (
          <View className={`rounded-lg px-1.5 py-0.5 ${firstTimed.status === 'STATIC' ? 'bg-staticTint' : 'bg-realtimeTint'}`}>
            <Text className="text-[10px] font-bold text-foreground">{firstTimed.status === 'STATIC' ? '시간표' : '실시간'}</Text>
          </View>
        )}
        {arr && arr.arrivals.length > 0 ? (
          // 네이버지도 참고 — 가로 가운뎃점 나열 대신 역마다 한 줄(절대 시각 + 상대
          // 분)씩 세로로 쌓는다. 카드 배경으로 묶어 "다음 몇 대"가 한눈에 들어오게.
          // 시각이 없는 칸(출발대기·회차대기·운행 종료)은 분 대신 그 상태를 같은 줄에 보여준다.
          <View className="bg-input rounded-xl px-3.5 py-1">
            {arr.arrivals.slice(0, 2).map((slot, ti, arrSlice) => {
              const t = slot.arrival_time;
              const dest = slot.destination;
              const stops = slot.stops_remaining;
              // 행마다 노선이 다를 수 있다(742/752/040처럼 대체 가능한 노선을 도착시각순으로
              // 병합해서 보여주므로, leg 대표값(line_name/bus_type/bus_lane_color)이 아니라
              // 그 행 고유의 값을 써야 한다 — 대체 노선이 서로 다른 유형(간선/지선 등)이면
              // leg 대표값으로는 라벨/색이 틀어진다(2026-11-08, 실제 지적받은 버그).
              const rowBusNo = slot.line_name;
              const rowBusType = slot.bus_type;
              const rowBusLaneColor = slot.bus_lane_color;
              return (
                <View key={ti} className={`flex-row items-center justify-between py-2 border-b border-border ${ti === arrSlice.length - 1 ? 'border-b-0' : ''}`}>
                  {/* 네이버지도 참고(2026-11-06) — "급한 정도"를 나타내는 정보(노선번호/N분/
                      정류장)는 왼쪽에 몰아서 한눈에 스캔되게 하고, 절대 시각/행선지처럼
                      부가적인 정보만 오른쪽에 둔다. */}
                  <View className="shrink flex-row items-center gap-2">
                    {edge.leg.mode === 'BUS' && rowBusNo ? (
                      <>
                        <BusTypeBadge busType={rowBusType} busLaneColor={rowBusLaneColor} />
                        <Text className="shrink text-[13px] font-extrabold text-foreground" numberOfLines={1} ellipsizeMode="tail">{shortLineName(rowBusNo)}</Text>
                      </>
                    ) : null}
                    {t ? (
                      <Text className="text-sm font-bold text-destructive">{formatMinutesUntil(t)}</Text>
                    ) : (
                      <Text className="text-sm font-bold text-foreground">{ARRIVAL_STATUS_LABEL[slot.status] ?? ''}</Text>
                    )}
                    {/* GBIS/TAGO/서울 도착정보 API에 이미 포함된 필드(locationNo/arrprevstationcnt/arrmsg)를
                        그대로 가져온 값 — 버스 전용, 지하철은 항상 null(bus_realtime_arrival.py 참고). */}
                    {t && slot.status === 'LEFT_DEPOT' && <Text className="text-[13px] font-medium text-foreground"> {ARRIVAL_STATUS_LABEL.LEFT_DEPOT}</Text>}
                    {stops != null && <Text className="text-[13px] font-medium text-foreground"> {stops}정류장</Text>}
                    {dest && <Text className="text-[13px] font-medium text-foreground"> {dest}행</Text>}
                  </View>
                  {t && <Text className="shrink-0 pl-2 text-[15px] font-bold text-foreground">{formatBoardingClock24(t)}</Text>}
                </View>
              );
            })}
          </View>
        ) : arrivalLoading ? (
          // 최초 응답이 오기 전엔 legArrivals가 빈 배열이라 arr가 전부 undefined다 —
          // 이 구분 없이는 응답 대기 중에도 아래 문구들이 잘못 한 번 깜빡인다.
          <ActivityIndicator size="small" color={colors.muted} />
        ) : (
          // leg 자체가 null — 조회 자체가 실패한 경우(노선/정류장 매칭 불가, 소스 API
          // 장애 등). "운행 종료"로 단정하지 않는다 — 실제로 운행 중인데 우리 쪽 조회
          // 문제로 null이 온 사례가 있었다(2026-10-28, 서울 버스 순환 노선 ord 캐시 버그).
          <View className="bg-input rounded-xl px-3.5 py-3">
            <Text className="text-sm font-bold text-muted">실시간 정보 없음</Text>
          </View>
        )}
        {/* 네이버지도 참고 — "N개 정류장/역 이동 · M분". stops가 승차/하차 2개뿐이어도(바로
            다음 정류장/역으로 직행) 라벨 자체는 보여준다(예: "1개 역 이동") — stops가
            있다는 것 자체가 정차역 데이터가 있다는 뜻이고, 2개뿐인 건 "중간 정차역이 0개"라는
            유효한 정보다. 펼치기(화살표)는 실제로 보여줄 중간역이 있을 때만(length > 2) 단다. */}
        {edge.leg.stops && edge.leg.stops.length >= 2 && (
          edge.leg.stops.length > 2 ? (
            <TouchableOpacity
              className="flex-row items-center gap-1 mt-1"
              onPress={() => toggleStopsExpanded(edge.legIndex)}
              hitSlop={6}
            >
              <Text className="text-xs text-mutedForeground font-semibold">
                {edge.leg.stops.length - 1}개 {edge.leg.mode === 'BUS' ? '정류장' : '역'} 이동 · {edge.durationMin}분
              </Text>
              <Feather name={expandedLegs.has(edge.legIndex) ? 'chevron-up' : 'chevron-down'} size={14} className="text-mutedForeground" />
            </TouchableOpacity>
          ) : (
            <View className="flex-row items-center gap-1 mt-1">
              <Text className="text-xs text-mutedForeground font-semibold">
                {edge.leg.stops.length - 1}개 {edge.leg.mode === 'BUS' ? '정류장' : '역'} 이동 · {edge.durationMin}분
              </Text>
            </View>
          )
        )}
      </>
    );
  };

  // 네이버지도 참고 — 3단계 스냅포인트. 0(머리만, 텍스트/FAB 없음) → 1(50%, 텍스트+FAB) →
  // 2(90%, 텍스트+FAB). 끝까지 내리면(enablePanDownToClose) index가 -1이 되어 시트 자체가
  // 사라진다 — 콘텐츠/FAB 렌더링 조건(sheetIndex > 0 / sheetIndex !== -1)에 그대로 반영한다.
  const sheetRef = useRef<BottomSheet>(null);
  // 기본 진입 높이는 1(50%) — 0(머리만)으로 열면 유저가 매번 직접 끌어올려야 해서 불편하다는 피드백.
  const [sheetIndex, setSheetIndex] = useState(1);
  const sheetSnapPoints = useMemo(() => ['6%', '50%', '90%'], []);

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'bottom']}>
      <RouteCandidatesHeader onBack={onBack} destination={destination} />
      <View className="flex-1">
        <NaverMapView ref={mapRef} style={{ flex: 1 }} isShowZoomControls={false} isNightModeEnabled={isDarkMode} locationOverlay={locationOverlay} onInitialized={refit}>
          {drawSegments.map((seg, i) => (
            <NaverMapPathOverlay
              key={i}
              coords={seg.coords.map((c) => ({ latitude: c.lat, longitude: c.lng }))}
              // 도보 구간은 바탕 실선을 투명 처리하고 동그란 점 이미지만 촘촘한 간격으로
              // 반복시켜, 네이버맵 네이티브 앱의 도보 경로(원형 점선)와 동일한 느낌을 낸다.
              // patternImage는 (patternInterval x width) 크기 사각형에 맞춰 늘어나므로
              // (화살표는 원래 길쭉해서 안 티났지만 점은 폭(6)과 간격(22)이 달라
              // 타원으로 찌그러짐), 정원으로 보이려면 width를
              // patternInterval과 같게 맞춰야 한다.
              color={seg.kind === 'walk' ? 'transparent' : seg.color}
              width={seg.kind === 'walk' ? 18 : 6}
              zIndex={10}
              patternImage={
                seg.kind === 'walk'
                  ? require('../../../assets/images/route_walk_dot.png')
                  : require('../../../assets/images/route_arrow.png')
              }
              patternInterval={seg.kind === 'walk' ? 26 : 60}
            />
          ))}
          {stationMarkers.map((m, i) => (
            <StationMarker key={`${m.name}-${i}`} latitude={m.lat} longitude={m.lng} name={m.name} color={m.color} mode={m.mode} colors={colors} />
          ))}
          {origin && <RouteEndpointMarker latitude={origin.lat} longitude={origin.lng} label="출발" symbol="green" colors={colors} />}
          {destinationPoint && (
            <RouteEndpointMarker latitude={destinationPoint.lat} longitude={destinationPoint.lng} label="도착" symbol="red" colors={colors} />
          )}
        </NaverMapView>

        {loadingRideCoords && (
          <View className="absolute top-4 left-4 flex-row items-center gap-1.5 bg-card rounded-2xl px-3 py-2" style={{ shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3 }}>
            <ActivityIndicator size="small" color={colors.secondary} />
            <Text className="text-xs font-semibold text-mutedForeground">실제 경로 불러오는 중...</Text>
          </View>
        )}

        <View className="absolute top-4 right-4 gap-2.5">
          <TouchableOpacity
            className="w-10 h-10 rounded-full items-center justify-center bg-card"
            style={{ shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3 }}
            disabled={!myPosition}
            onPress={() => {
              if (!myPosition) return;
              mapRef.current?.animateCameraTo({ latitude: myPosition.latitude, longitude: myPosition.longitude, zoom: 17 });
            }}
          >
            <Feather name="crosshair" size={18} className={myPosition ? 'text-foreground' : 'text-muted'} />
          </TouchableOpacity>
          <TouchableOpacity className="w-10 h-10 rounded-full items-center justify-center bg-card" style={{ shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3 }} onPress={refit}>
            <Feather name="maximize" size={18} className="text-foreground" />
          </TouchableOpacity>
        </View>

        {/* 실시간 도착정보 바텀시트(네이버지도 참고) — 승차+환승역마다 한 줄씩.
            enablePanDownToClose는 일부러 안 쓴다 — 끝까지 내리면 index가 -1(완전히
            unmount)이 되어 그 자리를 가로챌 게 없어져 안드로이드 시스템 제스처(홈/뒤로가기)로
            새는 사고가 실제로 있었다. '6%'를 바닥으로 고정해 핸들은 항상 남아있고, 언제든
            다시 끌어올릴 수 있다(네이버지도도 1단계에서 핸들 자체는 안 사라짐). 화면이
            RN Modal이 아니라 진짜 Expo Router 라우트가 되면서 루트 GestureHandlerRootView
            트리 안에 이미 있으므로, 예전처럼 이 BottomSheet를 위해 GestureHandlerRootView를
            한 번 더 감쌀 필요가 없다. */}
        {legsForArrival.length > 0 && (
          <BottomSheet
            ref={sheetRef}
            index={1}
            snapPoints={sheetSnapPoints}
            onChange={setSheetIndex}
            enableDynamicSizing={false}
            handleIndicatorStyle={themedStyles.sheetIndicator}
            backgroundStyle={themedStyles.sheetBackground}
          >
            {/* 1단계(머리만)에서는 네이버지도처럼 텍스트가 아예 없다 — sheetIndex > 0일 때만 렌더. */}
            {sheetIndex > 0 && (
              <BottomSheetScrollView contentContainerStyle={styles.sheetContent} showsVerticalScrollIndicator={false}>
                {/* 목록 화면 카드 상단부 그대로 재현 — 어느 경로를 보고 있는지 스크롤 중에도 기억하기 쉽게 */}
                <View className="bg-input rounded-2xl px-4 py-3.5 mb-3">
                  <View className="flex-row items-center justify-between mb-2.5">
                    <View className="flex-row items-baseline shrink">
                      <Text className="text-[15px] font-bold text-foreground">{formatDurationMin(candidate.duration_sec)}</Text>
                      <Text className="text-xs text-muted mx-1.5">|</Text>
                      <Text className="text-[13px] font-semibold text-mutedForeground">{formatArrivalClock(candidate.arrival_time)}</Text>
                    </View>
                    <View className="flex-row items-center gap-1.5">
                      {priorityLabels.map((label) => (
                        <View key={label} className="bg-border rounded-[10px] px-2 py-[3px]">
                          <Text className="text-[11px] font-semibold text-mutedForeground">{label}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                  <View className="flex-row items-center gap-1 mb-2.5 flex-wrap">
                    <Text className="text-xs text-mutedForeground font-medium">준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
                    {candidate.departure_deadline && (
                      <>
                        <Feather name="arrow-right" size={10} className="text-muted" />
                        <Text className="text-xs text-mutedForeground font-medium text-destructive font-bold">출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
                      </>
                    )}
                  </View>
                  <SegmentBar segments={candidate.segments ?? []} colors={colors} />
                </View>

                {timelineRows.flatMap((row, i) => {
                  // 마지막 행(도착)만 아래로 이어질 선이 없다 — 카드 밖으로 선이 삐져나가지 않게 투명 처리.
                  const isLast = i === timelineRows.length - 1;
                  const line = timelineLineStyle(timelineEdgeStyle(row.edge), isLast);
                  const icon = timelineNodeIcon(row.node, row.edge);
                  const edgeContent = renderTimelineEdgeContent(row.edge);
                  const directionLabel = timelineDirectionLabel(row.node);
                  const fastTransferLabel = timelineFastTransferLabel(row.node);
                  const arsId = timelineArsId(row.node);
                  const mainRow = (
                    <View key={i} className="flex-row">
                      <View className="w-6 items-center">
                        <View className="w-[22px] h-[22px] rounded-full items-center justify-center" style={{ backgroundColor: icon.color }}>
                          <MaterialIcons name={icon.name} size={12} className="text-inverseText" />
                        </View>
                        <View style={line} />
                      </View>
                      <View className="flex-1 pl-2.5 mb-[18px]">
                        <Text className="text-sm leading-[22px] font-bold text-foreground">{timelineNodeLabel(row.node)}</Text>
                        {arsId && <Text className="text-[11px] text-mutedForeground mt-px">{arsId}</Text>}
                        {directionLabel && <Text className="text-xs text-mutedForeground mt-0.5">{directionLabel}</Text>}
                        {fastTransferLabel && <Text className="text-xs text-mutedForeground mt-0.5">{fastTransferLabel}</Text>}
                        {edgeContent && <View className="mt-1.5 gap-1">{edgeContent}</View>}
                      </View>
                    </View>
                  );
                  // 펼쳐진 ride edge면 board 행 바로 아래에 중간 정류장/역을 점으로 나열한다
                  // (네이버지도 참고) — 승차/하차역은 이미 각자 행으로 표시 중이라 양끝 제외.
                  // 선은 ride edge와 동일한 색으로 끊김없이 이어서 alight 행 아이콘까지 연결한다.
                  if (row.edge?.kind === 'ride' && expandedLegs.has(row.edge.legIndex) && row.edge.leg.stops) {
                    const rideStyle = timelineEdgeStyle(row.edge);
                    const stopRows = row.edge.leg.stops.slice(1, -1).map((stop, si) => (
                      <View key={`${i}-stop-${si}`} className="flex-row">
                        <View className="w-6 items-center">
                          {/* 선을 이 행의 전체 높이(0~bottom)에 걸쳐 절대좌표로 한 번에 그려서,
                              점의 위치와 무관하게 항상 이어지게 한다 — 점을 텍스트 중앙에 맞추려고
                              박스 안에서 가운데 정렬하면(점 앞뒤로 생기는 여백) 그 여백만큼 선이
                              끊겨 보이던 문제를 없앤다(네이버지도 참고, 점이 선 안에 파묻힌 모양). */}
                          <View className="absolute top-0 bottom-0 self-center" style={timelineLineStyle(rideStyle, false)} />
                          <View className="h-[18px] items-center justify-center">
                            <View className="w-[5px] h-[5px] rounded-[2.5px] bg-mutedForeground" />
                          </View>
                        </View>
                        <View className="flex-1 pl-2.5 pb-4">
                          <Text className="text-[13px] leading-[18px] text-foreground font-medium">{stop.name}</Text>
                        </View>
                      </View>
                    ));
                    return [mainRow, ...stopRows];
                  }
                  return [mainRow];
                })}
              </BottomSheetScrollView>
            )}
          </BottomSheet>
        )}

        {/* 새로고침 FAB — BottomSheet/BottomSheetFooter 내부 계산을 전부 걷어내고, 목록
            화면(RouteCandidatesListScreen)과 똑같이 화면 루트에 고정 좌표로 얹는다. 시트
            높이에 맞춰 위치를 쫓아가게 하려던 이전 시도들(퍼센트 계산, BottomSheetFooter)이
            전부 드래그 중 간헐적 재계산 때문에 버튼이 떨리는 원인이었다 — 아예 시트와 무관한
            고정 좌표로 두면 그 결합 자체가 없어져 떨릴 이유가 없다. */}
        {legsForArrival.length > 0 && sheetIndex > 0 && (
          <TouchableOpacity
            className="absolute right-4 bottom-[34px] w-[50px] h-[50px] rounded-full bg-card items-center justify-center"
            style={{ zIndex: 9999, elevation: 10, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4 }}
            onPress={refreshArrivals}
            disabled={arrivalRefreshing}
            hitSlop={8}
          >
            {arrivalRefreshing ? (
              <ActivityIndicator size="small" color={colors.secondary} />
            ) : (
              <>
                <Ionicons name="reload-outline" size={28} className="text-secondary" />
                {arrivalCountdown != null && (
                  <View className="absolute inset-0 items-center justify-center" pointerEvents="none">
                    <Text className="text-[11px] font-bold text-secondary text-center">{arrivalCountdown}</Text>
                  </View>
                )}
              </>
            )}
          </TouchableOpacity>
        )}
      </View>
    </SafeAreaView>
  );
}

// contentContainerStyle 등 className을 지원하지 않는 서드파티(@gorhom/bottom-sheet) 전용
// prop인데 색과 무관한 것들만 정적으로 남긴다(2026-11-12, NativeWind 전환).
const styles = StyleSheet.create({
  timelineLine: { width: 2, flexGrow: 1 },
  timelineLineHidden: { opacity: 0 }, // 마지막 행(도착)은 아래로 이어질 선이 없음
  sheetContent: { paddingHorizontal: 20, paddingBottom: 24 },
});

// 위 styles와 달리 색을 쓰는 3개(timelineLineStyle() 헬퍼, BottomSheet indicator/background
// prop) — 라이트/다크에 따라 달라져야 해서 함수로 두고 호출부가 자기 colors로 호출.
function getThemedStyles(colors: ThemeColors) {
  return StyleSheet.create({
    timelineLineWalk: { width: 0, borderLeftWidth: 2, borderStyle: 'dotted', borderLeftColor: colors.muted },
    sheetIndicator: { backgroundColor: colors.muted, width: 36 },
    sheetBackground: { backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  });
}
