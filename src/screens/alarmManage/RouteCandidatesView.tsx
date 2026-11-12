import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { createJourneysApi, type RouteCandidate, type RouteSegment } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { type TransitPriorityType } from '@/src/api/members';
import { alarmService } from '@/src/services/alarmService';
import { emitAlarmLocationUpdate, subscribeAlarmLocationUpdate, subscribeSecondAlarmDelivered } from '@/src/services/alarmEvents';
import { getSubwayLineColor, getSubwayLineName, getBusTypeLabel, BUS_SEGMENT_COLOR } from '@/src/utils/transitLineInfo';
import { colors } from '@/src/config/theme';
import { useRealtimeArrival } from '@/src/hooks/useRealtimeArrival';
import type { ArrivalLeg, LegArrival } from '@/src/api/arrival';
import { dlog } from '@/src/utils/deviceLogger';
import { handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { Feather, Ionicons, MaterialIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import {
  NaverMapMarkerOverlay,
  NaverMapPathOverlay,
  NaverMapView,
  type NaverMapViewRef,
} from '@mj-studio/react-native-naver-map';
import { FlatList, GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

// 목록 화면 실시간 도착정보 전환 기준(네이버지도 "1시간 이내 출발" 실측값과 동일,
// docs/planning/realtime-departure-alarm-adjustment.md 참고).
const REALTIME_WINDOW_MS = 60 * 60 * 1000;

const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();

// 정렬 옵션 — GoNow TransitPriorityType 3종과 1:1 대응(대중교통 전용, 네이버 지도의
// "최적경로순"/"빠른도착순"은 도입 안 함). 자가용은 옵션이 3개 고정 카드라
// 정렬 개념 자체가 없다(RouteCandidatesView 본문의 isDriving 분기 참고).
// 플라스크 candidate_sort_key()(transit_route.py)와 동일한 5단계 결정론적 비교를
// 프론트에서 그대로 재현한다 — 선택한 축이 1순위, 나머지 두 축은 기본 순서(시간→환승→도보)
// 유지, 4순위 첫 역/정류장까지 도보시간, 5순위 route_id(물리적 경로 고유 식별자). 정렬에
// 필요한 값이 이미 candidate JSON에 다 있어서 서버 재호출 없이 클라이언트에서 바로 재정렬한다.
const SORT_OPTIONS: { key: TransitPriorityType; label: string }[] = [
  { key: 'MIN_TIME', label: '최단시간순' },
  { key: 'MIN_TRANSFER', label: '최소환승순' },
  { key: 'MIN_WALK', label: '최소도보순' },
];

// 여기 들어가는 키는 전부 숫자 필드여야 compareCandidates()의 뺄셈 비교가 성립한다 —
// keyof RouteCandidate 전체가 아니라 숫자 필드로만 타입을 좁혀서, 문자열 필드를 실수로
// 넣으면 컴파일 타임에 막히게 한다(런타임 NaN 비교로 새는 걸 방지).
type NumericCandidateField = 'duration_sec' | 'transfer_count' | 'total_walk_time';
const SORT_METRIC_ORDER: Record<TransitPriorityType, NumericCandidateField[]> = {
  MIN_TIME: ['duration_sec', 'transfer_count', 'total_walk_time'],
  MIN_TRANSFER: ['transfer_count', 'duration_sec', 'total_walk_time'],
  MIN_WALK: ['total_walk_time', 'duration_sec', 'transfer_count'],
};

// 후보 알림 카드 — SUBWAY/BUS/MIXED 혼합 풀에서 후보가 옴. 카드를 탭하면 이미 계산되어
// 있던 그 후보의 departure_alarm_time만 journeysApi.selectPriority()로 서버에 보내
// Journey.departureAlarmTime을 갱신한다 — 플라스크 재호출/재폴링 없음(READY 상태에서만
// 허용, 아래 handleSelect 참고). 이 선택은 "이번엔 이걸 타겠다"는 1회성 의사표시일 뿐이라
// 다음 실제 재계산(GPS 갱신)에는 전혀 영향을 주지 않는다 — 항상 회원 전역 설정 기준으로
// 대표가 다시 뽑힌다.
// 실제로 채택된(대표) 카드에만 "현재 알림" 배지 + 굵은 파란 테두리를 주고, [최단시간]/
// [최소환승] 태그는 "왜 이 카드가 존재하는지"를 알려주는 순수 정보성 표시라 모든 카드에 유지한다.

function formatDurationMin(durationSec: number): string {
  const min = Math.round(durationSec / 60);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

// 자정(0시)만 12 대신 0으로 표기 — 정오(12시)는 그대로 12.
function formatColonClock(isoString: string): string {
  const d = new Date(isoString);
  const h = d.getHours();
  const period = h < 12 ? '오전' : '오후';
  const displayHour = h === 0 ? 0 : h > 12 ? h - 12 : h;
  return `${period} ${displayHour}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 오늘보다 늦은 달력 날짜면 "다음날" 표기 — 자정을 넘겨 재계산되면 자연히 사라진다.
function isNextCalendarDay(isoString: string): boolean {
  const target = new Date(isoString);
  const now = new Date();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return startOfTarget > startOfNow;
}

function formatArrivalClock(isoString: string): string {
  const prefix = isNextCalendarDay(isoString) ? '다음날 ' : '';
  return `${prefix}${formatColonClock(isoString)} 도착`;
}

// 자가용은 arrival_time이 항상 목표시각 그대로라(leave_by_at을 그 시각에서 역산하므로)
// "도착" 표시가 정보 가치가 없다 — 네이버/카카오맵도 자가용 모드에선 도착 예정 대신
// 거리를 보여준다. 소수점 1자리, km 미만은 반올림(예: 850m → "1km"는 부자연스러우니
// 1km 미만은 그대로 소수점 표기).
function formatDistanceKm(meters: number): string {
  return `${(meters / 1000).toFixed(1)}km`;
}

// 실시간 도착정보 카운트다운 표기 — 백엔드가 절대 시각을 주면 프론트가 매초 로컬에서
// 깎아 보여준다(서버 재호출 없이, useRealtimeArrival의 15초 재동기화와는 별개 틱).
function formatMinutesUntil(isoString: string): string {
  // 내림만 쓴다 — 화면에 뜨는 숫자가 실제 남은 시간보다 많아 보이면 지각 위험이 커진다
  // (반올림/올림은 실제보다 최대 29초~59초까지 과대평가될 수 있음). 1분 미만은 내림하면
  // "0분"이 되어 헷갈리므로("이미 갔다는 건가?") 숫자 대신 "곧 도착" 문구로 대체한다.
  const diffSec = Math.round((new Date(isoString).getTime() - Date.now()) / 1000);
  if (diffSec < 60) return '곧 도착';
  const min = Math.floor(diffSec / 60);
  return `${min}분`;
}

function formatWon(amount: number): string {
  return `${amount.toLocaleString('ko-KR')}원`;
}

function formatBoardingClock24(isoString: string): string {
  const d = new Date(isoString);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const PRIORITY_LABELS: Record<string, string> = {
  MIN_TIME: '최단시간',
  MIN_TRANSFER: '최소환승',
  MIN_WALK: '최소도보',
  RECOMMEND: '추천',
  MIN_TOLL: '무료우선',
};

// 구간 하나의 막대 색 — SUBWAY는 노선 공식색(한 leg엔 노선이 하나뿐이라 식별자로서 정확함),
// BUS는 고정 중립색(카카오맵 방식, 2026-11-07 — 한 leg에 유형이 다른 대안 노선이 여러 개
// 섞일 수 있어서(alt_lines), 그 중 하나를 "대표 유형색"으로 뽑아 칠하면 실제로는 안 그런데
// 이 구간이 그 유형 하나뿐인 것처럼 잘못된 인상을 줄 위험이 있다 — 정확한 유형별 색은 막대
// 아래 노선 목록(BusLineRows/LineNameSpan)에서 노선마다 따로 보여준다). DRIVING은 고정 색
// (자가용은 노선 개념이 없어 항상 구간 1개뿐이라 매핑표가 필요 없음), 도보 계열은 중립 회색.
function segmentColor(seg: RouteSegment): string {
  if (seg.type === 'SUBWAY') return getSubwayLineColor(seg.lane_id);
  if (seg.type === 'BUS') return BUS_SEGMENT_COLOR;
  if (seg.type === 'DRIVING') return colors.driving;
  return colors.muted;
}

// 점선 밀도(px) — 세그먼트 실측 폭을 이 값으로 나눠 점 개수를 정하므로, 막대가 길어지면
// 점도 자동으로 늘어난다. RN의 borderStyle:'dashed'는 실기기(안드로이드)에서 한쪽 변만
// 있을 때 실선으로 그려지는 문제가 있어 직접 점을 그리는 방식으로 바꿨다.
const DASH_UNIT_PX = 8;

// 색상만으로는 버스/지하철이 안 구별돼서(둘 다 진한 색 막대) 질감을 얹는다 — 지하철은
// 위아래 실선(레일), 버스는 위아래 점선(차선).
function SegmentTexture({ type, width }: { type: RouteSegment['type']; width: number }) {
  if (type === 'SUBWAY') {
    return (
      <>
        <View style={[styles.segmentAccentLine, { top: 3 }]} pointerEvents="none" />
        <View style={[styles.segmentAccentLine, { bottom: 3 }]} pointerEvents="none" />
      </>
    );
  }
  if (type === 'BUS') {
    if (width <= 0) return null;
    const dashCount = Math.max(2, Math.round(width / DASH_UNIT_PX));
    const dashes = Array.from({ length: dashCount }, (_, i) => i);
    return (
      <>
        <View style={[styles.segmentDashRow, { top: 3 }]} pointerEvents="none">
          {dashes.map((i) => <View key={i} style={styles.segmentDash} />)}
        </View>
        <View style={[styles.segmentDashRow, { bottom: 3 }]} pointerEvents="none">
          {dashes.map((i) => <View key={i} style={styles.segmentDash} />)}
        </View>
      </>
    );
  }
  return null;
}

// 구간 하나 — 실측 폭(onLayout)을 알아야 점선 개수를 정할 수 있어 세그먼트별로 상태를 갖는다.
function SegmentBarItem({ seg }: { seg: RouteSegment }) {
  const [width, setWidth] = useState(0);
  const isRide = seg.type === 'SUBWAY' || seg.type === 'BUS' || seg.type === 'DRIVING';
  const bg = segmentColor(seg);
  const textColor = isRide ? colors.inverseText : colors.mutedForeground;
  const isZero = seg.duration_min <= 0;
  const labelMinWidth = isZero ? 14 : 20 + String(seg.duration_min).length * 8;
  return (
    <View
      style={[
        styles.segment,
        { flex: Math.max(seg.duration_min, 0.5), minWidth: labelMinWidth, backgroundColor: bg },
      ]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <SegmentTexture type={seg.type} width={width} />
      <Text style={[styles.segmentText, { color: textColor }]} numberOfLines={1}>
        {isZero ? '−' : `${seg.duration_min}분`}
      </Text>
    </View>
  );
}

// 구간별 진행 막대바 — 도보/지하철/버스/환승도보 비율대로 폭을 나누고 구간마다 소요시간 숫자를
// 표기한다(노선/역 정보는 아래 RouteSummary가 텍스트로 보여주므로 막대는 "비율 + 시간"만).
// 순수 비율(flex)만으로 폭을 정하면 짧은 구간은 라벨("7분")이 잘려 "7.." 처럼 보이거나 아예
// 안 보일 정도로 좁아진다 — 라벨이 온전히 들어갈 최소폭(minWidth)을
// 자릿수 기준으로 먼저 확보하고, 남는 공간만 duration_min 비율대로 나눠서 텍스트 가독성을
// 비율 정확도보다 우선한다. Yoga가 minWidth를 floor로 두고 나머지를 flexGrow로 재분배해준다.
// 0분 구간(내리자마자 바로 타는 즉시 환승 등)도 자리를 명시해줘야 유저가 "이 구간은 왜
// 경계가 없지?"라고 헷갈리지 않는다 — minWidth로 라벨 자리를 확보해 얇은 구분선으로 남기되,
// "0분"이라는 어색한 표기 대신 대시(−)로 표시한다.
function SegmentBar({ segments }: { segments: RouteSegment[] }) {
  return (
    <View style={styles.segmentBar}>
      {segments.map((seg, i) => <SegmentBarItem key={i} seg={seg} />)}
    </View>
  );
}

// 노선명이 비어있을 때 보여줄 문구 — 목표 시각이 확정된 여정에서 그 구간의
// 유일한 버스 lane이 특수/한정 운행으로 제외되고 대체 lane이 없으면(bus_schedule.py
// _select_best_lane이 None 반환) segments[i].line_name이 빈 문자열로 온다. 백엔드는 이
// 구간을 버퍼 0으로 관대히 흡수해 후보 자체는 살려두는 기존 정책이라(안전한 쪽 근사),
// 프론트는 빈 텍스트로 어색하게 보이지 않도록 이 문구로 대체한다.
const NO_LINE_NAME_LABEL = '노선 미상';

// 왼쪽 로고 아이콘(2026-11-08, 카카오맵 방식 색상 통일에 맞춰 "색깔 점" 대신 교체) —
// SUBWAY/BUS 아이콘 하나로, 배경색은 segmentColor()와 동일(SUBWAY=노선색, BUS=고정색).
function RouteNodeIcon({ segment }: { segment: RouteSegment }) {
  const name = segment.type === 'BUS' ? 'directions-bus' : 'directions-subway';
  return (
    <View style={[styles.routeSummaryIconCircle, { backgroundColor: segmentColor(segment) }]}>
      <MaterialIcons name={name} size={10} color={colors.inverseText} />
    </View>
  );
}

// 세그먼트의 노선명 부분 — SUBWAY 전용이다(2026-11-08 — BUS는 로고 옆에 더 이상 노선명을
// 안 붙이고, 아래 BusLineRows가 별도 줄에 배지+번호로 보여준다. 이 함수는 호출부가 이미
// segment.type !== 'BUS'일 때만 불러서 BUS 분기는 예전부터 죽은 코드였다 — 정리 겸 제거).
// 이름/색 둘 다 lane_id로 직접 매핑한다(transitLineInfo.ts) — 서버는 더 이상 노선명을
// 계산해 보내지 않는다(서울/부산처럼 같은 "1호선"이라도 lane_id가 달라야 색이 구분됨).
function LineNameSpan({ segment }: { segment: RouteSegment }) {
  const name = getSubwayLineName(segment.lane_id) ?? NO_LINE_NAME_LABEL;
  const color = getSubwayLineColor(segment.lane_id);
  return <Text style={[styles.routeSummaryLabelText, { color }]} numberOfLines={1}>{name}</Text>;
}

// 버스 유형(간선/지선/마을 등) 배지(2026-11-08, 카카오맵 참고) — 유형은 색깔 배지로, 번호는
// 검은 글씨로 분리해서 보여준다(RouteSummary/BusLineRows와 타임라인 승차 카드가 공유).
// 매핑 없는 유형(일반/좌석 등)은 배지 자체를 생략 — 번호만 보여준다. 색은 ODsay
// busLaneColor를 그대로 쓰고(자체 type→색 매핑표 없음), 없으면 BUS_SEGMENT_COLOR로 폴백.
function BusTypeBadge({ busType, busLaneColor }: { busType: number | null | undefined; busLaneColor?: string | null }) {
  const label = getBusTypeLabel(busType);
  if (!label) return null;
  return (
    <View style={[styles.busTypeBadge, { backgroundColor: busLaneColor ?? BUS_SEGMENT_COLOR }]}>
      <Text style={styles.busTypeBadgeText}>{label}</Text>
    </View>
  );
}

// 같은 유형(bus_type)끼리 번호를 묶는다(환승 이후 승차장 전용, 2026-11-08) — 유형이
// 같으면 배지 하나에 번호만 쉼표로 나열("마을 동작09, 동작16"), 유형이 다르면 유형별로
// 묶어서 보여준다("지선 5511, 마을 동작09"). 첫 등장 순서를 유지(안정적인 렌더링 key용).
function groupBusLinesByType(
  lines: { name: string; bus_type: number | null; bus_lane_color: string | null }[],
): { bus_type: number | null; bus_lane_color: string | null; names: string[] }[] {
  const groups: { bus_type: number | null; bus_lane_color: string | null; names: string[] }[] = [];
  for (const l of lines) {
    const existing = groups.find((g) => g.bus_type === l.bus_type);
    if (existing) existing.names.push(l.name);
    else groups.push({ bus_type: l.bus_type, bus_lane_color: l.bus_lane_color, names: [l.name] });
  }
  return groups;
}

// BUS 구간의 노선명 줄 — 정류장 이름 줄 바로 아래에 둔다(지하철처럼 정류장 옆 괄호에
// 붙이지 않음). 배차간격은 첫 승차 구간에서만 병기한다(showInterval — 네이버지도처럼
// 환승 구간은 노선명만, 간격은 "상세보기" 영역이라 생략) — 이때는 대안 노선마다 한
// 줄씩(배차간격이 노선별로 다를 수 있어 묶을 수 없음). 환승 이후 승차장(showInterval=
// false)은 한 줄로 몰아서 보여주고, 유형이 같은 노선은 배지 하나로 묶는다(2026-11-08,
// 노선마다 줄을 따로 쓰면 환승 구간이 과하게 길어진다는 피드백). 요일(평일/토/공휴일)
// 라벨은 공휴일 판별 로직이 없어서 붙이지 않는다.
function BusLineRows({ segment, showInterval }: { segment: RouteSegment; showInterval: boolean }) {
  const lines = segment.alt_lines && segment.alt_lines.length > 0
    ? segment.alt_lines
    : [{
        name: segment.line_name || NO_LINE_NAME_LABEL,
        bus_type: segment.bus_type ?? null,
        bus_lane_color: segment.bus_lane_color ?? null,
        interval_min: segment.interval_min ?? null,
      }];
  const rows = showInterval ? lines.filter((l) => l.interval_min != null) : lines;
  if (rows.length === 0) return null;
  // 카드에 보여주는 상위 2개 외에 실제로 더 있는 대안 노선 개수(네이버지도 "외 N대"
  // 참고, 2026-11-08) — 서버가 이미 "어느 2개를 보여줄지" 판단한 결과라 프론트는
  // 받은 값을 그대로 붙이기만 한다.
  const extraCount = segment.alt_lines_extra_count ?? 0;
  if (!showInterval) {
    const groups = groupBusLinesByType(rows);
    return (
      <View style={styles.busLineRow}>
        {groups.map((g, i) => (
          <React.Fragment key={i}>
            <BusTypeBadge busType={g.bus_type} busLaneColor={g.bus_lane_color} />
            <Text style={styles.busLineNumberText} numberOfLines={1}>
              {g.names.join(', ')}{i < groups.length - 1 ? ',' : ''}
            </Text>
          </React.Fragment>
        ))}
        {extraCount > 0 && (
          <Text style={styles.routeSummaryDirectionInline}>외 {extraCount}대</Text>
        )}
      </View>
    );
  }
  return (
    <>
      {rows.map((l, i) => (
        <View key={l.name} style={styles.busLineRow}>
          <BusTypeBadge busType={l.bus_type} busLaneColor={l.bus_lane_color} />
          <Text style={styles.busLineNumberText} numberOfLines={1}>
            {l.name}
            <Text style={styles.routeSummaryDirectionInline}> | 배차간격 {l.interval_min}분</Text>
            {i === rows.length - 1 && extraCount > 0 && (
              <Text style={styles.routeSummaryDirectionInline}> | 외 {extraCount}대</Text>
            )}
          </Text>
        </View>
      ))}
    </>
  );
}

// 승차/환승/하차 타임라인 — SUBWAY/BUS 구간의 start_name/end_name을
// 이어붙여서 만든다. 구버전 캐시라 이 필드가 없는 경우(하나라도 비어있으면) "undefined"를
// 보여주는 대신 그냥 숨긴다.
// 목록 화면 첫 승차 노드(버스)의 실시간 도착정보 요약 — 상세 화면(sheetLegArrivalCard)의
// 축약판. 카드 폭이 좁아 최대 2건만, 상세 화면처럼 배지+번호+N분+정류장을 한 줄
// 텍스트로 압축한다. 대체 노선이 도착시각순으로 병합된 행이라 행마다 번호/유형/색이
// 다를 수 있음(RouteSummary 윗부분의 BusLineRows와 동일 이유) — leg 대표 line_name이
// 아니라 그 행 고유 값을 쓴다. (지하철은 SubwayRealtimeDirectionRows가 따로 담당 —
// 레이아웃이 달라서 분리함.)
function FirstLegRealtimeSummary({ arrival, lineName }: { arrival: LegArrival; lineName: string | null }) {
  if (arrival.arrival_times.length === 0) {
    // WAITING/ENDED만 문구로 보여준다 — leg 자체가 null(조회 실패)인 경우는 애초에
    // 이 컴포넌트가 안 불리고 기존 정적 표시(BusLineRows)로 폴백된다.
    const label = arrival.source === 'ENDED' ? '운행 종료' : arrival.source === 'WAITING' ? '출발대기' : null;
    return label ? <Text style={styles.routeSummaryDirectionInline}>{label}</Text> : null;
  }
  return (
    <>
      {arrival.arrival_times.slice(0, 2).map((t, i) => {
        const stops = arrival.stops_remaining[i];
        const rowBusNo = arrival.arrival_line_names[i];
        const rowBusType = arrival.arrival_bus_types[i];
        const rowBusLaneColor = arrival.arrival_bus_lane_colors[i];
        return (
          <View key={i} style={styles.busLineRow}>
            {rowBusNo && <BusTypeBadge busType={rowBusType} busLaneColor={rowBusLaneColor} />}
            <Text style={styles.busLineNumberText} numberOfLines={1}>
              {rowBusNo ?? lineName ?? ''}{' '}
              <Text style={styles.routeSummaryBoardingTime}>{formatMinutesUntil(t)}</Text>
              {stops != null && <Text style={styles.routeSummaryDirectionInline}>{` ${stops}정류장`}</Text>}
            </Text>
          </View>
        );
      })}
    </>
  );
}

// 목록 화면 첫 승차 노드(지하철)의 실시간 도착정보 — "N분 행선지행 | 방면" 형태로,
// 기존 정적 directionLabel 줄을 실시간일 때 통째로 대체한다(요약/중복제거 없이
// 행마다 정직하게 다 보여준다, 2026-11-10). 행선지는 그 열차의 실제 실시간
// 값(arrival_destinations)을 우선 쓰고, 모르면(null) 정적 bound_for로 폴백 —
// "방면"(다음역)은 열차마다 안 바뀌는 플랫폼 고정 정보라 leg 대표값을 그대로 쓴다.
function SubwayRealtimeDirectionRows({ arrival, fallbackDest, nextStop }: { arrival: LegArrival; fallbackDest: string | null | undefined; nextStop: string | null | undefined }) {
  return (
    <>
      {arrival.arrival_times.slice(0, 2).map((t, i) => {
        const dest = arrival.arrival_destinations[i] ?? fallbackDest;
        const label = [
          dest ? `${dest}행` : null,
          nextStop ? `${nextStop} 방면` : null,
        ].filter(Boolean).join(' | ');
        if (!label) return null;
        return (
          <Text key={i} style={styles.routeSummaryDirection} numberOfLines={1}>
            <Text style={styles.routeSummaryBoardingTime}>{formatMinutesUntil(t)} </Text>
            {label}
          </Text>
        );
      })}
    </>
  );
}

function RouteSummary({
  segments, boardingTime, firstLegArrival,
}: {
  segments: RouteSegment[];
  boardingTime: string | null;
  firstLegArrival?: LegArrival | null;
}) {
  const rideSegments = useMemo(() => segments.filter((s) => s.type === 'SUBWAY' || s.type === 'BUS'), [segments]);
  const hasFullInfo = rideSegments.length > 0 && rideSegments.every((s) => s.start_name && s.end_name);
  if (!hasFullInfo) return null;
  // rideSegments가 SUBWAY/BUS로 확정된 이상 boardingTime도 항상 값이 있다 — null인 경우는
  // DRIVING뿐인데 DRIVING은 rideSegments가 항상 비어있어 위에서 이미 return됨.

  const first = rideSegments[0];
  const last = rideSegments[rideSegments.length - 1];
  // "OO행 | OO역 방면" — 승차 구간(SUBWAY)에만 있는 값이라 BUS가 첫 구간이면 표시 안 됨.
  // MIXED 후보는 bound_for(동적 행선지) 없이 next_stop_name(다음역 방면)만 있을 수 있어
  // 있는 것만 조합한다(subway_schedule.py 전용 SUBWAY 후보는 보통 둘 다 채워짐).
  const directionLabel = [
    first.bound_for ? `${first.bound_for}행` : null,
    first.next_stop_name ? `${first.next_stop_name} 방면` : null,
  ].filter(Boolean).join(' | ') || null;

  return (
    <View style={styles.routeSummary}>
      {/* 승차 아이콘~하차 아이콘을 관통하는 세로선(네이버지도 참고, 2026-11-08) — 중간에
          배차간격/방면 등 줄 수가 달라져도 항상 첫 아이콘 중심~마지막(하차) 아이콘 중심을
          그대로 잇는다. */}
      <View style={styles.routeSummarySpine} pointerEvents="none" />
      <View style={styles.routeSummaryLine}>
        <RouteNodeIcon segment={first} />
        <View style={styles.routeSummaryLabelZone}>
          {first.type !== 'BUS' && <LineNameSpan segment={first} />}
        </View>
        <Text style={styles.routeSummaryText} numberOfLines={1}>{first.start_name}</Text>
      </View>
      {first.type === 'BUS' ? (
        <>
          {/* BUS는 directionLabel이 애초에 항상 null(bound_for/next_stop_name이
              SUBWAY 전용)이라 이 줄은 안 뜬다 — 배차간격/실시간 표시만 아래에 온다. */}
          {firstLegArrival ? (
            <FirstLegRealtimeSummary arrival={firstLegArrival} lineName={first.line_name} />
          ) : (
            <BusLineRows segment={first} showInterval />
          )}
        </>
      ) : firstLegArrival && firstLegArrival.arrival_times.length > 0 ? (
        // 실시간 도착정보가 있으면 정적 directionLabel 한 줄 대신, 열차마다 "N분
        // 행선지행 | 방면"을 요약 없이 그대로 보여준다(2026-11-10, 중복 제거 대신
        // 정직하게 전부 표시하는 쪽으로 변경).
        <SubwayRealtimeDirectionRows arrival={firstLegArrival} fallbackDest={first.bound_for} nextStop={first.next_stop_name} />
      ) : (
        directionLabel && (
          <Text style={styles.routeSummaryDirection} numberOfLines={1}>
            <Text style={styles.routeSummaryBoardingTime}>{formatBoardingClock24(boardingTime!)} </Text>
            {directionLabel}
          </Text>
        )
      )}
      {rideSegments.slice(0, -1).map((from, i) => {
        const to = rideSegments[i + 1];
        return (
          <React.Fragment key={i}>
            <View style={styles.routeSummaryLine}>
              <RouteNodeIcon segment={to} />
              <View style={styles.routeSummaryLabelZone}>
                {to.type !== 'BUS' && <LineNameSpan segment={to} />}
              </View>
              <Text style={styles.routeSummaryText} numberOfLines={1}>{from.end_name}</Text>
            </View>
            {to.type === 'BUS' && <BusLineRows segment={to} showInterval={false} />}
          </React.Fragment>
        );
      })}
      <View style={styles.routeSummaryLine}>
        <View style={styles.routeSummaryAlightIcon} />
        <View style={styles.routeSummaryLabelZone}>
          <Text style={styles.routeSummaryAlightLabel}>하차</Text>
        </View>
        <Text style={styles.routeSummaryText} numberOfLines={1}>
          {last.end_name}
        </Text>
      </View>
    </View>
  );
}

// 카드 하나의 출발 마감(departure_deadline)이 지났는지 — 구버전 캐시라 필드 자체가 없으면
// (RouteSummary 등과 동일 방어) 마감 판정 불가로 보고 false.
function isDeadlinePassed(candidate: RouteCandidate, nowTick: number): boolean {
  return !!candidate.departure_deadline && new Date(candidate.departure_deadline).getTime() <= nowTick;
}

// SORT_METRIC_ORDER의 1~3순위를 먼저 비교하고, 동점이면 4순위(첫 역/정류장까지 도보시간)
// → 5순위(route_id)로 내려간다 — 플라스크 candidate_sort_key()와 동일한 5단계.
function compareCandidates(a: RouteCandidate, b: RouteCandidate, sortOption: TransitPriorityType): number {
  for (const key of SORT_METRIC_ORDER[sortOption]) {
    const diff = a[key] - b[key];
    if (diff !== 0) return diff;
  }
  const walkDiff = a.walk_to_station_min - b.walk_to_station_min;
  if (walkDiff !== 0) return walkDiff;
  const aId = a.route_id ?? '';
  const bId = b.route_id ?? '';
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

// 시트 내부(대중교통/빈 상태)와 자가용 지도 Modal 양쪽에서 그대로 재사용.
function RouteCandidatesHeader({ onBack, destination }: { onBack: () => void; destination: string }) {
  return (
    <View style={styles.header}>
      <TouchableOpacity style={styles.headerBtn} onPress={onBack}>
        <Feather name="chevron-left" size={22} color={colors.foreground} />
      </TouchableOpacity>
      <Text style={styles.title} numberOfLines={1}>{destination} 경로</Text>
      <TouchableOpacity
        style={styles.headerBtn}
        onPress={() => Alert.alert('안내', '원하는 경로를 터치하면 해당 알림으로 변경돼요.')}
      >
        <Feather name="info" size={20} color={colors.mutedForeground} />
      </TouchableOpacity>
    </View>
  );
}

function CandidateCard({ candidate, firstLegArrival, isCurrent, selecting, disabled, onPress, onViewRoute }: { candidate: RouteCandidate; firstLegArrival?: LegArrival | null; isCurrent: boolean; selecting: boolean; disabled: boolean; onPress: () => void; onViewRoute?: () => void }) {
  const segments = candidate.segments;
  const priorityLabels = (candidate.priority_types ?? []).map((t) => PRIORITY_LABELS[t]).filter(Boolean);
  // 현재 알림(대표) 카드는 READY가 아니게 돼도 흐리지 않는다 — 유저가 "내가 탈 경로"로 계속
  // 참고할 수 있어야 하므로, 흐림 처리는 더 이상 선택 가능성이 없는 미채택 카드에만 준다.
  const dimmed = disabled && !isCurrent;
  // 대중교통만 — 도보 구간 좌표가 2개 이상이거나(직선으로라도 그릴 수 있음) SUBWAY의
  // ride_lane_legs(온디맨드로 승차 구간 곡선을 더 받아올 수 있음)가 있으면
  // 버튼을 보여준다. 둘 다 없으면(구버전 캐시, WALK_ONLY 등) 그릴 경로 자체가 없다.
  // DRIVING은 지도가 항상 메인 화면이라(hasDrivingMap) 이 버튼이 따로 필요 없다.
  const canViewRoute = candidate.transit_type !== 'DRIVING'
    && ((candidate.coords?.length ?? 0) >= 2 || (candidate.ride_lane_legs?.length ?? 0) >= 1);

  return (
    <TouchableOpacity
      style={[styles.card, isCurrent ? styles.cardCurrent : styles.cardOther, dimmed && styles.cardDisabled]}
      activeOpacity={0.7}
      disabled={selecting || disabled}
      onPress={onPress}
    >
      <View style={styles.cardTop}>
        <View style={styles.cardTopLeft}>
          <Text style={styles.durationText}>{formatDurationMin(candidate.duration_sec)}</Text>
          <Text style={styles.separator}>|</Text>
          {/* 자가용은 도착 예정 시각이 항상 목표시각과 같아 표시 의미가 없으므로 거리로
              대체한다. distance_meter가 없는 구버전 캐시는 방어적으로 대중교통과
              동일하게 도착시각을 보여준다. */}
          {candidate.transit_type === 'DRIVING' && candidate.distance_meter != null ? (
            <Text style={styles.arrivalText}>{formatDistanceKm(candidate.distance_meter)}</Text>
          ) : (
            <Text style={styles.arrivalText}>{formatArrivalClock(candidate.arrival_time)}</Text>
          )}
        </View>
        <View style={styles.badgeRow}>
          {priorityLabels.map((label) => (
            <View key={label} style={styles.reasonBadge}>
              <Text style={styles.reasonBadgeText}>{label}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 자가용은 구간이 항상 1개뿐이라(도보/환승 없음) SegmentBar가 색칠된 단색 막대 하나로만
          그려져 정보 없이 자리만 차지한다 — 대신 준비 시작/출발 마감을 두 줄로
          크게 보여준다. departure_deadline은 구버전 캐시엔 없을 수 있어(없으면 "NaN시 NaN분"
          대신 생략, RouteSummary와 동일한 방어) 그 줄만 건너뛴다. */}
      {candidate.transit_type === 'DRIVING' ? (
        <View style={styles.prepColumn}>
          <Text style={styles.prepTextLarge}>준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
          {candidate.departure_deadline && (
            <Text style={[styles.prepTextLarge, styles.deadlineText]}>출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
          )}
        </View>
      ) : (
        <View style={styles.prepRow}>
          <Text style={styles.prepText}>준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
          {candidate.departure_deadline && (
            <>
              <Feather name="arrow-right" size={10} color={colors.muted} />
              <Text style={[styles.prepText, styles.deadlineText]}>출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
            </>
          )}
        </View>
      )}

      {candidate.transit_type !== 'DRIVING' && segments && segments.length > 0 && (
        <>
          <SegmentBar segments={segments} />
          <RouteSummary
            segments={segments}
            boardingTime={candidate.boarding_time}
            firstLegArrival={firstLegArrival}
          />
        </>
      )}

      <View style={styles.divider} />

      <View style={styles.metaRow}>
        <Text style={styles.metaText}>
          {/* 자가용은 환승/도보 개념이 없어 "환승 없음 | 도보 0분"처럼 어색한 문구 대신
              택시비를 보여준다(TMap 응답에 연료비 필드는 없어서 택시비만 표시).
              taxi_fare가 없는 구버전 캐시는 방어적으로 이동수단만 표기. */}
          {candidate.transit_type === 'DRIVING' ? (
            candidate.taxi_fare != null ? `택시비 약 ${formatWon(candidate.taxi_fare)}` : '자동차로 이동'
          ) : (
            <>
              {candidate.transfer_count === 0 ? '환승 없음' : `환승 ${candidate.transfer_count}회`}
              {' '}<Text style={styles.separator}>|</Text>{' '}
              도보 {candidate.total_walk_time}분
            </>
          )}
        </Text>
        <View style={styles.metaRowRight}>
          {canViewRoute && (
            <TouchableOpacity style={styles.viewRouteBtn} onPress={onViewRoute} hitSlop={8}>
              <Feather name="map" size={12} color={colors.secondary} />
              <Text style={styles.viewRouteBtnText}>동선 보기</Text>
            </TouchableOpacity>
          )}
          {selecting ? (
            <ActivityIndicator size="small" color={colors.personal} />
          ) : isCurrent ? (
            <View style={styles.currentBadge}>
              <Text style={styles.currentBadgeText}>현재 알림</Text>
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
}

interface Props {
  // 이 뷰가 속한 부모 시트의 목록 화면으로 돌아간다 — 예전엔 이 컴포넌트가 자기 BottomSheet를
  // 따로 띄워서 "시트 전체 닫기"였지만, 지금은 부모 시트 내부의 view 전환이라 "한 단계 뒤로"다.
  onBack: () => void;
  // journeyId(개인/막차) 또는 appointmentId(그룹) 중 정확히 하나만 넘긴다 — alarmService.ts의
  // key(journeyId, appointmentId) 관례와 동일.
  journeyId?: number;
  appointmentId?: number;
  destination: string;
  // READY가 아니면(DEPARTING 이후) 서버가 대표 경로 교체를 400으로 거부한다 — 안 막으면
  // 탭이 조용히 씹히는 것처럼 보이므로, 여기서 미리 막고 흐림 처리로 안내한다.
  myStatus?: string;
  // 이 여정/참가자가 자가용(DRIVING) 모드인지 — candidates가 비어있으면(경로 없음 확정)
  // candidates[0].transit_type로는 자가용 여부를 알 수 없어서 부모가 직접 넘긴다.
  isDrivingJourney?: boolean;
  // ALL_ROUTES_LATE(모든 경로가 지각)일 때 카카오맵 길찾기 버튼을 띄우는 데 필요 —
  // 이 뷰는 destLat/destLng를 자체적으로 모르므로 부모가 알람 데이터에서 직접 넘긴다.
  destLat?: number | null;
  destLng?: number | null;
}

export default function RouteCandidatesView({ onBack, journeyId, appointmentId, destination, myStatus, isDrivingJourney, destLat, destLng }: Props) {
  // routeCandidatesStore/alarmService의 키 규약과 동일한 문자열 키 — journeyId와 appointmentId는
  // 서로 독립된 시퀀스라 숫자만으로는 충돌 위험이 있다(store 파일 주석 참고).
  const storeKey = journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  // myStatus prop은 시트를 "연 시점"의 스냅샷이라 그 이후 READY→DEPARTING이 일어나도 자체로는
  // 안 바뀐다 — 시트가 떠 있는 동안에도 실시간 반영되도록 poll 응답이 쏘는 이벤트
  // (emitAlarmLocationUpdate, DailyAlarmScreen과 동일한 버스)를 직접 구독한다.
  const [liveStatus, setLiveStatus] = useState(myStatus);
  useEffect(() => {
    setLiveStatus(myStatus);
  }, [myStatus]);
  // 서버의 READY→DEPARTING 전이는 매분 정각 스케줄러 배치라, 카드를 탭한 시점부터 실제
  // 전이가 반영될 때까지 최대 1분 가까이 지연될 수 있다(지연 자체는 서버 부하를 줄이려는
  // 의도된 설계). 그 텀 동안 화면은 아직 READY라 카드가 계속
  // 눌리는 것처럼 보여 "버그인가?" 하는 오해를 살 수 있어서, liveStatus와 별개로
  // departureAlarmTime을 직접 들고 있다가 "지금 시각이 이미 그 시각을 지났는지"도 잠금
  // 판정에 같이 쓴다 — 서버에 아무것도 미리 쓰지 않는 순수 화면 표시용 낙관적 판단이라
  // source of truth(서버 status)와 충돌하지 않는다.
  const [liveDepartureAlarmTime, setLiveDepartureAlarmTime] = useState<string | null>(null);
  // storeKey(다른 여정/약속의 후보 화면으로 전환)가 바뀌면 이전 여정의 시각이 새 여정에
  // 잘못 적용되지 않도록 리셋 — activeTab/sortOption과 동일한 이유(아래 참고).
  useEffect(() => {
    setLiveDepartureAlarmTime(null);
  }, [storeKey]);
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      if (journeyId != null ? update.journeyId === journeyId : update.appointmentId === appointmentId) {
        setLiveStatus(update.status);
        if (update.departureAlarmTime) setLiveDepartureAlarmTime(update.departureAlarmTime);
      }
    });
  }, [journeyId, appointmentId]);
  // 시각 비교만으로 잠그는 경우, "지금 시각이 그 시각을 지났는지"를 재평가할 리렌더 트리거가
  // 필요하다 — 전체 잠금(대표 카드 준비 시각)은 폭넓게 도는 폴링 타이머 대신, 2차 알람이
  // 실제로 발동(notifee DELIVERED)하는 정확한 순간에만 재평가한다(후보 카드 화면이
  // 열려 있다는 건 앱이 포그라운드라는 뜻이라 이 이벤트가 안정적으로 온다 —
  // DELIVERED 시각 자체가 곧 liveDepartureAlarmTime이므로 값 재전달 없이 리렌더만
  // 트리거해도 충분).
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    return subscribeSecondAlarmDelivered((key) => {
      if (key === storeKey) setNowTick(Date.now());
    });
  }, [storeKey]);
  // 개별 카드의 출발 마감(departure_deadline)은 대표 카드가 아닌 이상 발동 이벤트가 없어서
  // (2차 알람은 대표 카드 기준으로만 울림) 이벤트로 재평가를 트리거할 수 없다 — 1분마다
  // nowTick을 갱신해서, 마감이 지난 미채택 카드를 다음 tick에 흐림 처리한다. 이건 순수
  // UI 장식(흐림 표시)이라 몇십 초 늦어도 체감 차이가 없어 정밀 타이머 대신 단순 폴링을
  // 그대로 쓴다 — 화면 일괄전환(아래 minDeadline 쪽)은 API 폴링 시작 여부를 좌우하는 비중
  // 있는 트리거라 거기만 별도로 정밀한 1회성 setTimeout을 쓴다(성격이 달라 의도적으로 분리).
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);
  const isReadOnly = (liveStatus != null && liveStatus !== 'READY')
    || (liveDepartureAlarmTime != null && new Date(liveDepartureAlarmTime).getTime() <= nowTick);

  const data = useRouteCandidatesStore((s) => s.getCandidates(storeKey));
  // liveDepartureAlarmTime은 이벤트(카드 탭/폴링)로만 채워지므로, 화면이 열린 시점에 이미
  // 대표 카드의 준비 시각이 지나 있었다면(=스케줄러가 아직 못 돈 채로 화면부터 열린 경우)
  // 최초 1회는 store에 이미 있는 대표 카드 값으로 시드해야 곧바로 잠금이 반영된다.
  useEffect(() => {
    if (liveDepartureAlarmTime != null || !data) return;
    const seed = data.manualDepartureAlarmTime
      ?? data.candidates.find((c) => c.is_representative)?.departure_alarm_time
      ?? null;
    if (seed) setLiveDepartureAlarmTime(seed);
  }, [data, liveDepartureAlarmTime]);
  // 탭한 카드 인덱스만 스피너 표시용으로 잠깐 들고 있는다 — 서버 저장(departureAlarmTime만
  // 갱신)은 즉시 끝나고, pollNow()의 서버 왕복은 백그라운드에서 진행되므로, 응답이 오면
  // (store 갱신) 자동으로 사라짐.
  const [selectingIndex, setSelectingIndex] = useState<number | null>(null);
  // 대중교통 카드의 "동선 보기" — 캐러셀 없이 이 후보 하나만 지도에 그려서 별도 Modal로
  // 띄운다(DRIVING의 지도+캐러셀 화면과 별개 기능). null이면 안 뜸.
  const [viewingRouteCandidate, setViewingRouteCandidate] = useState<RouteCandidate | null>(null);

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
  const userPickedSortRef = React.useRef(false);
  // storeKey(다른 여정/약속의 후보 화면으로 전환)가 바뀌면 activeTab과 동일하게 유저 선택
  // 기록을 리셋하고 저장소 기준 기본값으로 되돌린다 — 이 컴포넌트가 언마운트 없이 재사용되는
  // 호출부가 있어([]에만 의존하면 이전 여정에서 고른 정렬이 새 여정 화면에도 남는 버그가 됨).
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
  // 자가용은 대중교통용 탭(버스/지하철/버스+지하철)과 정렬 칩이 의미가 없다 — 자가용 후보는
  // RECOMMEND/MIN_TIME/MIN_TOLL 탐색 전략 나열이라(소요시간/거리/통행료가 전부 같은
  // 옵션끼리는 한 카드로 합쳐져 실제로는 1~3장 사이를 오간다) "정렬"할 풀이 아니고,
  // 탭을 누르면 후보가 0개로 필터링돼 "경로
  // 후보가 없어요"로 보이는 혼란을 막기 위해 아예 숨긴다.
  const isDriving = !!isDrivingJourney;
  // ALL_ROUTES_LATE 길찾기 버튼용 — 매번 GPS를 새로 잡아 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts
  // 참고) 로딩 중임을 보여준다. 모드는 isDriving과 무관하게 항상 'car'로 연다 — 대중교통도
  // "전부 지각"이 확정된 상황이라 대중교통 길찾기를 다시 보여주는 건 의미가 없다.
  const [navigatingLate, setNavigatingLate] = useState(false);
  const handleNavigateLate = async () => {
    setNavigatingLate(true);
    try {
      await handleNavigateAlarm(destLat, destLng, true);
    } finally {
      setNavigatingLate(false);
    }
  };
  // NO_ROUTE 문구 분기(자가용 페리 거부 등) 실기기 테스트용 — isDrivingJourney가 부모에서
  // 제대로 넘어오는지, noCandidatesReason이 어떻게 바뀌는지 logcat만으로 확인하기 위함.
  useEffect(() => {
    dlog('ROUTE_SHAPE', `[경로없음 분기] isDrivingJourney:${isDrivingJourney} noCandidatesReason:${data?.noCandidatesReason} candidates:${data?.candidates.length ?? 'null'}`);
  }, [isDrivingJourney, data?.noCandidatesReason, data?.candidates.length]);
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
  // "동선 보기"(상세) 화면은 SingleRouteMapModal이 독립적으로 마운트/언마운트되면서 자기
  // useRealtimeArrival을 새로 구독해 15초가 알아서 리셋되지만, 목록 화면 자신은 그 모달을
  // 열고 닫아도(viewingRouteCandidate 상태만 바뀔 뿐) RouteCandidatesView 자체가 계속
  // 마운트돼 있어 훅이 재구독되지 않는다 — 네비게이션 화면 전환이 아니라 같은 컴포넌트
  // 안의 상태 토글이라서다. 상세에서 돌아오는 순간을 직접 감지해서 리셋한다 — 유저가
  // 누른 게 아니라 화면 복귀라서 refresh(manual, 캐시 우회)가 아니라 restart(silent,
  // 기존 15초 캐시 존중)를 쓴다(AppState 포그라운드 복귀와 동일한 이유).
  const wasViewingRouteRef = useRef(false);
  // restartFirstLegArrivals는 useRealtimeArrival이 매 렌더 새로 만드는 클로저라, 의존성
  // 배열에 직접 넣으면 이 effect가 viewingRouteCandidate와 무관하게 매 렌더 재실행된다 —
  // ref로 최신 함수만 들고 effect 자체는 viewingRouteCandidate 변화에만 반응하게 한다.
  const restartFirstLegArrivalsRef = useRef(restartFirstLegArrivals);
  restartFirstLegArrivalsRef.current = restartFirstLegArrivals;
  useEffect(() => {
    const isViewing = viewingRouteCandidate != null;
    if (wasViewingRouteRef.current && !isViewing) restartFirstLegArrivalsRef.current();
    wasViewingRouteRef.current = isViewing;
  }, [viewingRouteCandidate]);
  const firstLegArrivalByIndex = useMemo(() => {
    const map = new Map<number, LegArrival | null>();
    firstLegCandidateIndices.forEach((candidateIndex, i) => {
      map.set(candidateIndex, firstLegArrivals[i] ?? null);
    });
    return map;
  }, [firstLegCandidateIndices, firstLegArrivals]);

  // 원래 인덱스를 유지해야 selectingIndex 스피너/현재 알림 판정이 필터링·정렬 후에도
  // 어긋나지 않는다. 자가용은 탭 필터도, sortOption 정렬도 건너뛴다 — 플라스크가 이미
  // RECOMMEND/MIN_TIME/MIN_TOLL 고정 순서로 보내주는데, compareCandidates는 대중교통
  // 축(환승/도보 등) 기준이라 그대로 적용하면 이 순서가 매 폴링마다 흐트러질 수 있다.
  const visibleCandidates = isDriving
    ? (data?.candidates ?? []).map((candidate, index) => ({ candidate, index }))
    : (data?.candidates ?? [])
        .map((candidate, index) => ({ candidate, index }))
        .filter(({ candidate }) => activeTab === 'ALL' || candidate.transit_type === activeTab)
        .sort((a, b) => compareCandidates(a.candidate, b.candidate, sortOption));

  // manualDepartureAlarmTime이 있으면(방금 카드를 pin함) 그게 유일한 판정 기준이다 — pin 전
  // 대표였던 카드와 동시에 "현재 알림"이 뜨는 걸 막는다. 아니면
  // 플라스크가 직접 표시한 is_representative를 그대로 읽는다 —
  // candidate.transit_type을 effectiveTransitType과 비교해서 재구성하던 예전 방식은 ALL 선호
  // 회원(대표가 SUBWAY/BUS/MIXED 중 아무거나 될 수 있음)에서 구조적으로 항상 실패했다.
  const isCandidateCurrent = (candidate: RouteCandidate): boolean =>
    data?.manualDepartureAlarmTime != null
      ? candidate.departure_alarm_time === data.manualDepartureAlarmTime
        && candidate.route_id === data.manualRouteId
      : !!candidate.is_representative;

  // 카드 탭 → 이번 대표(departure_alarm_time)만 교체. candidate엔 이미 확정된
  // departure_alarm_time/which_station이 다 있으므로, 플라스크를 다시 부를 필요 없이 그
  // 값을 그대로 서버에 반영하고(Journey.departureAlarmTime) 로컬 단계별 알람도 즉시
  // 재등록한다. override 축 자체가 없으므로 모든 카드가 동일하게 동작한다. 그룹(appointment)은
  // candidate 전체를 같이 보낸다 — 서버가 MOVING 진행률 추적용 ProgressTrack을 이 후보로
  // 즉시 갱신한다(2026-10-20, 개인/막차는 이 추적 자체가 없어 변경 없음).
  const handleSelect = (index: number, candidate: RouteCandidate) => {
    if (isReadOnly) return; // READY가 아니면 서버가 400으로 거부함 — 아예 요청을 보내지 않음
    if (isDeadlinePassed(candidate, nowTick)) return; // 이 카드는 이미 출발 마감이 지나 선택 불가
    setSelectingIndex(index);
    const request = journeyId != null
      ? journeysApi.selectPriority(journeyId, candidate.departure_alarm_time)
      : appointmentsApi.selectParticipantPriority(appointmentId!, candidate);
    request
      .then(() => {
        // is_representative는 플라스크가 다음 GPS 재계산 때만 새로 찍어주는 값이라, 지금 탭한
        // 카드가 그 전까지 화면에서 바로 "현재 알림"으로 보이려면 로컬에서 departure_alarm_time을
        // 직접 pin하는 수밖에 없다. 다음 실제 재계산이 오면(항상 회원 전역 설정 기준으로 새
        // 대표가 다시 뽑힘) manualPinStillValid 검사로 이 pin은 자동 해제된다.
        useRouteCandidatesStore.getState().pinManualSelection(
          storeKey, candidate.departure_alarm_time, candidate.route_id ?? '',
        );
        alarmService.applyPrioritySelection(journeyId, appointmentId, candidate.departure_alarm_time, candidate.which_station);
        // 알람 목록 화면(DailyAlarmScreen)의 "준비 시작 HH:MM"이 재조회 없이 바로 갱신되도록
        // departureAlarmTime 변경을 이 이벤트로도 알린다.
        emitAlarmLocationUpdate({ journeyId, appointmentId, status: 'READY', departureAlarmTime: candidate.departure_alarm_time });
      })
      .catch(() => {}) // 실패해도 카드 목록은 그대로 두고 조용히 무시 — 다음 자연 폴링이 정정함
      .finally(() => setSelectingIndex(null));
  };

  const hasDrivingMap = isDriving && !!data && data.candidates.length > 0;

  return (
    <View style={{ flex: 1 }}>
      {/* 자가용 지도+캐러셀은 아래 Modal 안에 자체 헤더를 따로 그린다(바텀시트 안에서 지도를
          그대로 그리면 가로 캐러셀 스와이프가 시트의 세로 드래그 제스처와 계속 충돌해서,
          Modal로 완전히 분리했다(activeOffsetX/failOffsetX로 축을 제한하는 시도는
          헤더 드래그까지 같이 막혀버려 폐기). */}
      {!hasDrivingMap && (
        <RouteCandidatesHeader onBack={onBack} destination={destination} />
      )}

      {!data || data.candidates.length === 0 ? (
        <View style={styles.emptyContainer}>
          {/* WALK_ONLY/ALL_ROUTES_LATE/NO_ROUTE_EXISTS/null을 구분해서 안내 */}
          <Text style={[styles.emptyText, (data?.noCandidatesReason === 'ALL_ROUTES_LATE' || data?.noCandidatesReason === 'NO_ROUTE_EXISTS') && styles.emptyTextWarning]}>
            {data?.noCandidatesReason === 'WALK_ONLY'
              ? '가까운 거리라 지하철 대신 도보로 안내하고 있어요.\n출발 알람은 평소처럼 정상 작동해요.'
              : data?.noCandidatesReason === 'NO_ROUTE_EXISTS'
              ? (isDriving
                  ? '배나 비행기로만 갈 수 있는 곳이라 자가용 경로를 찾을 수 없어요.\n다른 이동 수단을 확인해 주세요.'
                  : '이 목적지로 가는 지하철/버스 경로 자체가 없어요.\n다른 이동 수단을 확인해 주세요.')
              : data?.noCandidatesReason === 'ALL_ROUTES_LATE'
              ? (isDriving
                  ? '지금 출발해도 목표 시각엔 도착하기 어려워요.'
                  : '제시간에 도착할 수 있는 대중교통 경로가 없어요.\n택시 등 다른 이동 수단을 확인해 주세요.')
              : '아직 계산된 경로 후보가 없어요.\n위치 정보를 받으면 표시됩니다.'}
          </Text>
          {data?.noCandidatesReason === 'ALL_ROUTES_LATE' && destLat != null && destLng != null && (
            <TouchableOpacity style={styles.navigateLateButton} onPress={handleNavigateLate} disabled={navigatingLate}>
              {navigatingLate
                ? <ActivityIndicator size="small" color={colors.inverseText} />
                : <>
                    <Image source={require('../../../assets/images/kakaomap_basic.png')} style={styles.navigateLateIcon} />
                    <Text style={styles.navigateLateButtonText}>카카오맵으로 바로 가기</Text>
                  </>}
            </TouchableOpacity>
          )}
        </View>
      ) : hasDrivingMap ? (
        <Modal visible animationType="slide" onRequestClose={onBack} statusBarTranslucent>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'bottom']}>
            <RouteCandidatesHeader onBack={onBack} destination={destination} />
            <DrivingMapCarousel
              candidates={visibleCandidates}
              isCandidateCurrent={isCandidateCurrent}
              selectingIndex={selectingIndex}
              isReadOnly={isReadOnly}
              nowTick={nowTick}
              onSelect={handleSelect}
            />
          </SafeAreaView>
        </Modal>
      ) : (
        <>
          <View style={styles.tabsRow}>
            {([
              { key: 'ALL' as const, label: '전체', count: data.candidates.length },
              { key: 'BUS' as const, label: '버스', count: busCount },
              { key: 'SUBWAY' as const, label: '지하철', count: subwayCount },
              { key: 'MIXED' as const, label: '버스+지하철', count: mixedCount },
            ]).map((tab) => (
              <TouchableOpacity
                key={tab.key}
                style={[styles.tabItem, activeTab === tab.key && styles.tabItemActive]}
                onPress={() => setActiveTab(tab.key)}
              >
                <Text style={[styles.tabText, activeTab === tab.key && styles.tabTextActive]}>
                  {tab.label} {tab.count}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.sortRow}>
            {SORT_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt.key}
                style={[styles.sortChip, sortOption === opt.key && styles.sortChipActive]}
                onPress={() => { userPickedSortRef.current = true; setSortOption(opt.key); }}
              >
                <Text style={[styles.sortChipText, sortOption === opt.key && styles.sortChipTextActive]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            {visibleCandidates.length === 0 ? (
              <Text style={[styles.emptyText, { marginTop: 40 }]}>해당 이동수단의 경로 후보가 없어요.</Text>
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
                    setViewingRouteCandidate(candidate);
                  }}
                />
              ))
            )}
            {isReadOnly && (
              <Text style={styles.footnote}>이미 이동이 시작되어 대표 경로를 바꿀 수 없어요.</Text>
            )}
          </BottomSheetScrollView>
        </>
      )}

      {/* 대중교통 카드의 "동선 보기" — DRIVING 지도(hasDrivingMap)와 별개 트리거라 조건
          분기 밖에서 독립적으로 띄운다. */}
      {viewingRouteCandidate && (
        <SingleRouteMapModal
          candidate={viewingRouteCandidate}
          destination={destination}
          originName={data?.originName ?? null}
          onBack={() => setViewingRouteCandidate(null)}
        />
      )}

      {/* 새로고침 FAB — 상세 화면(arrivalFabFixed)과 동일하게 화면 루트에 고정 좌표로
          얹는다. 실시간 모드로 전환된 뒤에만(firstLegs가 채워진 뒤) 노출한다. */}
      {isScreenRealtimeMode && firstLegs.length > 0 && (
        <TouchableOpacity
          style={styles.arrivalFabFixed}
          onPress={refreshFirstLegArrivals}
          disabled={firstLegRefreshing}
          hitSlop={8}
        >
          {firstLegRefreshing ? (
            <ActivityIndicator size="small" color={colors.secondary} />
          ) : (
            <>
              <Ionicons name="reload-outline" size={28} color={colors.secondary} />
              {firstLegCountdown != null && (
                <View style={styles.arrivalFabCountdownOverlay} pointerEvents="none">
                  <Text style={styles.arrivalFabCountdownText}>{firstLegCountdown}</Text>
                </View>
              )}
            </>
          )}
        </TouchableOpacity>
      )}
    </View>
  );
}

const CAROUSEL_CARD_WIDTH = Dimensions.get('window').width - 40;
const CAROUSEL_CARD_GAP = 12;
const DRIVING_ACTIVE_PATH_COLOR = colors.driving; // segmentColor()의 DRIVING 색과 통일
const DRIVING_INACTIVE_PATH_COLOR = colors.muted;
const CAMERA_MARGIN_RATIO = 0.25; // 경로 bounding box 폭/높이의 25%만큼 상하좌우 여백 확보
const MIN_CAMERA_PAD_DEG = 0.004; // 아주 짧은 경로(bounding box가 거의 0)에서도 최소 여백 보장(약 400m)
// 나침반 EMA 스무딩 강도/보간 시간 — 렌더와 무관한 순수 상수라 컴포넌트 본문이 아니라
// 모듈 스코프에 둔다(매 렌더 재선언될 이유가 없는 값).
const HEADING_EMA_ALPHA = 0.8;
const HEADING_INTERP_MS = 200;
const ENDPOINT_PIN_WIDTH = 35.4;
const ENDPOINT_PIN_HEIGHT = 28.3; // 비트맵 비율(160:212) 그대로면 폭 대비 너무 길쭉해 보여 명시적으로 낮춤

// 출발/도착 마커 — SDK 기본 제공 심볼(symbol:'green'/'red')을 그대로 쓴다(직접 그린
// 물방울 핀이 못생겨서 폐기). 캡션은 핀 머리 위쪽에 별도 라벨로 띄운다
// (align:'Top' + offset) — 이전엔 align:'Center'로 핀 머리 안에 얹었는데, 이 프리셋들의
// 핀 머리 중앙엔 흰 역삼각형이 비트맵으로 구워져 있어(AAR 안 navermap_default_marker_icon_*.png
// 실측 확인) 텍스트와 계속 겹쳐 보였다. anchor 기본값이 이미 {x:0.5, y:1}(핀 바닥 끝이
// 좌표를 가리킴)이라 별도 지정 불필요. zIndex 기본값이 0이라 경로선(zIndex 최대 10, 포커스
// 시 patternImage로 화살표까지 얹음)보다 낮으면 화살표가 마커 위를 덮어버린다(출발점이
// 경로 시작점과 같아서 패턴의 첫 화살표가 핀과 겹침) — 경로보다
// 항상 위에 그려지도록 여유 있게 높인다.
const ENDPOINT_PIN_Z_INDEX = 50;

function RouteEndpointMarker({ latitude, longitude, label, symbol }: { latitude: number; longitude: number; label: string; symbol: 'green' | 'red' }) {
  return (
    <NaverMapMarkerOverlay
      latitude={latitude}
      longitude={longitude}
      width={ENDPOINT_PIN_WIDTH}
      height={ENDPOINT_PIN_HEIGHT}
      zIndex={ENDPOINT_PIN_Z_INDEX}
      image={{ symbol }}
      caption={{
        text: label,
        align: 'Top',
        offset: 4,
        color: colors.shadow,
        haloColor: colors.inverseText,
        textSize: 10,
      }}
    />
  );
}

const STATION_PILL_Z_INDEX = 40; // 경로선(10)보다 위, 출발/도착 핀(50)보다는 아래
const STATION_PILL_HEIGHT = 20;

// 승차역/환승역 알약(pill) 마커 — 네이버지도 네이티브 앱의 "지하철 로고+역이름을 하나의
// 도형 안에 묶은" 스타일을 재현한다. 라이브러리가
// 기본 제공하는 image+caption 조합(아이콘과 텍스트가 분리됨)으로는 이 모양이 안 나와서,
// NaverMapMarkerOverlay의 5번째 image 타입(Custom React View)을 쓴다 — 공식 문서가 "많이
// 생성되면 성능에 영향"이라 경고하지만, 경로 하나당 역은 보통 1~4개뿐이라 괜찮다고 판단.
function StationMarker({
  latitude, longitude, name, color, mode,
}: { latitude: number; longitude: number; name: string; color: string; mode: 'SUBWAY' | 'BUS' }) {
  // 역/정류장 이름 길이에 따라 알약 너비를 대략 맞춘다(동적 텍스트 측정 API가 없어
  // 추정치 사용). 상한을 두지 않는다 — numberOfLines={1}과 맞물려 긴 이름이 "..."으로
  // 생략되느니 이름 전체가 다 보이는 쪽이 낫다는 판단.
  const width = Math.max(48, 20 + name.length * 10);
  return (
    <NaverMapMarkerOverlay
      latitude={latitude}
      longitude={longitude}
      width={width}
      height={STATION_PILL_HEIGHT}
      anchor={{ x: 0.5, y: 0.5 }}
      zIndex={STATION_PILL_Z_INDEX}
    >
      <View
        key={`${name}/${color}/${width}`}
        collapsable={false}
        style={[styles.stationPill, { width, height: STATION_PILL_HEIGHT, borderColor: color }]}
      >
        <MaterialIcons name={mode === 'BUS' ? 'directions-bus' : 'directions-subway'} size={11} color={color} />
        <Text style={styles.stationPillText} numberOfLines={1}>{name}</Text>
      </View>
    </NaverMapMarkerOverlay>
  );
}

// 현재 위치 + 방향 화살표 오버레이 — DrivingMapCarousel과 대중교통 SingleRouteMapModal이
// 공용으로 쓴다. 위치(GPS)와 방향(나침반)은 완전히 다른 센서라 따로
// 구독한다. watchPositionAsync의 heading은 "GPS 이동 방향"이라 실제로 움직여야만 값이
// 나오고 제자리에 서서 폰만 돌리면 안 바뀐다 — 정지 상태에서도 반응하려면
// 자기장 센서 기반인 watchHeadingAsync(나침반)를 써야 한다.
//
// expo-location의 watchHeadingAsync(안드로이드)는 TYPE_ACCELEROMETER+TYPE_MAGNETIC_FIELD를
// SENSOR_DELAY_NORMAL(대략 200ms 간격)로 묶어서 계산한다(자이로 없음, expo-location
// 네이티브 소스로 직접 확인) — 원시 이벤트 자체가 드문드문 오고 노이즈도 있다.
// 2단계로 처리한다: ① 원시값을 지수평활(EMA, 각도 wraparound 보정)로 먼저 눌러서 "노이즈
// 없는 목표값"을 만들고, ② 그 목표값으로 "직전 표시값→새 목표값"을 시간 기준 선형 보간해서
// 화면 갱신 자체도 매끄럽게 잇는다. alpha는 0.8까지 올려 원시값을 거의 그대로 따라가게 하되(최소한의 노이즈 방어만 남김),
// 보간 시간은 원시 이벤트 간격(~200ms)과 1:1로 맞춰서 다음 값이 도착하는 순간 직전에
// 보간이 끝나도록 했다 — 정지 구간도, 지연도 둘 다 최소화하는 조합.
function useMyLocationOverlay() {
  const [myPosition, setMyPosition] = useState<{ latitude: number; longitude: number } | null>(null);
  const [myBearing, setMyBearing] = useState(0);
  const emaBearingRef = useRef(0);
  const bearingFromRef = useRef(0);
  const bearingToRef = useRef(0);
  const bearingStartRef = useRef(Date.now());
  useEffect(() => {
    // cancelled 가드 — await 도중(특히 첫 await인 권한 확인)에 컴포넌트가 빨리
    // 언마운트되면(지도 Modal을 빠르게 열었다 닫는 등) cleanup 함수가 구독이 생기기도 전에
    // 먼저 실행되고, 뒤늦게 await가 풀리며 구독이 시작되면 그걸 정리할 방법이 없어 GPS/나침반
    // 센서가 화면이 닫힌 뒤에도 계속 돌아가는 누수가 생긴다 — 각
    // await 지점마다 취소 여부를 다시 확인해서 이미 취소됐으면 그 자리에서 바로 구독을 해제한다.
    let cancelled = false;
    let positionSub: Location.LocationSubscription | undefined;
    let headingSub: Location.LocationSubscription | undefined;
    let flushTimer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (cancelled || status !== 'granted') return; // GPS 폴링이 이미 전제하는 권한이라 요청 없이 상태만 확인
      const posSub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 5 },
        (loc) => setMyPosition({ latitude: loc.coords.latitude, longitude: loc.coords.longitude })
      );
      if (cancelled) { posSub.remove(); return; }
      positionSub = posSub;
      const headSub = await Location.watchHeadingAsync((h) => {
        // trueHeading이 -1이면 보정 전(자기장 센서 워밍업 중) — 그 경우 갱신 무시.
        if (h.trueHeading < 0) return;
        // ① EMA로 원시값 자체를 먼저 눌러서 노이즈 없는 목표값을 만든다.
        const emaDiff = ((h.trueHeading - emaBearingRef.current + 540) % 360) - 180;
        emaBearingRef.current = (emaBearingRef.current + emaDiff * HEADING_EMA_ALPHA + 360) % 360;
        // ② 지금 보간 중이던 지점(중간값)을 새 시작점으로 이어받아야 각도가 끊기지 않는다 —
        // 항상 이전 목표값에서 시작하면, 보간이 끝나기 전에 다음 목표값이 도착했을 때 되돌아갔다
        // 다시 가는 것처럼 보일 수 있다.
        const elapsed = Math.min(1, (Date.now() - bearingStartRef.current) / HEADING_INTERP_MS);
        const prevDiff = ((bearingToRef.current - bearingFromRef.current + 540) % 360) - 180;
        bearingFromRef.current = (bearingFromRef.current + prevDiff * elapsed + 360) % 360;
        bearingToRef.current = emaBearingRef.current;
        bearingStartRef.current = Date.now();
      });
      if (cancelled) { headSub.remove(); return; }
      headingSub = headSub;
      flushTimer = setInterval(() => {
        const t = Math.min(1, (Date.now() - bearingStartRef.current) / HEADING_INTERP_MS);
        const diff = ((bearingToRef.current - bearingFromRef.current + 540) % 360) - 180;
        setMyBearing((bearingFromRef.current + diff * t + 360) % 360);
      }, 33); // 약 30fps — 100ms 대비 스텝이 훨씬 촘촘해 눈에 띄는 끊김이 사라진다
    })().catch(() => {});
    return () => {
      cancelled = true;
      positionSub?.remove();
      headingSub?.remove();
      if (flushTimer) clearInterval(flushTimer);
    };
  }, []);

  const locationOverlay = myPosition
    ? {
        isVisible: true as const,
        position: myPosition,
        bearing: myBearing,
        image: require('../../../assets/images/location_dot.png'),
        imageWidth: 32,
        imageHeight: 32,
        subImage: require('../../../assets/images/location_arrow.png'),
        subImageWidth: 18,
        subImageHeight: 16,
        subAnchor: { x: 0.5, y: 1 },
      }
    : { isVisible: false as const };

  return { myPosition, locationOverlay };
}

// 좌표 배열의 bounding box에 맞춰 카메라를 이동 — DrivingMapCarousel/SingleRouteMapModal
// 공용. animateCameraWithTwoCoords엔 padding 옵션이 없어서, 경로
// bounding box 자체를 살짝 부풀려서 넘긴다 — 안 그러면 경로가 화면 가장자리에 딱 붙어
// 답답해 보인다. MIN_CAMERA_PAD_DEG는 아주 짧은 경로(bounding box가 거의
// 0)에서도 최소 여백을 보장.
function fitCameraToCoords(
  mapRef: React.RefObject<NaverMapViewRef | null>,
  coords: { lat: number; lng: number }[] | null | undefined,
  pivot: { x: number; y: number } = { x: 0.5, y: 0.38 },
) {
  if (!coords || coords.length < 2) return;
  const lats = coords.map((c) => c.lat);
  const lngs = coords.map((c) => c.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const latPad = Math.max((maxLat - minLat) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
  const lngPad = Math.max((maxLng - minLng) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
  mapRef.current?.animateCameraWithTwoCoords({
    coord1: { latitude: minLat - latPad, longitude: minLng - lngPad },
    coord2: { latitude: maxLat + latPad, longitude: maxLng + lngPad },
    pivot,
  });
}

// 자가용 후보 화면 — 네이버/카카오맵처럼 지도가 메인이고, 후보 카드들을 하단에 가로로
// 깔아 스와이프하면 지도 위 강조 경로가 같이 바뀐다(기존 세로 카드 목록에서
// 자가용만 이 방식으로 전환).
function DrivingMapCarousel({
  candidates, isCandidateCurrent, selectingIndex, isReadOnly, nowTick, onSelect,
}: {
  candidates: { candidate: RouteCandidate; index: number }[];
  isCandidateCurrent: (candidate: RouteCandidate) => boolean;
  selectingIndex: number | null;
  isReadOnly: boolean;
  nowTick: number;
  onSelect: (index: number, candidate: RouteCandidate) => void;
}) {
  const mapRef = useRef<NaverMapViewRef>(null);
  const mapReadyRef = useRef(false);
  const { myPosition, locationOverlay } = useMyLocationOverlay();

  // 처음엔 대표("현재 알림") 후보에 포커스 — 못 찾으면(극단적 상황) 0번째.
  const [focusedListIndex, setFocusedListIndex] = useState(() =>
    Math.max(0, candidates.findIndex(({ candidate }) => isCandidateCurrent(candidate)))
  );
  // 병합 로직으로 폴링마다 카드 수가 줄 수 있어(1~3장 유동) 범위를 벗어나면 클램프.
  const safeFocusedListIndex = Math.min(focusedListIndex, candidates.length - 1);

  const focusCamera = (listIndex: number) => {
    if (!mapReadyRef.current) return;
    fitCameraToCoords(mapRef, candidates[listIndex]?.candidate.coords);
  };

  // focusedCoords도 의존성에 넣어서, 포커스된 카드가 그대로여도(500m 이탈마다 재계산되는
  // 후보가 같은 옵션 그룹으로 유지된 경우) 경로 모양이 바뀌면 카메라도 같이 재조정된다
  // (인덱스만 의존하면 "같은 카드인데 경로가 바뀐" 케이스를 놓쳤음). candidates는
  // 매 렌더마다 새 배열이라 그대로 의존성에 넣으면 안 되고, 실제 좌표 배열 참조만 본다 —
  // 폴링으로 실제 데이터가 바뀔 때만 이 참조가 바뀐다(routeCandidatesStore가 불변 갱신).
  const focusedCoords = candidates[safeFocusedListIndex]?.candidate.coords;
  useEffect(() => {
    focusCamera(safeFocusedListIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeFocusedListIndex, focusedCoords]);

  const handleScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const newIndex = Math.round(e.nativeEvent.contentOffset.x / (CAROUSEL_CARD_WIDTH + CAROUSEL_CARD_GAP));
    if (newIndex >= 0 && newIndex < candidates.length && newIndex !== safeFocusedListIndex) {
      setFocusedListIndex(newIndex);
    }
  };

  // 출발/도착 좌표는 옵션(추천/최단시간/무료우선)과 무관하게 항상 동일 지점이라 후보 하나만
  // 있으면 된다 — 다만 무조건 candidates[0]만 보면, 그 후보의 coords가 비어있는 극단적
  // 케이스(경로선 렌더링 쪽에 이미 coords.length < 2 방어가 있다는 게 이 케이스가 실제로
  // 나올 수 있다는 방증)에서 출발/도착 핀이 겹치거나 아예 안 뜬다 — 좌표가 온전한 첫 후보를
  // 찾아 쓴다.
  const anchorCoords = candidates.find(({ candidate }) => (candidate.coords?.length ?? 0) >= 2)?.candidate.coords;
  const origin = anchorCoords?.[0];
  const destinationPoint = anchorCoords?.[anchorCoords.length - 1];

  return (
    <View style={{ flex: 1 }}>
      <NaverMapView
        ref={mapRef}
        style={{ flex: 1 }}
        isShowZoomControls={false}
        // 현위치 오버레이 — useMyLocationOverlay() 훅이 원(주 아이콘)+방향 화살표(보조
        // 아이콘) 조합을 만들어준다(정의부 주석 참고). locationTrackingMode(SDK 자동 추적)는
        // 안 쓰고(기본값 'None') position만 수동으로 넣는다 — 'Follow'/'Face' 트래킹모드는
        // 카메라까지 움직이려 해서 우리가 짠 경로 bounding box 카메라 로직과 충돌한다.
        locationOverlay={locationOverlay}
        onInitialized={() => {
          mapReadyRef.current = true;
          focusCamera(safeFocusedListIndex);
        }}
      >
        {candidates.map(({ candidate }, i) => {
          const coords = (candidate.coords ?? []).map((c) => ({ latitude: c.lat, longitude: c.lng }));
          if (coords.length < 2) return null;
          const isFocused = i === safeFocusedListIndex;
          return (
            <NaverMapPathOverlay
              key={candidate.route_id ?? i}
              coords={coords}
              color={isFocused ? DRIVING_ACTIVE_PATH_COLOR : DRIVING_INACTIVE_PATH_COLOR}
              width={isFocused ? 6 : 4}
              zIndex={isFocused ? 10 : 1}
              // 진행 방향 화살표 — 포커스된 경로에만 표시(비활성 회색 경로까지 화살표를 넣으면
              // 지저분해짐). patternImage가 경로 방향에 맞춰 자동 회전한다.
              {...(isFocused && {
                patternImage: require('../../../assets/images/route_arrow.png'),
                patternInterval: 60,
              })}
            />
          );
        })}
        {/* 네이버지도 자체 색상 관례(출발=초록/도착=빨강)와 통일. */}
        {origin && (
          <RouteEndpointMarker
            latitude={origin.lat}
            longitude={origin.lng}
            label="출발"
            symbol="green"
          />
        )}
        {destinationPoint && (
          <RouteEndpointMarker
            latitude={destinationPoint.lat}
            longitude={destinationPoint.lng}
            label="도착"
            symbol="red"
          />
        )}
      </NaverMapView>

      {/* 지도 컨트롤 버튼 — 캐러셀(하단)과 안 겹치게 지도 영역 우측 상단에 배치. */}
      <View style={styles.mapControls}>
        <TouchableOpacity
          style={styles.mapControlBtn}
          disabled={!myPosition}
          onPress={() => {
            if (!myPosition) return;
            mapRef.current?.animateCameraTo({ latitude: myPosition.latitude, longitude: myPosition.longitude, zoom: 17 });
          }}
        >
          <Feather name="crosshair" size={18} color={myPosition ? colors.foreground : colors.muted} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.mapControlBtn} onPress={() => focusCamera(safeFocusedListIndex)}>
          <Feather name="maximize" size={18} color={colors.foreground} />
        </TouchableOpacity>
      </View>

      {/* @gorhom/bottom-sheet의 BottomSheetFlatList/ScrollView는 "시트가 언제 드래그 우선권을
          가져갈지"를 콘텐츠의 Y축 스크롤 오프셋만 보고 판단한다(useScrollEventsHandlersDefault
          내부 로직 확인) — 가로 FlatList는 Y오프셋이 항상 0으로 고정돼 있어
          "콘텐츠가 항상 맨 위"로 오인되고 계속 시트가 드래그를 가로챈다. 그래서 BottomSheetFlatList로
          바꿔도 안 고쳐졌다. 대신 react-native-gesture-handler가 직접 주는 FlatList를 쓴다 —
          이건 @gorhom의 Y오프셋 판단 로직을 거치지 않고 RNGH 기본 중첩 제스처 우선순위(안쪽
          핸들러가 먼저 시도, 실패해야 바깥으로 전파)를 그대로 따르므로 지도와 동일하게 동작한다. */}
      <FlatList
        data={candidates}
        keyExtractor={({ index }) => String(index)}
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={CAROUSEL_CARD_WIDTH + CAROUSEL_CARD_GAP}
        decelerationRate="fast"
        style={styles.carousel}
        contentContainerStyle={styles.carouselContent}
        onMomentumScrollEnd={handleScrollEnd}
        renderItem={({ item: { candidate, index } }) => (
          <View style={{ width: CAROUSEL_CARD_WIDTH, marginRight: CAROUSEL_CARD_GAP }}>
            <CandidateCard
              candidate={candidate}
              isCurrent={isCandidateCurrent(candidate)}
              selecting={selectingIndex === index}
              disabled={isReadOnly || isDeadlinePassed(candidate, nowTick)}
              onPress={() => onSelect(index, candidate)}
            />
          </View>
        )}
      />
    </View>
  );
}

const TRANSIT_ROUTE_PATH_COLOR = colors.secondary; // ride_lane_legs 자체가 없는 예외 상황(구버전 캐시 등) 전용 단색 폴백(자가용 초록과 구분)
// 도보 구간의 실제 화면 색/모양은 아래 NaverMapPathOverlay에서 color를 'transparent'로
// 덮어쓰고 route_walk_dot.png 이미지만 보여주므로, 이 값 자체는 지도에 그려지지 않는다
// (세그먼트 객체의 color 필드를 채우기 위한 placeholder) — 실제 보이는 색은 그 PNG
// 파일 자체의 색(네이버지도 스타일 파란 점, #007AFF)을 바꿔야 바뀐다.
const WALK_ROUTE_PATH_COLOR = colors.personal;

// 대중교통 후보 카드의 "동선 보기" — 자가용(DrivingMapCarousel)과 달리 캐러셀 없이 이
// 후보 하나만 지도에 그린다. 도보(회색)와 노선별 승차 구간(막대바와 동일한
// 색 — SUBWAY는 공식 노선색, BUS는 유형색)을 색깔별로 나눠 그린다 — drawSegments 참고.
// SUBWAY의 환승 도보(역 구내)는 원본 ODsay 응답 자체에 좌표가 없어 앞뒤 구간을 잇는
// 직선으로 자연히 근사되지만, BUS/MIXED의 모든 도보(최초/환승/최종)는 maasRP가 실제
// 도로 기반 좌표를 이미 주므로 coord_segments로 그 경계를 받아 전부 회색 점선으로
// 그린다. TRANSIT_ROUTE_PATH_COLOR 단색 폴백은 ride_lane_legs
// 자체가 없는 구버전 캐시 등 예외 상황에만 쓰인다.

function SingleRouteMapModal({ candidate, destination, originName, onBack }: { candidate: RouteCandidate; destination: string; originName: string | null; onBack: () => void }) {
  const mapRef = useRef<NaverMapViewRef>(null);
  const { myPosition, locationOverlay } = useMyLocationOverlay();

  // SUBWAY/BUS 공통 — 승차 구간 좌표를 후보 계산 시점에 안 실어보낸다(loadLane 지연
  // 로딩) — 이 화면이 열릴 때(=유저가 실제로 "동선 보기"를 눌렀을 때)만 온디맨드로
  // 받아온다. 응답은 요청 legs와 길이·순서가 항상 같다(실패한 leg는 null) — 색은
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
    journeysApi.getSubwayRouteShape(legs)
      .then((res) => {
        const result = res.data?.legs ?? [];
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

    if (candidate.coord_segments && candidate.coord_segments.length > 0) {
      // BUS/MIXED 일반형 — coords를 coord_segments 순서대로 그대로 잘라나가며,
      // WALK는 바로 그리고 RIDE는 같은 순번의 rideLegs로 교체한다(실패/미도착 시 저밀도
      // 원본 좌표로 폴백 — 온디맨드 조회가 없거나 실패해도 그 구간만 거칠게라도 보여줌).
      let offset = 0;
      let rideIdx = 0;
      for (const seg of candidate.coord_segments) {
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
  }, [candidate.coords, candidate.coord_segments, candidate.walk_to_board_point_count, candidate.walk_from_alight_point_count, legs, rideLegs]);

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
  // 좌표가 없고 이름만 있다(동선 보기 지연 로딩 설계).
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
        // leg i+1(갈아탈 구간)은 각자 독립적인 ODsay loadLane 호출로 따로 받아온
        // 좌표라, leg i의 끝점이 leg i+1이 실제로 그려지는 시작점과 다를 수 있다(색은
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
    style.dotted ? [styles.timelineLineWalk, { borderLeftColor: style.color }] : { backgroundColor: style.color },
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

  // edge(= 다음 노드까지 이어지는 구간) 내용 — 도보는 소요시간 한 줄, 승차는 기존
  // 실시간 도착정보 카드를 그대로 재사용한다.
  const renderTimelineEdgeContent = (edge: TimelineEdge | null) => {
    if (!edge) return null;
    if (edge.kind === 'walk') {
      if (edge.durationMin <= 0 && !edge.exitLabel) return null;
      const exit = edge.exitLabel;
      // distance_meter는 maasRP 기반 도보에만 있다(시간표 기반 지하철 단독 후보는 거리
      // 소스가 없어 null) — 없으면 네이버처럼 거리 없이 분만 보여준다.
      const walkText = edge.durationMin > 0
        ? edge.distanceMeter != null ? `도보 ${edge.distanceMeter}m · ${edge.durationMin}분` : `도보 ${edge.durationMin}분`
        : null;
      return (
        <Text style={styles.sheetWalkText}>
          {exit && (
            <>
              {exit.stationName} <Text style={styles.exitNoText}>{exit.exitNo}</Text>번 출구{exit.preposition}{'\n'}
            </>
          )}
          {walkText}
        </Text>
      );
    }
    const arr = legArrivals[edge.legIndex];
    return (
      <>
        {arr && arr.arrival_times.length > 0 && (
          <View style={[styles.sourceBadge, arr.source === 'REALTIME' ? styles.sourceBadgeLive : styles.sourceBadgeStatic]}>
            <Text style={styles.sourceBadgeText}>{arr.source === 'REALTIME' ? '실시간' : '시간표'}</Text>
          </View>
        )}
        {arr && arr.arrival_times.length > 0 ? (
          // 네이버지도 참고 — 가로 가운뎃점 나열 대신 역마다 한 줄(절대 시각 + 상대
          // 분)씩 세로로 쌓는다. 카드 배경으로 묶어 "다음 몇 대"가 한눈에 들어오게.
          <View style={styles.sheetLegArrivalCard}>
            {arr.arrival_times.slice(0, 2).map((t, ti, arrSlice) => {
              const dest = arr.arrival_destinations[ti];
              const stops = arr.stops_remaining[ti];
              // 행마다 노선이 다를 수 있다(742/752/040처럼 대체 가능한 노선을 도착시각순으로
              // 병합해서 보여주므로, leg 대표값(line_name/bus_type/bus_lane_color)이 아니라
              // 그 행 고유의 값을 써야 한다 — 대체 노선이 서로 다른 유형(간선/지선 등)이면
              // leg 대표값으로는 라벨/색이 틀어진다(2026-11-08, 실제 지적받은 버그).
              const rowBusNo = arr.arrival_line_names[ti];
              const rowBusType = arr.arrival_bus_types[ti];
              const rowBusLaneColor = arr.arrival_bus_lane_colors[ti];
              return (
                <View key={ti} style={[styles.sheetLegArrivalCardRow, ti === arrSlice.length - 1 && styles.sheetLegArrivalCardRowLast]}>
                  {/* 네이버지도 참고(2026-11-06) — "급한 정도"를 나타내는 정보(노선번호/N분/
                      정류장)는 왼쪽에 몰아서 한눈에 스캔되게 하고, 절대 시각/행선지처럼
                      부가적인 정보만 오른쪽에 둔다. */}
                  <View style={styles.sheetLegArrivalLeft}>
                    {edge.leg.mode === 'BUS' && rowBusNo ? (
                      <>
                        <BusTypeBadge busType={rowBusType} busLaneColor={rowBusLaneColor} />
                        <Text style={styles.busNumberBadgeText}>{rowBusNo}</Text>
                      </>
                    ) : null}
                    <Text style={styles.sheetLegArrivalMinutes}>{formatMinutesUntil(t)}</Text>
                    {/* GBIS/TAGO/서울 도착정보 API에 이미 포함된 필드(locationNo/arrprevstationcnt/arrmsg)를
                        그대로 가져온 값 — 버스 전용, 지하철은 항상 null(bus_realtime_arrival.py 참고). */}
                    {stops != null && <Text style={styles.sheetLegArrivalStops}> {stops}정류장</Text>}
                    {dest && <Text style={styles.sheetLegArrivalDestination}> {dest}행</Text>}
                  </View>
                  <Text style={styles.sheetLegArrivalClock}>{formatBoardingClock24(t)}</Text>
                </View>
              );
            })}
          </View>
        ) : arrivalLoading ? (
          // 최초 응답이 오기 전엔 legArrivals가 빈 배열이라 arr가 전부 undefined다 —
          // 이 구분 없이는 응답 대기 중에도 아래 문구들이 잘못 한 번 깜빡인다.
          <ActivityIndicator size="small" color={colors.muted} />
        ) : arr?.source === 'ENDED' ? (
          // 소스가 명시적으로 확정한 "오늘 운행 종료"(서울 headerCd=8, GBIS flag=="STOP")만 이 문구를 쓴다(2026-10-28).
          <Text style={styles.sheetLegEmpty}>운행 종료</Text>
        ) : arr?.source === 'WAITING' ? (
          // 소스 호출은 성공했지만 도착 예정 시각이 아직 계산 안 됨(서울 "출발대기",
          // GBIS RUN/PASS/WAIT+predictTimeSec 없음) — 운행 종료가 아니라 아직 추적이 안 됐을 뿐이다.
          <Text style={styles.sheetLegEmpty}>출발대기</Text>
        ) : (
          // leg 자체가 null — 조회 자체가 실패한 경우(노선/정류장 매칭 불가, 소스 API
          // 장애 등). "운행 종료"로 단정하지 않는다 — 실제로 운행 중인데 우리 쪽 조회
          // 문제로 null이 온 사례가 있었다(2026-10-28, 서울 버스 순환 노선 ord 캐시 버그).
          <Text style={styles.sheetLegEmpty}>실시간 정보 없음</Text>
        )}
        {/* 네이버지도 참고 — "N개 정류장/역 이동 · M분". stops가 승차/하차 2개뿐이어도(바로
            다음 정류장/역으로 직행) 라벨 자체는 보여준다(예: "1개 역 이동") — stops가
            있다는 것 자체가 정차역 데이터가 있다는 뜻이고, 2개뿐인 건 "중간 정차역이 0개"라는
            유효한 정보다. 펼치기(화살표)는 실제로 보여줄 중간역이 있을 때만(length > 2) 단다. */}
        {edge.leg.stops && edge.leg.stops.length >= 2 && (
          edge.leg.stops.length > 2 ? (
            <TouchableOpacity
              style={styles.stopsToggleRow}
              onPress={() => toggleStopsExpanded(edge.legIndex)}
              hitSlop={6}
            >
              <Text style={styles.stopsToggleText}>
                {edge.leg.stops.length - 1}개 {edge.leg.mode === 'BUS' ? '정류장' : '역'} 이동 · {edge.durationMin}분
              </Text>
              <Feather name={expandedLegs.has(edge.legIndex) ? 'chevron-up' : 'chevron-down'} size={14} color={colors.mutedForeground} />
            </TouchableOpacity>
          ) : (
            <View style={styles.stopsToggleRow}>
              <Text style={styles.stopsToggleText}>
                {edge.leg.stops.length - 1}개 {edge.leg.mode === 'BUS' ? '정류장' : '역'} 이동 · {edge.durationMin}분
              </Text>
            </View>
          )
        )}
      </>
    );
  };

  // 네이버지도 참고 — 3단계 스냅포인트. 0(머리만, 텍스트/FAB 없음) → 1(50%, 텍스트+FAB) →
  // 2(80%, 텍스트+FAB). 끝까지 내리면(enablePanDownToClose) index가 -1이 되어 시트 자체가
  // 사라진다 — 콘텐츠/FAB 렌더링 조건(sheetIndex > 0 / sheetIndex !== -1)에 그대로 반영한다.
  const sheetRef = useRef<BottomSheet>(null);
  // 기본 진입 높이는 1(50%) — 0(머리만)으로 열면 유저가 매번 직접 끌어올려야 해서 불편하다는 피드백.
  const [sheetIndex, setSheetIndex] = useState(1);
  const sheetSnapPoints = useMemo(() => ['6%', '50%', '90%'], []);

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

  return (
    <Modal visible animationType="slide" onRequestClose={onBack} statusBarTranslucent>
      {/* RN Modal은 GestureHandlerRootView(app/_layout.tsx) 바깥의 별도 네이티브 뷰 계층에
          렌더링돼서, 그 안의 BottomSheet 드래그 제스처가 먹통이 된다 — Modal 콘텐츠 자체를
          다시 한번 감싸야 한다(잘 알려진 RNGH+Modal 함정). */}
      <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'bottom']}>
        <RouteCandidatesHeader onBack={onBack} destination={destination} />
        <View style={{ flex: 1 }}>
          <NaverMapView ref={mapRef} style={{ flex: 1 }} isShowZoomControls={false} locationOverlay={locationOverlay} onInitialized={refit}>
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
              <StationMarker key={`${m.name}-${i}`} latitude={m.lat} longitude={m.lng} name={m.name} color={m.color} mode={m.mode} />
            ))}
            {origin && <RouteEndpointMarker latitude={origin.lat} longitude={origin.lng} label="출발" symbol="green" />}
            {destinationPoint && (
              <RouteEndpointMarker latitude={destinationPoint.lat} longitude={destinationPoint.lng} label="도착" symbol="red" />
            )}
          </NaverMapView>

          {loadingRideCoords && (
            <View style={styles.routeShapeLoadingBadge}>
              <ActivityIndicator size="small" color={colors.secondary} />
              <Text style={styles.routeShapeLoadingText}>실제 경로 불러오는 중...</Text>
            </View>
          )}

          <View style={styles.mapControls}>
            <TouchableOpacity
              style={styles.mapControlBtn}
              disabled={!myPosition}
              onPress={() => {
                if (!myPosition) return;
                mapRef.current?.animateCameraTo({ latitude: myPosition.latitude, longitude: myPosition.longitude, zoom: 17 });
              }}
            >
              <Feather name="crosshair" size={18} color={myPosition ? colors.foreground : colors.muted} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.mapControlBtn} onPress={refit}>
              <Feather name="maximize" size={18} color={colors.foreground} />
            </TouchableOpacity>
          </View>

          {/* 실시간 도착정보 바텀시트(네이버지도 참고) — 승차+환승역마다 한 줄씩.
              enablePanDownToClose는 일부러 안 쓴다 — 끝까지 내리면 index가 -1(완전히
              unmount)이 되어 그 자리를 가로챌 게 없어져 안드로이드 시스템 제스처(홈/뒤로가기)로
              새는 사고가 실제로 있었다. '6%'를 바닥으로 고정해 핸들은 항상 남아있고, 언제든
              다시 끌어올릴 수 있다(네이버지도도 1단계에서 핸들 자체는 안 사라짐). */}
          {legsForArrival.length > 0 && (
            <BottomSheet
              ref={sheetRef}
              index={1}
              snapPoints={sheetSnapPoints}
              onChange={setSheetIndex}
              enableDynamicSizing={false}
              handleIndicatorStyle={styles.sheetIndicator}
              backgroundStyle={styles.sheetBackground}
            >
              {/* 1단계(머리만)에서는 네이버지도처럼 텍스트가 아예 없다 — sheetIndex > 0일 때만 렌더. */}
              {sheetIndex > 0 && (
                <BottomSheetScrollView contentContainerStyle={styles.sheetContent} showsVerticalScrollIndicator={false}>
                  {/* 목록 화면 카드 상단부 그대로 재현 — 어느 경로를 보고 있는지 스크롤 중에도 기억하기 쉽게 */}
                  <View style={styles.card}>
                    <View style={styles.cardTop}>
                      <View style={styles.cardTopLeft}>
                        <Text style={styles.durationText}>{formatDurationMin(candidate.duration_sec)}</Text>
                        <Text style={styles.separator}>|</Text>
                        <Text style={styles.arrivalText}>{formatArrivalClock(candidate.arrival_time)}</Text>
                      </View>
                      <View style={styles.badgeRow}>
                        {priorityLabels.map((label) => (
                          <View key={label} style={styles.reasonBadge}>
                            <Text style={styles.reasonBadgeText}>{label}</Text>
                          </View>
                        ))}
                      </View>
                    </View>
                    <View style={styles.prepRow}>
                      <Text style={styles.prepText}>준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
                      {candidate.departure_deadline && (
                        <>
                          <Feather name="arrow-right" size={10} color={colors.muted} />
                          <Text style={[styles.prepText, styles.deadlineText]}>출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
                        </>
                      )}
                    </View>
                    <SegmentBar segments={candidate.segments ?? []} />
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
                      <View key={i} style={styles.timelineRow}>
                        <View style={styles.timelineNodeCol}>
                          <View style={[styles.timelineIconCircle, { backgroundColor: icon.color }]}>
                            <MaterialIcons name={icon.name} size={12} color={colors.inverseText} />
                          </View>
                          <View style={line} />
                        </View>
                        <View style={styles.timelineContent}>
                          <Text style={styles.timelineNodeLabel}>{timelineNodeLabel(row.node)}</Text>
                          {arsId && <Text style={styles.timelineArsIdText}>{arsId}</Text>}
                          {directionLabel && <Text style={styles.timelineDirectionLabel}>{directionLabel}</Text>}
                          {fastTransferLabel && <Text style={styles.timelineDirectionLabel}>{fastTransferLabel}</Text>}
                          {edgeContent && <View style={styles.timelineEdgeContent}>{edgeContent}</View>}
                        </View>
                      </View>
                    );
                    // 펼쳐진 ride edge면 board 행 바로 아래에 중간 정류장/역을 점으로 나열한다
                    // (네이버지도 참고) — 승차/하차역은 이미 각자 행으로 표시 중이라 양끝 제외.
                    // 선은 ride edge와 동일한 색으로 끊김없이 이어서 alight 행 아이콘까지 연결한다.
                    if (row.edge?.kind === 'ride' && expandedLegs.has(row.edge.legIndex) && row.edge.leg.stops) {
                      const rideStyle = timelineEdgeStyle(row.edge);
                      const stopRows = row.edge.leg.stops.slice(1, -1).map((stop, si) => (
                        <View key={`${i}-stop-${si}`} style={styles.timelineRow}>
                          <View style={styles.timelineNodeCol}>
                            {/* 선을 이 행의 전체 높이(0~bottom)에 걸쳐 절대좌표로 한 번에 그려서,
                                점의 위치와 무관하게 항상 이어지게 한다 — 점을 텍스트 중앙에 맞추려고
                                박스 안에서 가운데 정렬하면(점 앞뒤로 생기는 여백) 그 여백만큼 선이
                                끊겨 보이던 문제를 없앤다(네이버지도 참고, 점이 선 안에 파묻힌 모양). */}
                            <View style={[timelineLineStyle(rideStyle, false), styles.intermediateLineFull]} />
                            <View style={styles.intermediateStopDotRow}>
                              <View style={styles.intermediateStopDot} />
                            </View>
                          </View>
                          <View style={styles.intermediateStopContent}>
                            <Text style={styles.intermediateStopText}>{stop.name}</Text>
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

          {/* 새로고침 FAB — BottomSheet/BottomSheetFooter 내부 계산을 전부 걷어내고, 리스트
              화면(arrivalFab)과 똑같이 화면 루트에 고정 좌표로 얹는다. 시트 높이에 맞춰
              위치를 쫓아가게 하려던 이전 시도들(퍼센트 계산, BottomSheetFooter)이 전부
              드래그 중 간헐적 재계산 때문에 버튼이 떨리는 원인이었다 — 아예 시트와 무관한
              고정 좌표로 두면 그 결합 자체가 없어져 떨릴 이유가 없다. */}
          {legsForArrival.length > 0 && sheetIndex > 0 && (
            <TouchableOpacity
              style={styles.arrivalFabFixed}
              onPress={refreshArrivals}
              disabled={arrivalRefreshing}
              hitSlop={8}
            >
              {arrivalRefreshing ? (
                <ActivityIndicator size="small" color={colors.secondary} />
              ) : (
                <>
                  <Ionicons name="reload-outline" size={28} color={colors.secondary} />
                  {arrivalCountdown != null && (
                    <View style={styles.arrivalFabCountdownOverlay} pointerEvents="none">
                      <Text style={styles.arrivalFabCountdownText}>{arrivalCountdown}</Text>
                    </View>
                  )}
                </>
              )}
            </TouchableOpacity>
          )}
        </View>
      </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  routeShapeLoadingBadge: {
    position: 'absolute', top: 16, left: 16,
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: colors.card, borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 8,
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3,
  },
  routeShapeLoadingText: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground },
  stationPill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3,
    backgroundColor: colors.card, borderRadius: 10, borderWidth: 1.2,
    paddingHorizontal: 6,
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.2, shadowRadius: 2, elevation: 2,
  },
  stationPillText: { fontSize: 9, fontWeight: '700', color: colors.foreground, flexShrink: 1 },
  mapControls: { position: 'absolute', top: 16, right: 16, gap: 10 },
  mapControlBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
  },
  headerBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '600', color: colors.foreground, flex: 1, textAlign: 'center' },
  emptyContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 },
  emptyText: { fontSize: 14, color: colors.mutedForeground, textAlign: 'center', lineHeight: 20 },
  // "경로 없음 확정" 상황은 지각 위험을 알리는 거라 다른 두 상태보다 톤을 세게 준다
  emptyTextWarning: { color: colors.destructive, fontWeight: '600' },
  navigateLateButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    marginTop: 16, paddingVertical: 12, paddingHorizontal: 20,
    backgroundColor: colors.inverseSurface, borderRadius: 24, minWidth: 180,
  },
  navigateLateButtonText: { fontSize: 14, fontWeight: '600', color: colors.inverseText },
  navigateLateIcon: { width: 18, height: 18, borderRadius: 4 },
  tabsRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
  },
  tabItem: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14,
    backgroundColor: colors.input,
  },
  tabItemActive: { backgroundColor: colors.inverseSurface },
  tabText: { fontSize: 13, fontWeight: '600', color: colors.mutedForeground },
  tabTextActive: { color: colors.inverseText },
  sortRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
  },
  sortChip: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14,
    borderWidth: 1, borderColor: colors.border,
  },
  sortChipActive: { borderColor: colors.personal, backgroundColor: colors.personalTint },
  sortChipText: { fontSize: 12, fontWeight: '600', color: colors.mutedForeground },
  sortChipTextActive: { color: colors.personal },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  carousel: { position: 'absolute', left: 0, right: 0, bottom: 20 },
  carouselContent: { paddingHorizontal: 20 },
  card: {
    backgroundColor: colors.input, borderRadius: 16,
    paddingHorizontal: 16, paddingVertical: 14,
    marginBottom: 12,
  },
  // 채택(현재 알림) 카드 — 굵은 파란 테두리로 한눈에 구분
  cardCurrent: { borderWidth: 2, borderColor: colors.personal, backgroundColor: colors.personalTint },
  // 미채택 후보 카드 — 연한 회색 테두리로 서브 카드임을 표시
  cardOther: { borderWidth: 1, borderColor: colors.border },
  // READY가 아니게 되어(DEPARTING 이후) 더 이상 대표 경로를 바꿀 수 없는 상태 — 탭 자체가
  // 막혀있다는 걸 흐린 카드로 시각적으로 알림
  cardDisabled: { opacity: 0.5 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  cardTopLeft: { flexDirection: 'row', alignItems: 'baseline', flexShrink: 1 },
  durationText: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  arrivalText: { fontSize: 13, fontWeight: '600', color: colors.mutedForeground },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  currentBadge: { backgroundColor: colors.personal, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  currentBadgeText: { fontSize: 11, fontWeight: '700', color: colors.inverseText },
  reasonBadge: { backgroundColor: colors.border, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  reasonBadgeText: { fontSize: 11, fontWeight: '600', color: colors.mutedForeground },
  prepRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 10, flexWrap: 'wrap' },
  prepText: { fontSize: 12, color: colors.mutedForeground, fontWeight: '500' },
  // SegmentBar가 없는 자가용 카드 전용 — 막대바가 차지하던 공간을 대신 채우도록 두 줄, 큰 글씨.
  prepColumn: { gap: 4, marginBottom: 10 },
  prepTextLarge: { fontSize: 14, color: colors.mutedForeground, fontWeight: '600' },
  // "출발 마감"은 지각 마지노선이라 준비 시작보다 더 눈에 띄게(빨간 계열, 굵게)
  deadlineText: { color: colors.destructive, fontWeight: '700' },
  segmentBar: {
    flexDirection: 'row', height: 28, borderRadius: 14,
    overflow: 'hidden', marginTop: 8, marginBottom: 10,
  },
  segment: {
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 2,
  },
  segmentText: { fontSize: 10, fontWeight: '700' },
  // 지하철 = 레일(위아래 실선), 버스 = 차선(위아래 점선) — segmentColor만으로는 구분 안 돼서.
  // 위아래 가장자리에 바짝 붙여 숫자와 여백을 확보하고, 숫자(불투명 흰색)보다 옅게 해서
  // 숫자가 더 눈에 띄게 한다.
  segmentAccentLine: {
    position: 'absolute', left: 3, right: 3, height: 0,
    borderTopWidth: 1.5, borderColor: 'rgba(255,255,255,0.35)',
  },
  segmentDashRow: {
    position: 'absolute', left: 3, right: 3, height: 1.5,
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  segmentDash: { width: 3, height: 1.5, borderRadius: 1, backgroundColor: 'rgba(255,255,255,0.4)' },
  routeSummary: { marginTop: 10, marginBottom: 4, gap: 4, position: 'relative' },
  // 승차~하차 아이콘을 잇는 세로선(네이버지도 참고, 2026-11-08) — 아이콘(16) 중심에
  // 맞춰 left:7(선 두께 2 기준)·top/bottom:8(아이콘 높이의 절반)로 첫/마지막 아이콘
  // 중심에서 시작·끝난다.
  routeSummarySpine: { position: 'absolute', left: 7, top: 8, bottom: 8, width: 2, backgroundColor: colors.border },
  routeSummaryLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // 승차/환승 지점 로고 아이콘(2026-11-08, "색깔 점" 대체) — RouteNodeIcon에서 사용.
  routeSummaryIconCircle: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  // 아이콘 바로 옆, 역/정류장 이름 앞의 고정폭 라벨 자리(네이버지도 참고, 2026-11-08) —
  // SUBWAY는 LineNameSpan(노선명), 하차는 "하차" 라벨, BUS는 비워둬서(대표색을 안 쓰기로
  // 한 결정과 동일한 이유) 셋 다 이름 시작 위치가 항상 맞는다.
  routeSummaryLabelZone: { minWidth: 38 },
  routeSummaryLabelText: { fontSize: 14, fontWeight: '700' },
  // 최종 하차 지점 — 아이콘 자리에 승차/환승 로고와 같은 크기의 회색 도넛(테두리만)
  // 아이콘을 두고, "하차" 글자는 옆 라벨존으로 옮겨 노선명과 동일한 자리에 놓는다.
  routeSummaryAlightIcon: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: colors.muted, backgroundColor: colors.card },
  routeSummaryAlightLabel: { fontSize: 14, fontWeight: '700', color: colors.mutedForeground },
  routeSummaryText: { fontSize: 14, color: colors.foreground, fontWeight: '500', flexShrink: 1 },
  // 아이콘(16) + gap(6) + 라벨존(38) + gap(6)만큼 들여써서 위 역/정류장 이름 텍스트와
  // 시작 위치를 맞춘다(라벨존 폭이 아니라 이름 시작 위치 기준 — 2026-11-08, 라벨존
  // 신설 전엔 아이콘+gap만큼만 들여썼는데 그대로 두면 이름보다 왼쪽에서 시작해 지저분해
  // 보였음).
  routeSummaryDirection: { fontSize: 11, color: colors.mutedForeground, marginLeft: 66, marginTop: -1 },
  routeSummaryBoardingTime: { color: colors.destructive, fontWeight: '700' },
  // 버스 노선 한 줄(유형 배지 + 번호) — 위 routeSummaryDirection과 동일한 들여쓰기.
  busLineRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 66, marginTop: -1 },
  // 버스 유형(간선/지선 등) 배지 — BusTypeBadge/타임라인 승차 카드 공용.
  busTypeBadge: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 },
  busTypeBadgeText: { fontSize: 11, color: colors.inverseText, fontWeight: '700' },
  // 버스 번호 — 유형은 배지가 보여주므로 검은 글씨로 통일(카카오맵 참고, 2026-11-08).
  busLineNumberText: { fontSize: 11, color: colors.foreground, fontWeight: '700' },
  routeSummaryDirectionInline: { fontSize: 11, color: colors.mutedForeground, fontWeight: '500' },
  // 실시간 도착정보 바텀시트(SingleRouteMapModal, 네이버지도 참고) — 전용 스타일.
  sheetIndicator: { backgroundColor: colors.muted, width: 36 },
  sheetBackground: { backgroundColor: colors.card, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  sheetContent: { paddingHorizontal: 20, paddingBottom: 24 },
  // 세로 타임라인(네이버지도 참고) — 행마다 [아이콘+연결선 노드][내용]을 가로로 배치.
  // 아이콘은 항상 행의 맨 위(라벨 줄과 같은 높이)에 고정하고, 선은 아이콘 아래부터
  // 다음 행 아이콘 자리까지(이 행의 내용+여백 전체) 한 번에 그린다 — 이렇게 하면
  // 구간 하나를 정확히 한 선(한 행)이 전담해서, 경계가 두 선의 이음매로 어긋날 일이 없다.
  timelineRow: { flexDirection: 'row' },
  timelineNodeCol: { width: 24, alignItems: 'center' },
  timelineLine: { width: 2, flexGrow: 1 },
  // 도보 구간 = 회색 점선(테두리 트릭 — backgroundColor로는 점선을 못 그림), 승차 구간 = 노선색 실선.
  timelineLineWalk: { width: 0, borderLeftWidth: 2, borderStyle: 'dotted', borderLeftColor: colors.muted },
  timelineLineHidden: { opacity: 0 }, // 마지막 행(도착)은 아래로 이어질 선이 없음
  timelineIconCircle: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  timelineContent: { flex: 1, paddingLeft: 10, marginBottom: 18 },
  // 노드 라벨(출발/승차/하차/도착) — lineHeight를 아이콘 높이(22)와 맞춰 아이콘과 같은
  // 줄에 있는 것처럼 보이게 한다. 그 아래 edge 내용(도보 N분/도착정보 카드)은 별도 여백으로 분리.
  timelineNodeLabel: { fontSize: 14, lineHeight: 22, fontWeight: '700', color: colors.foreground },
  timelineDirectionLabel: { fontSize: 12, color: colors.mutedForeground, marginTop: 2 },
  // 정류장 ARS 번호(네이버지도 참고, 2026-11-08) — 승차/하차 이름 바로 아래, 다른 보조
  // 라벨보다도 더 작게(부가정보 중에서도 가장 덜 중요).
  timelineArsIdText: { fontSize: 11, color: colors.mutedForeground, marginTop: 1 },
  timelineEdgeContent: { marginTop: 6, gap: 4 },
  sheetWalkText: { fontSize: 12, color: colors.mutedForeground, fontWeight: '600' },
  // "N개 정류장/역 이동" 토글(네이버지도 참고) — 실시간 도착정보 카드 바로 아래, 승차
  // edge 콘텐츠의 마지막 줄.
  stopsToggleRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  stopsToggleText: { fontSize: 12, color: colors.mutedForeground, fontWeight: '600' },
  // 펼쳤을 때 나열되는 중간 정류장/역 한 줄. 큰 아이콘(22) 대신 작은 점을 쓰므로 콘텐츠도
  // 더 좁은 여백으로 촘촘하게 쌓는다. 점과 이름 텍스트가 같은 높이(18)를 공유해야
  // 수평이 맞는다 — timelineNodeLabel이 아이콘(22) 높이에 lineHeight를 맞추는 것과 동일한
  // 원리(그 기법 없이 점만 top-align, 텍스트만 자체 줄높이로 두면 서로 어긋난다). 흰 테두리
  // 없이 점 색만으로 선 위에 바로 얹고(테두리가 있으면 그 폭만큼 선이 끊겨 보임),
  // paddingBottom을 짧게 둬서 점 사이 선이 듬성듬성해 보이지 않게 촘촘히 쌓는다(네이버지도 참고).
  // 행의 전체 세로 범위(0~bottom)를 절대좌표로 덮는 선 — 점의 위치나 패딩과 무관하게 항상
  // 꽉 차있어서, 점을 올려둬도(아래 intermediateStopDotRow) 선이 끊기지 않는다.
  intermediateLineFull: { position: 'absolute', top: 0, bottom: 0, alignSelf: 'center' },
  intermediateStopDotRow: { height: 18, alignItems: 'center', justifyContent: 'center' },
  intermediateStopDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors.mutedForeground },
  intermediateStopContent: { flex: 1, paddingLeft: 10, paddingBottom: 16 },
  intermediateStopText: { fontSize: 13, lineHeight: 18, color: colors.foreground, fontWeight: '500' },
  // 출구 번호 강조(네이버지도 참고) — 나머지 회색 텍스트 사이에서 바로 눈에 띄게 포인트 컬러+굵게.
  exitNoText: { color: colors.exitHighlight, fontWeight: '800' },
  // 역마다 다음 열차들을 세로로 쌓는 카드 — 한 줄에 절대 시각(좌)과 상대 분(우)을 나눠 배치.
  sheetLegArrivalCard: { backgroundColor: colors.input, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 4 },
  sheetLegArrivalCardRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  sheetLegArrivalCardRowLast: { borderBottomWidth: 0 },
  sheetLegArrivalLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  // 버스 번호 — 유형은 BusTypeBadge가 보여주므로 검은 글씨로 통일(2026-11-08, 카카오맵 참고).
  busNumberBadgeText: { fontSize: 13, fontWeight: '800', color: colors.foreground },
  sheetLegArrivalClock: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  sheetLegArrivalMinutes: { fontSize: 14, fontWeight: '700', color: colors.destructive },
  sheetLegArrivalStops: { fontSize: 13, fontWeight: '500', color: colors.foreground },
  sheetLegArrivalDestination: { fontSize: 13, fontWeight: '500', color: colors.foreground },
  sheetLegEmpty: { fontSize: 12, color: colors.muted },
  arrivalFabCountdownOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  arrivalFabCountdownText: { fontSize: 11, fontWeight: '700', color: colors.secondary, textAlign: 'center' },
  // 상세(동선 보기) 화면 전용 — 시트 높이와 무관하게 화면에 고정된 좌표.
  arrivalFabFixed: {
    position: 'absolute', right: 16, bottom: 34, zIndex: 9999, elevation: 10,
    width: 50, height: 50, borderRadius: 25, backgroundColor: colors.card,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4,
  },
  sourceBadge: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
  sourceBadgeLive: { backgroundColor: colors.realtimeTint },
  sourceBadgeStatic: { backgroundColor: colors.staticTint },
  sourceBadgeText: { fontSize: 10, fontWeight: '700', color: colors.foreground },
  divider: { height: 1, backgroundColor: colors.border, marginTop: 4, marginBottom: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  metaRowRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  viewRouteBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.secondaryTint, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4,
  },
  viewRouteBtnText: { fontSize: 11, fontWeight: '700', color: colors.secondary },
  metaText: { fontSize: 12, color: colors.mutedForeground },
  separator: { fontSize: 12, color: colors.muted, marginHorizontal: 6 },
  footnote: { fontSize: 11, color: colors.mutedForeground, textAlign: 'center', marginTop: 4 },
});
