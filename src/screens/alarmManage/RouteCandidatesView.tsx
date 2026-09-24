import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { createJourneysApi, type RouteCandidate, type RouteSegment } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { type TransitPriorityType } from '@/src/api/members';
import { alarmService } from '@/src/services/alarmService';
import { emitAlarmLocationUpdate, subscribeAlarmLocationUpdate, subscribeSecondAlarmDelivered } from '@/src/services/alarmEvents';
import { getSubwayLineColor, getBusTypeColor, getBusTypeLabel, formatSubwayLineName } from '@/src/utils/subwayLineColors';
import { Feather } from '@expo/vector-icons';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import {
  NaverMapMarkerOverlay,
  NaverMapPathOverlay,
  NaverMapView,
  type NaverMapViewRef,
} from '@mj-studio/react-native-naver-map';
import { FlatList } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Location from 'expo-location';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();

// 정렬 옵션 — GoNow TransitPriorityType 3종과 1:1 대응(대중교통 전용, 네이버 지도의
// "최적경로순"/"빠른도착순"은 도입 안 함, 2026-09-10). 자가용은 옵션이 3개 고정 카드라
// 정렬 개념 자체가 없다(RouteCandidatesView 본문의 isDriving 분기 참고, 2026-09-23).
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
// 넣으면 컴파일 타임에 막히게 한다(런타임 NaN 비교로 새는 걸 방지, 2026-09-10).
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
// 대표가 다시 뽑힌다(2026-09-10, TransitType/PriorityType override 정책 폐기).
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

// 구간 하나의 막대 색 — SUBWAY는 노선 공식색, BUS는 유형별 색(간선/지선/마을 등, 2026-09-09 —
// 노선번호엔 공식색이 없어서 ODsay lane.type으로 매김), DRIVING은 고정 색(2026-09-22 — 자가용은
// 노선 개념이 없어 항상 구간 1개뿐이라 매핑표가 필요 없음), 도보 계열(WALK/TRANSFER_WALK)은 중립 회색.
function segmentColor(seg: RouteSegment): string {
  if (seg.type === 'SUBWAY') return getSubwayLineColor(seg.line_name);
  if (seg.type === 'BUS') return getBusTypeColor(seg.bus_type);
  if (seg.type === 'DRIVING') return '#30D158';
  return '#D1D1D6';
}

// 점선 밀도(px) — 세그먼트 실측 폭을 이 값으로 나눠 점 개수를 정하므로, 막대가 길어지면
// 점도 자동으로 늘어난다. RN의 borderStyle:'dashed'는 실기기(안드로이드)에서 한쪽 변만
// 있을 때 실선으로 그려지는 걸 확인해(2026-09-17) 직접 점을 그리는 방식으로 바꿨다.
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
  const textColor = isRide ? '#FFFFFF' : '#5A5A5F';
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
// 안 보일 정도로 좁아진다(2026-09-10 실기기 발견) — 라벨이 온전히 들어갈 최소폭(minWidth)을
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

// 노선명이 비어있을 때(2026-09-10 실기기 발견) 보여줄 문구 — 목표 시각이 확정된 여정에서 그 구간의
// 유일한 버스 lane이 특수/한정 운행으로 제외되고 대체 lane이 없으면(bus_schedule.py
// _select_best_lane이 None 반환) segments[i].line_name이 빈 문자열로 온다. 백엔드는 이
// 구간을 버퍼 0으로 관대히 흡수해 후보 자체는 살려두는 기존 정책이라(안전한 쪽 근사),
// 프론트는 빈 텍스트로 어색하게 보이지 않도록 이 문구로 대체한다.
const NO_LINE_NAME_LABEL = '노선 미상';

// "5511(지선)"처럼 버스 번호 뒤에 유형 라벨을 병기 — 매핑 없는 유형(일반/좌석 등)은 번호만.
function withBusTypeLabel(name: string, busType: number | null | undefined): string {
  const label = getBusTypeLabel(busType);
  return label ? `${name}(${label})` : name;
}

// 세그먼트의 노선명 부분 — SUBWAY는 노선 공식색, BUS는 대안 유무와 무관하게 항상 유형별
// 색(간선/지선/마을 등)을 입힌다(2026-09-09). 대안 노선이 여러 개면(alt_lines, 플라스크가
// 배차간격→유형우선순위 순으로 이미 정렬해서 보냄) 노선별로 자기 유형색 뱃지로 갈라서
// "동작08(초록), 150(파랑) 환승"처럼 보여주고, 대안이 없으면 노선 하나만 같은 방식으로 칠한다.
function LineNameSpan({ segment }: { segment: RouteSegment }) {
  if (segment.type === 'SUBWAY') {
    const name = segment.line_name ? formatSubwayLineName(segment.line_name) : NO_LINE_NAME_LABEL;
    const color = segment.line_name ? getSubwayLineColor(segment.line_name) : '#8E8E93';
    return <Text style={{ color, fontWeight: '700' }}>{name}</Text>;
  }
  if (segment.type === 'BUS') {
    const alts = segment.alt_lines && segment.alt_lines.length > 0
      ? segment.alt_lines
      : [{ name: segment.line_name || NO_LINE_NAME_LABEL, bus_type: segment.bus_type ?? null }];
    return (
      <>
        {alts.map((alt, i) => (
          <Text key={alt.name}>
            {i > 0 ? ', ' : ''}
            <Text style={{ color: getBusTypeColor(alt.bus_type), fontWeight: '700' }}>{withBusTypeLabel(alt.name, alt.bus_type)}</Text>
          </Text>
        ))}
      </>
    );
  }
  return <>{segment.line_name}</>;
}

// BUS 구간의 노선명 줄 — 정류장 이름 줄 바로 아래에 항상 별도 줄로 둔다(지하철처럼 정류장
// 옆 괄호에 붙이지 않음, 대안 노선이면 노선별로 한 줄씩). 배차간격은 첫 승차 구간에서만
// 병기한다(showInterval — 네이버지도처럼 환승 구간은 노선명만, 간격은 "상세보기" 영역이라
// 생략). 요일(평일/토/공휴일) 라벨은 공휴일 판별 로직이 없어서 붙이지 않는다.
function BusLineRows({ segment, showInterval }: { segment: RouteSegment; showInterval: boolean }) {
  const lines = segment.alt_lines && segment.alt_lines.length > 0
    ? segment.alt_lines
    : [{ name: segment.line_name || NO_LINE_NAME_LABEL, bus_type: segment.bus_type ?? null, interval_min: segment.interval_min ?? null }];
  const rows = showInterval ? lines.filter((l) => l.interval_min != null) : lines;
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map((l) => (
        <Text key={l.name} style={styles.routeSummaryDirection} numberOfLines={1}>
          <Text style={{ color: getBusTypeColor(l.bus_type), fontWeight: '700' }}>{withBusTypeLabel(l.name, l.bus_type)}</Text>
          {showInterval ? ` | 배차간격 ${l.interval_min}분` : ''}
        </Text>
      ))}
    </>
  );
}

// 승차/환승/하차 타임라인 — SUBWAY/BUS 구간(2026-09-09, BUS 확장)의 start_name/end_name을
// 이어붙여서 만든다. 구버전 캐시라 이 필드가 없는 경우(하나라도 비어있으면) "undefined"를
// 보여주는 대신 그냥 숨긴다.
function RouteSummary({ segments, boardingTime }: { segments: RouteSegment[]; boardingTime: string | null }) {
  const rideSegments = useMemo(() => segments.filter((s) => s.type === 'SUBWAY' || s.type === 'BUS'), [segments]);
  const hasFullInfo = rideSegments.length > 0 && rideSegments.every((s) => s.start_name && s.end_name);
  if (!hasFullInfo) return null;
  // rideSegments가 SUBWAY/BUS로 확정된 이상 boardingTime도 항상 값이 있다 — null인 경우는
  // DRIVING뿐인데 DRIVING은 rideSegments가 항상 비어있어 위에서 이미 return됨.

  const first = rideSegments[0];
  const last = rideSegments[rideSegments.length - 1];
  // "OO행 | OO역 방면" — 승차 구간(SUBWAY)에만 있는 값이라 BUS가 첫 구간이면 표시 안 됨.
  const directionLabel = first.bound_for
    ? `${first.bound_for}행${first.next_stop_name ? ` | ${first.next_stop_name} 방면` : ''}`
    : null;

  return (
    <View style={styles.routeSummary}>
      <View style={styles.routeSummaryLine}>
        <View style={[styles.routeSummaryDot, { backgroundColor: segmentColor(first) }]} />
        <Text style={styles.routeSummaryText} numberOfLines={1}>
          {first.start_name}
          {first.type !== 'BUS' && <> (<LineNameSpan segment={first} />)</>}
        </Text>
      </View>
      {directionLabel && (
        <Text style={styles.routeSummaryDirection} numberOfLines={1}>
          <Text style={styles.routeSummaryBoardingTime}>{formatBoardingClock24(boardingTime!)} </Text>
          {directionLabel}
        </Text>
      )}
      {first.type === 'BUS' && <BusLineRows segment={first} showInterval />}
      {rideSegments.slice(0, -1).map((from, i) => {
        const to = rideSegments[i + 1];
        return (
          <React.Fragment key={i}>
            <View style={styles.routeSummaryLine}>
              <View style={[styles.routeSummaryDot, { backgroundColor: segmentColor(to) }]} />
              <Text style={styles.routeSummaryText} numberOfLines={1}>
                {from.end_name}
                {to.type !== 'BUS' && <> (<LineNameSpan segment={to} />)</>}
              </Text>
            </View>
            {to.type === 'BUS' && <BusLineRows segment={to} showInterval={false} />}
          </React.Fragment>
        );
      })}
      <View style={styles.routeSummaryLine}>
        <View style={styles.routeSummaryDotEnd} />
        <Text style={styles.routeSummaryText} numberOfLines={1}>{last.end_name} (하차)</Text>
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
        <Feather name="chevron-left" size={22} color="#1A1A1A" />
      </TouchableOpacity>
      <Text style={styles.title} numberOfLines={1}>{destination} 경로</Text>
      <TouchableOpacity
        style={styles.headerBtn}
        onPress={() => Alert.alert('안내', '원하는 경로를 터치하면 해당 알림으로 변경돼요.')}
      >
        <Feather name="info" size={20} color="#8E8E93" />
      </TouchableOpacity>
    </View>
  );
}

function CandidateCard({ candidate, isCurrent, selecting, disabled, onPress }: { candidate: RouteCandidate; isCurrent: boolean; selecting: boolean; disabled: boolean; onPress: () => void }) {
  const segments = candidate.segments;
  const priorityLabels = (candidate.priority_types ?? []).map((t) => PRIORITY_LABELS[t]).filter(Boolean);
  // 현재 알림(대표) 카드는 READY가 아니게 돼도 흐리지 않는다 — 유저가 "내가 탈 경로"로 계속
  // 참고할 수 있어야 하므로, 흐림 처리는 더 이상 선택 가능성이 없는 미채택 카드에만 준다.
  const dimmed = disabled && !isCurrent;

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
              대체한다(2026-09-23). distance_meter가 없는 구버전 캐시는 방어적으로 대중교통과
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
          그려져 정보 없이 자리만 차지한다(2026-09-23) — 대신 준비 시작/출발 마감을 두 줄로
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
              <Feather name="arrow-right" size={10} color="#C7C7CC" />
              <Text style={[styles.prepText, styles.deadlineText]}>출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
            </>
          )}
        </View>
      )}

      {candidate.transit_type !== 'DRIVING' && segments && segments.length > 0 && (
        <>
          <SegmentBar segments={segments} />
          <RouteSummary segments={segments} boardingTime={candidate.boarding_time} />
        </>
      )}

      <View style={styles.divider} />

      <View style={styles.metaRow}>
        <Text style={styles.metaText}>
          {/* 자가용은 환승/도보 개념이 없어(2026-09-22) "환승 없음 | 도보 0분"처럼 어색한
              문구 대신 택시비를 보여준다(2026-09-23 — TMap 응답에 연료비 필드는 없어서
              택시비만 표시). taxi_fare가 없는 구버전 캐시는 방어적으로 이동수단만 표기. */}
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
          {selecting ? (
            <ActivityIndicator size="small" color="#0A84FF" />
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
}

export default function RouteCandidatesView({ onBack, journeyId, appointmentId, destination, myStatus }: Props) {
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
  // 전이가 반영될 때까지 최대 1분 가까이 지연될 수 있다(2026-09-22 실기기 확인 — 지연
  // 자체는 서버 부하를 줄이려는 의도된 설계). 그 텀 동안 화면은 아직 READY라 카드가 계속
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
  // 실제로 발동(notifee DELIVERED)하는 정확한 순간에만 재평가한다(2026-09-22, 후보 카드
  // 화면이 열려 있다는 건 앱이 포그라운드라는 뜻이라 이 이벤트가 안정적으로 온다 —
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
  // nowTick을 갱신해서, 마감이 지난 미채택 카드를 다음 tick에 흐림 처리한다(위 nowTick을
  // 그대로 공유하므로 전체 잠금 재평가도 부수적으로 함께 된다).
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

  // 이동수단 탭(전체/버스/지하철/버스+지하철, 2026-09-09 도입, MIXED 탭 2026-09-10 추가) —
  // 후보 자체가 SUBWAY+BUS+MIXED 혼합 풀이라 candidate.transit_type으로 바로 필터링 가능.
  const [activeTab, setActiveTab] = useState<'ALL' | 'BUS' | 'SUBWAY' | 'MIXED'>('ALL');
  useEffect(() => {
    setActiveTab('ALL');
  }, [storeKey]);

  // 정렬 옵션(2026-09-10) — 기본값은 회원 전역 설정(MemberSetting.priorityType)이다. 네이버
  // 지도의 "최적경로순"(기본, 종합 기준)에 대응하는 별도 옵션을 만드는 대신, "회원이 평소
  // 중요하게 여기는 축"을 그대로 초기 정렬로 쓴다 — 이미 대표 카드/배지 선정에 쓰는 것과
  // 같은 기준이라 화면 전체가 일관돼 보인다. memberSettingStore(로그인 시 채워지고 설정
  // 저장 시 갱신됨, 2026-09-11)에서 동기적으로 읽어오므로 네트워크 응답을 기다릴 필요가
  // 없다 — 매번 getMyProfile()을 호출해서 응답 오기 전엔 틀린 기본값으로 먼저 그렸다가
  // 실제 값으로 다시 정렬되는 깜빡임이 있었는데, 그 원인 자체(매번 새로 조회)를 없앴다.
  const storedPriorityType = useMemberSettingStore((s) => s.transitPriorityType);
  const [sortOption, setSortOption] = useState<TransitPriorityType>(storedPriorityType ?? 'MIN_TIME');
  // 유저가 직접 정렬 칩을 탭한 뒤에는 저장소 값이 뒤늦게 바뀌어도(예: 이 화면이 열려있는
  // 동안 드물게 refresh가 뒤늦게 도착) 그 선택을 덮어쓰면 안 된다(2026-09-10 발견).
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
  // RECOMMEND/MIN_TIME/MIN_TOLL 탐색 전략 나열이라(2026-09-23, 이전엔 1개였음. 같은 날 추가된
  // 병합 로직 때문에 소요시간/거리/통행료가 전부 같은 옵션끼리는 한 카드로 합쳐져 실제로는
  // 1~3장 사이를 오간다) "정렬"할 풀이 아니고, 탭을 누르면 후보가 0개로 필터링돼 "경로
  // 후보가 없어요"로 보이는 혼란을 막기 위해 아예 숨긴다.
  const isDriving = !!data && data.candidates.length > 0 && data.candidates[0].transit_type === 'DRIVING';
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
  // 대표였던 카드와 동시에 "현재 알림"이 뜨는 걸 막는다(2026-09-09 실기기 발견). 아니면
  // 플라스크가 직접 표시한 is_representative를 그대로 읽는다(2026-09-10) —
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
  // 재등록한다. override 축 자체가 없으므로(2026-09-10 폐기) 모든 카드가 동일하게 동작한다.
  const handleSelect = (index: number, candidate: RouteCandidate) => {
    if (isReadOnly) return; // READY가 아니면 서버가 400으로 거부함 — 아예 요청을 보내지 않음
    if (isDeadlinePassed(candidate, nowTick)) return; // 이 카드는 이미 출발 마감이 지나 선택 불가
    setSelectingIndex(index);
    const request = journeyId != null
      ? journeysApi.selectPriority(journeyId, candidate.departure_alarm_time)
      : appointmentsApi.selectParticipantPriority(appointmentId!, candidate.departure_alarm_time);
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
          Modal로 완전히 분리했다 — 2026-09-23, activeOffsetX/failOffsetX로 축을 제한하는
          시도는 헤더 드래그까지 같이 막혀버려 폐기). */}
      {!hasDrivingMap && (
        <RouteCandidatesHeader onBack={onBack} destination={destination} />
      )}

      {!data || data.candidates.length === 0 ? (
        <View style={styles.emptyContainer}>
          {/* WALK_ONLY(700m 이내 도보 확정)/NO_ROUTE(대중교통 없음 확정)/null(아직 계산 전)을
              구분해서 안내 — 뭉뚱그리면 "알람이 안 잡힌 건가" 하는 불필요한 불안을 준다.
              DRIVING은 2026-09-22부터 자가용도 후보 카드를 1개 받으므로 여기 안 옴(candidates
              가 비어있지 않아 이 분기 자체에 안 들어옴) — 아직 계산 전인 경우만 폴백 문구로 처리. */}
          <Text style={[styles.emptyText, data?.noCandidatesReason === 'NO_ROUTE' && styles.emptyTextWarning]}>
            {data?.noCandidatesReason === 'WALK_ONLY'
              ? '가까운 거리라 지하철 대신 도보로 안내하고 있어요.\n출발 알람은 평소처럼 정상 작동해요.'
              : data?.noCandidatesReason === 'NO_ROUTE'
              ? '제시간에 도착할 수 있는 대중교통 경로가 없어요.\n택시 등 다른 이동 수단을 확인해 주세요.'
              : '아직 계산된 경로 후보가 없어요.\n위치 정보를 받으면 표시됩니다.'}
          </Text>
        </View>
      ) : hasDrivingMap ? (
        <Modal visible animationType="slide" onRequestClose={onBack} statusBarTranslucent>
          <SafeAreaView style={{ flex: 1, backgroundColor: '#FFFFFF' }} edges={['top', 'bottom']}>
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
                  isCurrent={isCandidateCurrent(candidate)}
                  selecting={selectingIndex === index}
                  // 전체 잠금(isReadOnly)과 별개로, 이 카드 자신의 출발 마감이 이미 지났다면
                  // 아직 다른 카드는 선택 가능한 상태여도 이 카드만 먼저 잠근다 — "현재 알림"
                  // 카드는 dimmed 판정에서 항상 예외라(CandidateCard의 dimmed=disabled&&!isCurrent)
                  // 계속 참고 가능.
                  disabled={isReadOnly || isDeadlinePassed(candidate, nowTick)}
                  onPress={() => handleSelect(index, candidate)}
                />
              ))
            )}
            {isReadOnly && (
              <Text style={styles.footnote}>이미 이동이 시작되어 대표 경로를 바꿀 수 없어요.</Text>
            )}
          </BottomSheetScrollView>
        </>
      )}
    </View>
  );
}

const CAROUSEL_CARD_WIDTH = Dimensions.get('window').width - 40;
const CAROUSEL_CARD_GAP = 12;
const DRIVING_ACTIVE_PATH_COLOR = '#30D158'; // segmentColor()의 DRIVING 색과 통일(2026-09-24 — 보라 대신 초록으로 변경)
const DRIVING_INACTIVE_PATH_COLOR = '#C7C7CC';
const CAMERA_MARGIN_RATIO = 0.25; // 경로 bounding box 폭/높이의 25%만큼 상하좌우 여백 확보
const MIN_CAMERA_PAD_DEG = 0.004; // 아주 짧은 경로(bounding box가 거의 0)에서도 최소 여백 보장(약 400m)
// 나침반 EMA 스무딩 강도/보간 시간 — 렌더와 무관한 순수 상수라 컴포넌트 본문이 아니라
// 모듈 스코프에 둔다(2026-09-24 리뷰 중 정리 — 매 렌더 재선언될 이유가 없는 값).
const HEADING_EMA_ALPHA = 0.8;
const HEADING_INTERP_MS = 200;
const ENDPOINT_PIN_WIDTH = 34;

// 출발/도착 마커 — SDK 기본 제공 심볼(symbol:'green'/'red')을 그대로 쓴다(2026-09-23,
// 직접 그린 물방울 핀이 못생겨서 폐기). 캡션은 핀 머리 위쪽에 별도 라벨로 띄운다
// (align:'Top' + offset) — 이전엔 align:'Center'로 핀 머리 안에 얹었는데, 이 프리셋들의
// 핀 머리 중앙엔 흰 역삼각형이 비트맵으로 구워져 있어(AAR 안 navermap_default_marker_icon_*.png
// 실측 확인) 텍스트와 계속 겹쳐 보였다. anchor 기본값이 이미 {x:0.5, y:1}(핀 바닥 끝이
// 좌표를 가리킴)이라 별도 지정 불필요. height는 일부러 지정 안 한다 — width만 주면 실제
// 비트맵 비율(AAR 실측 160:212)대로 SDK가 알아서 계산해준다는 게 공식 문서에 명시돼
// 있는데(2026-09-24 리뷰 중 발견), 이전에 임의로 정한 44px는 그 비율과 미묘하게 달라
// 핀이 살짝 찌그러져 보이고 있었다. zIndex 기본값이 0이라 경로선(zIndex 최대 10, 포커스
// 시 patternImage로 화살표까지 얹음)보다 낮으면 화살표가 마커 위를 덮어버린다(2026-09-23
// 실기기 발견 — 출발점이 경로 시작점과 같아서 패턴의 첫 화살표가 핀과 겹침) — 경로보다
// 항상 위에 그려지도록 여유 있게 높인다.
const ENDPOINT_PIN_Z_INDEX = 50;

function RouteEndpointMarker({ latitude, longitude, label, symbol }: { latitude: number; longitude: number; label: string; symbol: 'green' | 'red' }) {
  return (
    <NaverMapMarkerOverlay
      latitude={latitude}
      longitude={longitude}
      width={ENDPOINT_PIN_WIDTH}
      zIndex={ENDPOINT_PIN_Z_INDEX}
      image={{ symbol }}
      caption={{
        text: label,
        align: 'Top',
        offset: 4,
        color: '#000000',
        haloColor: '#FFFFFF',
        textSize: 12,
      }}
    />
  );
}

// 자가용 후보 화면 — 네이버/카카오맵처럼 지도가 메인이고, 후보 카드들을 하단에 가로로
// 깔아 스와이프하면 지도 위 강조 경로가 같이 바뀐다(2026-09-23, 기존 세로 카드 목록에서
// 자가용만 이 방식으로 전환 — 대중교통은 좌표가 아직 없어 그대로 유지).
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
  // 현재 위치 + 방향 화살표 — 위치(GPS)와 방향(나침반)은 완전히 다른 센서라 따로 구독한다.
  // watchPositionAsync의 heading은 "GPS 이동 방향"이라 실제로 움직여야만 값이 나오고 제자리에
  // 서서 폰만 돌리면 안 바뀐다(실기기로 확인) — 정지 상태에서도 반응하려면 자기장 센서 기반인
  // watchHeadingAsync(나침반)를 써야 한다.
  const [myPosition, setMyPosition] = useState<{ latitude: number; longitude: number } | null>(null);
  const [myBearing, setMyBearing] = useState(0);
  // expo-location의 watchHeadingAsync(안드로이드)는 TYPE_ACCELEROMETER+TYPE_MAGNETIC_FIELD를
  // SENSOR_DELAY_NORMAL(대략 200ms 간격)로 묶어서 계산한다(자이로 없음, expo-location
  // 네이티브 소스로 직접 확인, 2026-09-24) — 원시 이벤트 자체가 드문드문 오고 노이즈도 있다.
  // 2단계로 처리한다: ① 원시값을 지수평활(EMA, 각도 wraparound 보정)로 먼저 눌러서 "노이즈
  // 없는 목표값"을 만들고, ② 그 목표값으로 "직전 표시값→새 목표값"을 시간 기준 선형 보간해서
  // 화면 갱신 자체도 매끄럽게 잇는다. 여러 라운드의 실기기 피드백으로 확정(2026-09-24):
  // alpha는 0.8까지 올려 원시값을 거의 그대로 따라가게 하되(최소한의 노이즈 방어만 남김),
  // 보간 시간은 원시 이벤트 간격(~200ms)과 1:1로 맞춰서 다음 값이 도착하는 순간 직전에
  // 보간이 끝나도록 했다 — 정지 구간도, 지연도 둘 다 최소화하는 조합.
  const emaBearingRef = useRef(0);
  const bearingFromRef = useRef(0);
  const bearingToRef = useRef(0);
  const bearingStartRef = useRef(Date.now());
  useEffect(() => {
    // cancelled 가드 — await 도중(특히 첫 await인 권한 확인)에 컴포넌트가 빨리
    // 언마운트되면(지도 Modal을 빠르게 열었다 닫는 등) cleanup 함수가 구독이 생기기도 전에
    // 먼저 실행되고, 뒤늦게 await가 풀리며 구독이 시작되면 그걸 정리할 방법이 없어 GPS/나침반
    // 센서가 화면이 닫힌 뒤에도 계속 돌아가는 누수가 생긴다(2026-09-24 리뷰 중 발견) — 각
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

  // 처음엔 대표("현재 알림") 후보에 포커스 — 못 찾으면(극단적 상황) 0번째.
  const [focusedListIndex, setFocusedListIndex] = useState(() =>
    Math.max(0, candidates.findIndex(({ candidate }) => isCandidateCurrent(candidate)))
  );
  // 병합 로직으로 폴링마다 카드 수가 줄 수 있어(1~3장 유동) 범위를 벗어나면 클램프.
  const safeFocusedListIndex = Math.min(focusedListIndex, candidates.length - 1);

  const focusCamera = (listIndex: number) => {
    const coords = candidates[listIndex]?.candidate.coords;
    if (!mapReadyRef.current || !coords || coords.length < 2) return;
    const lats = coords.map((c) => c.lat);
    const lngs = coords.map((c) => c.lng);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    // animateCameraWithTwoCoords엔 padding 옵션이 없어서, 경로 bounding box 자체를 살짝
    // 부풀려서 넘긴다 — 안 그러면 경로가 화면 가장자리에 딱 붙어 답답해 보인다(2026-09-23).
    // MIN_CAMERA_PAD_DEG는 아주 짧은 경로(bounding box가 거의 0)에서도 최소 여백을 보장.
    const latPad = Math.max((maxLat - minLat) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
    const lngPad = Math.max((maxLng - minLng) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
    mapRef.current?.animateCameraWithTwoCoords({
      coord1: { latitude: minLat - latPad, longitude: minLng - lngPad },
      coord2: { latitude: maxLat + latPad, longitude: maxLng + lngPad },
      // 하단 캐러셀 카드에 경로가 가려지지 않도록 카메라 중심을 살짝 위로.
      pivot: { x: 0.5, y: 0.38 },
    });
  };

  // focusedCoords도 의존성에 넣어서, 포커스된 카드가 그대로여도(500m 이탈마다 재계산되는
  // 후보가 같은 옵션 그룹으로 유지된 경우) 경로 모양이 바뀌면 카메라도 같이 재조정된다
  // (2026-09-23 — 인덱스만 의존하면 "같은 카드인데 경로가 바뀐" 케이스를 놓쳤음). candidates는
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
  // 찾아 쓴다(2026-09-24 리뷰 중 발견).
  const anchorCoords = candidates.find(({ candidate }) => (candidate.coords?.length ?? 0) >= 2)?.candidate.coords;
  const origin = anchorCoords?.[0];
  const destinationPoint = anchorCoords?.[anchorCoords.length - 1];

  return (
    <View style={{ flex: 1 }}>
      <NaverMapView
        ref={mapRef}
        style={{ flex: 1 }}
        // 현위치 오버레이 — 원(주 아이콘, 고정)과 방향 화살표(보조 아이콘, bearing에 따라
        // 회전)를 image/subImage로 분리한다. locationTrackingMode(SDK 자동 추적)는 안 쓰고
        // (기본값 'None') position만 수동으로 넣는다 — 'Follow'/'Face' 트래킹모드는 카메라까지
        // 움직이려 해서 우리가 짠 경로 bounding box 카메라 로직과 충돌한다. 화살표는 짧고
        // 아담한 삼각형 지붕 모양(2026-09-24 — 첫 버전은 튀어나온 길이가 너무 길어 "꼬깔콘"
        // 같다는 피드백으로 축소). 이전엔 원과 겹치는 부분을 사각형으로 이미지에 포함시켜
        // "주 아이콘 뒤에 숨긴다"는 방식을 썼는데, 주 아이콘(원)의 불투명 영역은 사각형이
        // 아니라 원형이라 사각형의 네 모서리가 원의 둥근 경계 밖으로 삐져나와 보이는 버그가
        // 났다(실기기 확인, "원 뒤쪽에도 끝이 튀어나온다") — 그래서 겹침 자체를 없애고, 삼각형
        // 밑변이 원 테두리에 살짝 닿기만 하도록 다시 그렸다(subAnchor를 이미지 맨 아래
        // {x:0.5, y:1}로 둬서 좌표가 밑변 바로 아래에 오게 함).
        locationOverlay={
          myPosition
            ? {
                isVisible: true,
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
            : { isVisible: false }
        }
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

      {/* 지도 컨트롤 버튼 — 캐러셀(하단)과 안 겹치게 지도 영역 우측 상단에 배치(2026-09-23). */}
      <View style={styles.mapControls}>
        <TouchableOpacity
          style={styles.mapControlBtn}
          disabled={!myPosition}
          onPress={() => {
            if (!myPosition) return;
            mapRef.current?.animateCameraTo({ latitude: myPosition.latitude, longitude: myPosition.longitude, zoom: 17 });
          }}
        >
          <Feather name="crosshair" size={18} color={myPosition ? '#1A1A1A' : '#C7C7CC'} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.mapControlBtn} onPress={() => focusCamera(safeFocusedListIndex)}>
          <Feather name="maximize" size={18} color="#1A1A1A" />
        </TouchableOpacity>
      </View>

      {/* @gorhom/bottom-sheet의 BottomSheetFlatList/ScrollView는 "시트가 언제 드래그 우선권을
          가져갈지"를 콘텐츠의 Y축 스크롤 오프셋만 보고 판단한다(useScrollEventsHandlersDefault
          내부 로직 확인, 2026-09-23) — 가로 FlatList는 Y오프셋이 항상 0으로 고정돼 있어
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

const styles = StyleSheet.create({
  mapControls: { position: 'absolute', top: 16, right: 16, gap: 10 },
  mapControlBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
  },
  headerBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '600', color: '#1A1A1A', flex: 1, textAlign: 'center' },
  emptyContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 },
  emptyText: { fontSize: 14, color: '#888888', textAlign: 'center', lineHeight: 20 },
  // "경로 없음 확정" 상황은 지각 위험을 알리는 거라 다른 두 상태보다 톤을 세게 준다
  emptyTextWarning: { color: '#FF3B30', fontWeight: '600' },
  tabsRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
  },
  tabItem: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14,
    backgroundColor: '#F5F5F5',
  },
  tabItemActive: { backgroundColor: '#1A1A1A' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#8E8E93' },
  tabTextActive: { color: '#FFFFFF' },
  sortRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
  },
  sortChip: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14,
    borderWidth: 1, borderColor: '#E0E0E0',
  },
  sortChipActive: { borderColor: '#007AFF', backgroundColor: '#EAF2FF' },
  sortChipText: { fontSize: 12, fontWeight: '600', color: '#8E8E93' },
  sortChipTextActive: { color: '#007AFF' },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  carousel: { position: 'absolute', left: 0, right: 0, bottom: 20 },
  carouselContent: { paddingHorizontal: 20 },
  card: {
    backgroundColor: '#F5F5F5', borderRadius: 16,
    paddingHorizontal: 16, paddingVertical: 14,
    marginBottom: 12,
  },
  // 채택(현재 알림) 카드 — 굵은 파란 테두리로 한눈에 구분
  cardCurrent: { borderWidth: 2, borderColor: '#0A84FF', backgroundColor: '#EAF3FF' },
  // 미채택 후보 카드 — 연한 회색 테두리로 서브 카드임을 표시
  cardOther: { borderWidth: 1, borderColor: '#E2E2E5' },
  // READY가 아니게 되어(DEPARTING 이후) 더 이상 대표 경로를 바꿀 수 없는 상태 — 탭 자체가
  // 막혀있다는 걸 흐린 카드로 시각적으로 알림
  cardDisabled: { opacity: 0.5 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  cardTopLeft: { flexDirection: 'row', alignItems: 'baseline', flexShrink: 1 },
  durationText: { fontSize: 15, fontWeight: '700', color: '#1A1A1A' },
  arrivalText: { fontSize: 13, fontWeight: '600', color: '#5A5A5F' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  currentBadge: { backgroundColor: '#0A84FF', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  currentBadgeText: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },
  reasonBadge: { backgroundColor: '#E5E5EA', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  reasonBadgeText: { fontSize: 11, fontWeight: '600', color: '#5A5A5F' },
  prepRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 10, flexWrap: 'wrap' },
  prepText: { fontSize: 12, color: '#8E8E93', fontWeight: '500' },
  // SegmentBar가 없는 자가용 카드 전용 — 막대바가 차지하던 공간을 대신 채우도록 두 줄, 큰 글씨.
  prepColumn: { gap: 4, marginBottom: 10 },
  prepTextLarge: { fontSize: 14, color: '#8E8E93', fontWeight: '600' },
  // "출발 마감"은 지각 마지노선이라 준비 시작보다 더 눈에 띄게(빨간 계열, 굵게)
  deadlineText: { color: '#FF3B30', fontWeight: '700' },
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
  routeSummary: { marginTop: 10, marginBottom: 4, gap: 4 },
  routeSummaryLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  routeSummaryDot: { width: 8, height: 8, borderRadius: 4 },
  routeSummaryDotEnd: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#C7C7CC' },
  routeSummaryText: { fontSize: 12, color: '#3A3A3C', fontWeight: '500', flexShrink: 1 },
  // 도트(8) + gap(6)만큼 들여써서 위 승차역 텍스트와 시작 위치를 맞춘다.
  routeSummaryDirection: { fontSize: 11, color: '#8E8E93', marginLeft: 14, marginTop: -1 },
  routeSummaryBoardingTime: { color: '#FF3B30', fontWeight: '700' },
  divider: { height: 1, backgroundColor: '#E5E5E5', marginTop: 4, marginBottom: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  metaRowRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metaText: { fontSize: 12, color: '#666666' },
  separator: { fontSize: 12, color: '#CCCCCC', marginHorizontal: 6 },
  footnote: { fontSize: 11, color: '#AAAAAA', textAlign: 'center', marginTop: 4 },
});
