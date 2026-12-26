import { type RouteCandidate, type RouteSegment } from '@/src/api/journeys';
import { type TransitPriorityType } from '@/src/api/members';
import { ARRIVAL_STATUS_LABEL, type LegArrival } from '@/src/api/arrival';
import { type JourneyCandidates } from '@/src/store/routeCandidatesStore';
import { getSubwayLineColor, getSubwayLineName, getBusTypeLabel, BUS_SEGMENT_COLOR } from '@/src/utils/transitLineInfo';
import { useThemeColors, type ThemeColors } from '@/src/hooks/useThemeColors';
import { handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getNoCandidatesKind } from '@/src/utils/alarmTimeDisplay';
import { formatColonClock } from '@/src/utils/timeFormat';
import { Feather, MaterialIcons } from '@expo/vector-icons';
import React, { memo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Text, TouchableOpacity, View } from 'react-native';

// RouteCandidatesListScreen.tsx/RouteDrivingMapScreen.tsx/RouteMapDetailScreen.tsx(동선 보기
// 상세 화면)가 공유하는 후보 카드 UI/포맷 함수.

// 정렬 옵션 — GoNow TransitPriorityType 3종과 1:1 대응(대중교통 전용, 네이버 지도의
// "최적경로순"/"빠른도착순"은 도입 안 함). 자가용은 옵션이 3개 고정 카드라
// 정렬 개념 자체가 없다(RouteCandidatesListScreen 본문의 isDriving 분기 참고).
// 5단계 결정론적 비교를 프론트에서 한다 — 선택한 축이 1순위, 나머지 두 축은 기본 순서(시간→환승→도보)
// 유지, 4순위 첫 역/정류장까지 도보시간, 5순위 route_id(물리적 경로 고유 식별자). 정렬에
// 필요한 값이 이미 candidate JSON에 다 있어서 서버 재호출 없이 클라이언트에서 바로 재정렬한다.
export const SORT_OPTIONS: { key: TransitPriorityType; label: string }[] = [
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
// 있던 그 후보의 값을 서버에 보내 출발 알람 시각과 대표 표시를 바꾼다 — 경로 재계산·재폴링
// 없음(READY 상태에서만 허용, useRouteCandidateSelection의 handleSelect 참고). 이 선택은 "이번엔
// 이걸 타겠다"는 1회성 의사표시라 다음 실제 재계산(GPS 갱신)에서는 회원 전역 설정 기준으로
// 대표가 다시 뽑힌다.
// 실제로 채택된(대표) 카드에만 "현재 알림" 배지 + 굵은 파란 테두리를 주고, [최단시간]/
// [최소환승] 태그는 "왜 이 카드가 존재하는지"를 알려주는 순수 정보성 표시라 모든 카드에 유지한다.

export function formatDurationMin(durationSec: number): string {
  const min = Math.round(durationSec / 60);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

// 오늘보다 늦은 달력 날짜면 "다음날" 표기 — 자정을 넘겨 재계산되면 자연히 사라진다.
function isNextCalendarDay(isoString: string): boolean {
  const target = new Date(isoString);
  const now = new Date();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return startOfTarget > startOfNow;
}

export function formatArrivalClock(isoString: string): string {
  const prefix = isNextCalendarDay(isoString) ? '다음날 ' : '';
  return `${prefix}${formatColonClock(isoString)} 도착`;
}

// 자가용은 arrival_time이 항상 목표시각 그대로라(leave_by_at을 그 시각에서 역산하므로)
// "도착" 표시가 정보 가치가 없다 — 네이버/카카오맵도 자가용 모드에선 도착 예정 대신
// 거리를 보여준다. 소수점 1자리, km 미만은 반올림(예: 850m → "1km"는 부자연스러우니
// 1km 미만은 그대로 소수점 표기).
export function formatDistanceKm(meters: number): string {
  return `${(meters / 1000).toFixed(1)}km`;
}

// 실시간 도착정보 카운트다운 표기 — 백엔드가 절대 시각을 주면 프론트가 매초 로컬에서
// 깎아 보여준다(서버 재호출 없이, useRealtimeArrival의 15초 재동기화와는 별개 틱).
// 실시간 도착 줄의 노선 이름 — 광주처럼 경유지가 괄호로 길게 붙는 이름은 앞 10글자만 보인다.
const ARRIVAL_LINE_NAME_MAX = 10;
export function shortLineName(name: string): string {
  const chars = Array.from(name);
  return chars.length > ARRIVAL_LINE_NAME_MAX ? `${chars.slice(0, ARRIVAL_LINE_NAME_MAX).join('')}…` : name;
}

export function formatMinutesUntil(isoString: string): string {
  // 내림만 쓴다 — 화면에 뜨는 숫자가 실제 남은 시간보다 많아 보이면 지각 위험이 커진다
  // (반올림/올림은 실제보다 최대 29초~59초까지 과대평가될 수 있음). 1분 미만은 내림하면
  // "0분"이 되어 헷갈리므로("이미 갔다는 건가?") 숫자 대신 "곧 도착" 문구로 대체한다.
  const diffSec = Math.round((new Date(isoString).getTime() - Date.now()) / 1000);
  if (diffSec < 60) return '곧 도착';
  const min = Math.floor(diffSec / 60);
  return `${min}분`;
}

export function formatWon(amount: number): string {
  return `${amount.toLocaleString('ko-KR')}원`;
}

export function formatBoardingClock24(isoString: string): string {
  const d = new Date(isoString);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const PRIORITY_LABELS: Record<string, string> = {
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
function segmentColor(seg: RouteSegment, colors: ThemeColors): string {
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
// colors는 호출부(SegmentBarItem, 이미 전달받은 값)를 그대로 받는다 — 구간마다 각자
// useThemeColors()를 구독하면 후보 수×구간 수만큼 불필요한 리렌더가 겹친다
// (MainCalendarScreen의 DayCell과 동일한 문제, 2026-11-13).
const SegmentTexture = memo(function SegmentTexture({ type, width, colors }: { type: RouteSegment['type']; width: number; colors: ThemeColors }) {
  if (type === 'SUBWAY') {
    return (
      <>
        <View className="absolute left-[3px] right-[3px] h-0 border-t-[1.5px]" style={{ borderColor: colors.segmentAccentLine, top: 3 }} pointerEvents="none" />
        <View className="absolute left-[3px] right-[3px] h-0 border-t-[1.5px]" style={{ borderColor: colors.segmentAccentLine, bottom: 3 }} pointerEvents="none" />
      </>
    );
  }
  if (type === 'BUS') {
    if (width <= 0) return null;
    const dashCount = Math.max(2, Math.round(width / DASH_UNIT_PX));
    const dashes = Array.from({ length: dashCount }, (_, i) => i);
    return (
      <>
        <View className="absolute left-[3px] right-[3px] h-[1.5px] flex-row justify-between items-center" style={{ top: 3 }} pointerEvents="none">
          {dashes.map((i) => <View key={i} className="w-[3px] h-[1.5px] rounded-[1px]" style={{ backgroundColor: colors.segmentAccentDash }} />)}
        </View>
        <View className="absolute left-[3px] right-[3px] h-[1.5px] flex-row justify-between items-center" style={{ bottom: 3 }} pointerEvents="none">
          {dashes.map((i) => <View key={i} className="w-[3px] h-[1.5px] rounded-[1px]" style={{ backgroundColor: colors.segmentAccentDash }} />)}
        </View>
      </>
    );
  }
  return null;
});

// 구간 하나 — 실측 폭(onLayout)을 알아야 점선 개수를 정할 수 있어 세그먼트별로 상태를 갖는다.
// colors는 호출부(SegmentBar)를 통해 전달받는다(SegmentTexture와 동일한 이유).
const SegmentBarItem = memo(function SegmentBarItem({ seg, colors }: { seg: RouteSegment; colors: ThemeColors }) {
  const [width, setWidth] = useState(0);
  const isRide = seg.type === 'SUBWAY' || seg.type === 'BUS' || seg.type === 'DRIVING';
  const bg = segmentColor(seg, colors);
  const textColor = isRide ? colors.inverseText : colors.mutedForeground;
  const isZero = seg.duration_min <= 0;
  const labelMinWidth = isZero ? 14 : 20 + String(seg.duration_min).length * 8;
  return (
    <View
      className="items-center justify-center px-0.5"
      style={{ flex: Math.max(seg.duration_min, 0.5), minWidth: labelMinWidth, backgroundColor: bg }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <SegmentTexture type={seg.type} width={width} colors={colors} />
      <Text className="text-[10px] font-bold" style={{ color: textColor }} numberOfLines={1}>
        {isZero ? '−' : `${seg.duration_min}분`}
      </Text>
    </View>
  );
});

// 구간별 진행 막대바 — 도보/지하철/버스/환승도보 비율대로 폭을 나누고 구간마다 소요시간 숫자를
// 표기한다(노선/역 정보는 아래 RouteSummary가 텍스트로 보여주므로 막대는 "비율 + 시간"만).
// 순수 비율(flex)만으로 폭을 정하면 짧은 구간은 라벨("7분")이 잘려 "7.." 처럼 보이거나 아예
// 안 보일 정도로 좁아진다 — 라벨이 온전히 들어갈 최소폭(minWidth)을
// 자릿수 기준으로 먼저 확보하고, 남는 공간만 duration_min 비율대로 나눠서 텍스트 가독성을
// 비율 정확도보다 우선한다. Yoga가 minWidth를 floor로 두고 나머지를 flexGrow로 재분배해준다.
// 0분 구간(내리자마자 바로 타는 즉시 환승 등)도 자리를 명시해줘야 유저가 "이 구간은 왜
// 경계가 없지?"라고 헷갈리지 않는다 — minWidth로 라벨 자리를 확보해 얇은 구분선으로 남기되,
// "0분"이라는 어색한 표기 대신 대시(−)로 표시한다.
export function SegmentBar({ segments, colors }: { segments: RouteSegment[]; colors: ThemeColors }) {
  return (
    <View className="flex-row h-7 rounded-[14px] overflow-hidden mt-2 mb-2.5">
      {segments.map((seg, i) => <SegmentBarItem key={i} seg={seg} colors={colors} />)}
    </View>
  );
}

// 노선명이 비어있을 때 보여줄 문구 — 목표 시각이 확정된 여정에서 그 구간의
// 유일한 버스 lane이 특수/한정 운행으로 제외되고 대체 lane이 없으면(bus_schedule.py
// _select_best_lane이 None 반환) segments[i].line_name이 빈 문자열로 온다. 백엔드는 이
// 구간을 버퍼 0으로 관대히 흡수해 후보 자체는 살려두는 기존 정책이라(안전한 쪽 근사),
// 프론트는 빈 텍스트로 어색하게 보이지 않도록 이 문구로 대체한다.
export const NO_LINE_NAME_LABEL = '노선 미상';

// 왼쪽 로고 아이콘(2026-11-08, 카카오맵 방식 색상 통일에 맞춰 "색깔 점" 대신 교체) —
// SUBWAY/BUS 아이콘 하나로, 배경색은 segmentColor()와 동일(SUBWAY=노선색, BUS=고정색).
const RouteNodeIcon = memo(function RouteNodeIcon({ segment, colors }: { segment: RouteSegment; colors: ThemeColors }) {
  const name = segment.type === 'BUS' ? 'directions-bus' : 'directions-subway';
  return (
    <View className="w-4 h-4 rounded-full items-center justify-center" style={{ backgroundColor: segmentColor(segment, colors) }}>
      <MaterialIcons name={name} size={10} className="text-inverseText" />
    </View>
  );
});

// 세그먼트의 노선명 부분 — SUBWAY 전용이다(2026-11-08 — BUS는 로고 옆에 더 이상 노선명을
// 안 붙이고, 아래 BusLineRows가 별도 줄에 배지+번호로 보여준다. 이 함수는 호출부가 이미
// segment.type !== 'BUS'일 때만 불러서 BUS 분기는 예전부터 죽은 코드였다 — 정리 겸 제거).
// 이름/색 둘 다 lane_id로 직접 매핑한다(transitLineInfo.ts) — 서버는 더 이상 노선명을
// 계산해 보내지 않는다(서울/부산처럼 같은 "1호선"이라도 lane_id가 달라야 색이 구분됨).
function LineNameSpan({ segment }: { segment: RouteSegment }) {
  const name = getSubwayLineName(segment.lane_id) ?? NO_LINE_NAME_LABEL;
  const color = getSubwayLineColor(segment.lane_id);
  return <Text className="text-sm font-bold" style={{ color }} numberOfLines={1}>{name}</Text>;
}

// 버스 유형(간선/지선/마을 등) 배지(2026-11-08, 카카오맵 참고) — 유형은 색깔 배지로, 번호는
// 검은 글씨로 분리해서 보여준다(RouteSummary/BusLineRows와 타임라인 승차 카드가 공유).
// 매핑 없는 유형(일반/좌석 등)은 배지 자체를 생략 — 번호만 보여준다. 색은 ODsay
// busLaneColor를 그대로 쓰고(자체 type→색 매핑표 없음), 없으면 BUS_SEGMENT_COLOR로 폴백.
export function BusTypeBadge({ busType, busLaneColor }: { busType: number | null | undefined; busLaneColor?: string | null }) {
  const label = getBusTypeLabel(busType);
  if (!label) return null;
  return (
    <View className="px-[5px] py-[1px] rounded-[4px]" style={{ backgroundColor: busLaneColor ?? BUS_SEGMENT_COLOR }}>
      <Text className="text-[11px] text-inverseText font-bold">{label}</Text>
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
export function BusLineRows({ segment, showInterval }: { segment: RouteSegment; showInterval: boolean }) {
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
      <View className="flex-row items-center gap-1 ml-[66px] mt-[-1px]">
        {groups.map((g, i) => (
          <React.Fragment key={i}>
            <BusTypeBadge busType={g.bus_type} busLaneColor={g.bus_lane_color} />
            <Text className="shrink text-[11px] text-foreground font-bold" numberOfLines={1} ellipsizeMode="tail">
              {g.names.map(shortLineName).join(', ')}{i < groups.length - 1 ? ',' : ''}
            </Text>
          </React.Fragment>
        ))}
        {extraCount > 0 && (
          <Text className="text-[11px] text-mutedForeground font-medium">외 {extraCount}대</Text>
        )}
      </View>
    );
  }
  return (
    <>
      {rows.map((l, i) => (
        <View key={l.name} className="flex-row items-center gap-1 ml-[66px] mt-[-1px]">
          <BusTypeBadge busType={l.bus_type} busLaneColor={l.bus_lane_color} />
          <Text className="shrink text-[11px] text-foreground font-bold" numberOfLines={1} ellipsizeMode="tail">
            {shortLineName(l.name)}
          </Text>
          <Text className="shrink-0 text-[11px] text-mutedForeground font-medium" numberOfLines={1}>
            {`| 배차간격 ${l.interval_min}분`}
            {i === rows.length - 1 && extraCount > 0 && ` | 외 ${extraCount}대`}
          </Text>
        </View>
      ))}
    </>
  );
}

// 승차/환승/하차 타임라인 — SUBWAY/BUS 구간의 start_name/end_name을
// 이어붙여서 만든다. 구버전 캐시라 이 필드가 없는 경우(하나라도 비어있으면) "undefined"를
// 보여주는 대신 그냥 숨긴다.
// 목록 화면 첫 승차 노드(버스)의 실시간 도착정보 요약 — 상세 화면(RouteMapDetailScreen)의
// 축약판. 카드 폭이 좁아 최대 2건만, 상세 화면처럼 배지+번호+N분+정류장을 한 줄
// 텍스트로 압축한다. 대체 노선이 도착시각순으로 병합된 행이라 행마다 번호/유형/색이
// 다를 수 있음(RouteSummary 윗부분의 BusLineRows와 동일 이유) — leg 대표 line_name이
// 아니라 그 행 고유 값을 쓴다. (지하철은 SubwayRealtimeDirectionRows가 따로 담당 —
// 레이아웃이 달라서 분리함.)
export function FirstLegRealtimeSummary({ arrival, lineName }: { arrival: LegArrival; lineName: string | null }) {
  // 칸마다 도착 시각이 있으면 N분, 없으면 그 칸의 상태(출발대기·회차대기·운행 종료)를 보여준다.
  // leg 자체가 null(조회 실패)인 경우는 애초에 이 컴포넌트가 안 불리고 기존 정적 표시(BusLineRows)로 폴백된다.
  return (
    <>
      {arrival.arrivals.slice(0, 2).map((slot, i) => {
        const rowBusNo = slot.line_name;
        return (
          <View key={i} className="flex-row items-center gap-1 ml-[66px] mt-[-1px]">
            {rowBusNo && <BusTypeBadge busType={slot.bus_type} busLaneColor={slot.bus_lane_color} />}
            <Text className="shrink text-[11px] text-foreground font-bold" numberOfLines={1} ellipsizeMode="tail">
              {shortLineName(rowBusNo ?? lineName ?? '')}
            </Text>
            <Text className="shrink-0 text-[11px] text-foreground font-bold" numberOfLines={1}>
              {slot.arrival_time ? (
                <Text className="text-destructive font-bold">{formatMinutesUntil(slot.arrival_time)}</Text>
              ) : (
                <Text className="text-[11px] text-foreground font-medium">{ARRIVAL_STATUS_LABEL[slot.status] ?? ''}</Text>
              )}
              {slot.arrival_time && slot.status === 'LEFT_DEPOT' && <Text className="text-[11px] text-foreground font-medium">{` ${ARRIVAL_STATUS_LABEL.LEFT_DEPOT}`}</Text>}
              {slot.stops_remaining != null && <Text className="text-[11px] text-foreground font-medium">{` ${slot.stops_remaining}정류장`}</Text>}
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
// 값(destination)을 우선 쓰고, 모르면(null) 정적 bound_for로 폴백 —
// "방면"(다음역)은 열차마다 안 바뀌는 플랫폼 고정 정보라 leg 대표값을 그대로 쓴다.
export function SubwayRealtimeDirectionRows({ arrival, fallbackDest, nextStop }: { arrival: LegArrival; fallbackDest: string | null | undefined; nextStop: string | null | undefined }) {
  return (
    <>
      {arrival.arrivals.slice(0, 2).map((slot, i) => {
        if (!slot.arrival_time) {
          return (
            <Text key={i} className="text-[11px] text-foreground font-medium ml-[66px] mt-[-1px]">
              {ARRIVAL_STATUS_LABEL[slot.status] ?? ''}
            </Text>
          );
        }
        const dest = slot.destination ?? fallbackDest;
        const label = [
          dest ? `${dest}행` : null,
          nextStop ? `${nextStop} 방면` : null,
        ].filter(Boolean).join(' | ');
        if (!label) return null;
        return (
          <Text key={i} className="text-[11px] text-mutedForeground ml-[66px] mt-[-1px]" numberOfLines={1}>
            <Text className="text-destructive font-bold">{formatMinutesUntil(slot.arrival_time)} </Text>
            {label}
          </Text>
        );
      })}
    </>
  );
}

export function RouteSummary({
  segments, boardingTime, firstLegArrival, colors,
}: {
  segments: RouteSegment[];
  boardingTime: string | null;
  firstLegArrival?: LegArrival | null;
  colors: ThemeColors;
}) {
  const rideSegments = segments.filter((s) => s.type === 'SUBWAY' || s.type === 'BUS');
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
    <View className="mt-2.5 mb-1 gap-1 relative">
      {/* 승차 아이콘~하차 아이콘을 관통하는 세로선(네이버지도 참고, 2026-11-08) — 중간에
          배차간격/방면 등 줄 수가 달라져도 항상 첫 아이콘 중심~마지막(하차) 아이콘 중심을
          그대로 잇는다. */}
      <View className="absolute left-[7px] top-2 bottom-2 w-0.5 bg-border" pointerEvents="none" />
      <View className="flex-row items-center gap-1.5">
        <RouteNodeIcon segment={first} colors={colors} />
        <View className="min-w-[38px]">
          {first.type !== 'BUS' && <LineNameSpan segment={first} />}
        </View>
        <Text className="text-sm text-foreground font-medium shrink" numberOfLines={1}>{first.start_name}</Text>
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
      ) : firstLegArrival && firstLegArrival.arrivals.length > 0 ? (
        // 실시간 도착정보가 있으면 정적 directionLabel 한 줄 대신, 열차마다 "N분
        // 행선지행 | 방면"을 요약 없이 그대로 보여준다(2026-11-10, 중복 제거 대신
        // 정직하게 전부 표시하는 쪽으로 변경).
        <SubwayRealtimeDirectionRows arrival={firstLegArrival} fallbackDest={first.bound_for} nextStop={first.next_stop_name} />
      ) : (
        directionLabel && (
          <Text className="text-[11px] text-mutedForeground ml-[66px] mt-[-1px]" numberOfLines={1}>
            <Text className="text-destructive font-bold">{formatBoardingClock24(boardingTime!)} </Text>
            {directionLabel}
          </Text>
        )
      )}
      {rideSegments.slice(0, -1).map((from, i) => {
        const to = rideSegments[i + 1];
        return (
          <React.Fragment key={i}>
            <View className="flex-row items-center gap-1.5">
              <RouteNodeIcon segment={to} colors={colors} />
              <View className="min-w-[38px]">
                {to.type !== 'BUS' && <LineNameSpan segment={to} />}
              </View>
              <Text className="text-sm text-foreground font-medium shrink" numberOfLines={1}>{from.end_name}</Text>
            </View>
            {to.type === 'BUS' && <BusLineRows segment={to} showInterval={false} />}
          </React.Fragment>
        );
      })}
      <View className="flex-row items-center gap-1.5">
        <View className="w-4 h-4 rounded-full border-2 border-muted bg-card" />
        <View className="min-w-[38px]">
          <Text className="text-sm font-bold text-mutedForeground">하차</Text>
        </View>
        <Text className="text-sm text-foreground font-medium shrink" numberOfLines={1}>
          {last.end_name}
        </Text>
      </View>
    </View>
  );
}

// 카드 하나의 출발 마감(departure_deadline)이 지났는지 — 구버전 캐시라 필드 자체가 없으면
// (RouteSummary 등과 동일 방어) 마감 판정 불가로 보고 false.
export function isDeadlinePassed(candidate: RouteCandidate, nowTick: number): boolean {
  return !!candidate.departure_deadline && new Date(candidate.departure_deadline).getTime() <= nowTick;
}

// SORT_METRIC_ORDER의 1~3순위를 먼저 비교하고, 동점이면 4순위(첫 역/정류장까지 도보시간)
// → 5순위(route_id)로 내려간다 — 5단계 비교다.
export function compareCandidates(a: RouteCandidate, b: RouteCandidate, sortOption: TransitPriorityType): number {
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

// "경로 없음" 안내 — 대중교통 목록 화면(RouteCandidatesListScreen)과 자가용 지도 화면
// (RouteDrivingMapScreen) 양쪽에서 그대로 재사용한다. data가 null/undefined(아직 폴링
// 응답 전)와 noCandidatesReason이 명시적으로 채워진 경우
// (WALK_ONLY/NO_ROUTE_EXISTS/ALL_ROUTES_LATE) 둘 다 같은 화면에서 다룬다 — "대기 중"과
// "확정된 이유"를 문구로만 구분하고 레이아웃은 동일하게 둬서 화면이 덜 들썩이게 한다.
export function NoCandidatesView({ data, isDriving, destLat, destLng, myStatus, displayDate, isLastMode }: {
  data: JourneyCandidates | null | undefined;
  isDriving: boolean;
  destLat?: number | null;
  destLng?: number | null;
  myStatus?: string;
  displayDate?: string;
  isLastMode?: boolean;
}) {
  const colors = useThemeColors();
  const kind = getNoCandidatesKind({ displayDate, myStatus, isLastMode });
  // ALL_ROUTES_LATE 길찾기 버튼용 — 매번 GPS를 새로 잡아 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts
  // 참고) 로딩 중임을 보여준다. 모드는 isDriving과 무관하게 항상 'car'로 연다 — 대중교통도
  // "전부 지각"이 확정된 상황이라 대중교통 길찾기를 다시 보여주는 건 의미가 없다.
  const [navigatingLate, setNavigatingLate] = useState(false);
  const handleNavigateLate = async () => {
    setNavigatingLate(true);
    try {
      await handleNavigateAlarm(destLat ?? null, destLng ?? null, true);
    } finally {
      setNavigatingLate(false);
    }
  };
  return (
    <View className="flex-1 items-center justify-center px-[30px]">
      {/* WALK_ONLY/ALL_ROUTES_LATE/NO_ROUTE_EXISTS/null을 구분해서 안내 */}
      <Text className={`text-sm text-mutedForeground text-center leading-5 ${(data?.noCandidatesReason === 'ALL_ROUTES_LATE' || data?.noCandidatesReason === 'NO_ROUTE_EXISTS') ? 'text-destructive font-semibold' : ''}`}>
        {data?.noCandidatesReason === 'WALK_ONLY'
          ? '가까운 거리라 대중교통 대신 도보로 안내하고 있어요.\n출발 알람은 평소처럼 정상 작동해요.'
          : data?.noCandidatesReason === 'NO_ROUTE_EXISTS'
          ? (isDriving
              ? '배나 비행기로만 갈 수 있는 곳이라 자가용 경로를 찾을 수 없어요.\n다른 이동 수단을 확인해 주세요.'
              : '이 목적지로 가는 지하철/버스 경로 자체가 없어요.\n다른 이동 수단을 확인해 주세요.')
          : data?.noCandidatesReason === 'ALL_ROUTES_LATE'
          ? (isDriving
              ? '지금 출발해도 목표 시각엔 도착하기 어려워요.'
              : '제시간에 도착할 수 있는 대중교통 경로가 없어요.\n택시 등 다른 이동 수단을 확인해 주세요.')
          : kind === 'finished'
          ? '도착을 마친 알람이에요.\n지나간 일정의 경로 정보는 제공되지 않아요.'
          : kind === 'scheduled'
          ? '아직 경로를 계산하지 않았어요.\n당일 새벽 5시 이후 위치를 받으면 표시돼요.'
          : '아직 계산된 경로 후보가 없어요.\n위치 정보를 받으면 표시됩니다.'}
      </Text>
      {data?.noCandidatesReason === 'ALL_ROUTES_LATE' && destLat != null && destLng != null && (
        <TouchableOpacity className="flex-row items-center justify-center gap-1.5 mt-4 py-3 px-5 bg-inverseSurface rounded-3xl min-w-[180px]" onPress={handleNavigateLate} disabled={navigatingLate}>
          {navigatingLate
            ? <ActivityIndicator size="small" color={colors.inverseText} />
            : <>
                <Image source={require('../../../assets/images/kakaomap_basic.png')} className="w-[18px] h-[18px] rounded-[4px]" />
                <Text className="text-sm font-semibold text-inverseText">카카오맵으로 바로 가기</Text>
              </>}
        </TouchableOpacity>
      )}
    </View>
  );
}

// 목록 화면(RouteCandidatesListScreen)과 자가용 지도 화면(RouteDrivingMapScreen) 양쪽에서
// 그대로 재사용.
export function RouteCandidatesHeader({ onBack, destination }: { onBack: () => void; destination: string }) {
  return (
    <View className="flex-row items-center justify-between px-5 py-4">
      <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" onPress={onBack}>
        <Feather name="chevron-left" size={22} className="text-foreground" />
      </TouchableOpacity>
      <Text className="text-base font-semibold text-foreground flex-1 text-center" numberOfLines={1}>{destination} 경로</Text>
      <TouchableOpacity
        className="w-9 h-9 rounded-full items-center justify-center"
        onPress={() => Alert.alert('안내', '원하는 경로를 터치하면 해당 알림으로 변경돼요.')}
      >
        <Feather name="info" size={20} className="text-mutedForeground" />
      </TouchableOpacity>
    </View>
  );
}

export function CandidateCard({ candidate, firstLegArrival, isCurrent, selecting, disabled, onPress, onViewRoute }: { candidate: RouteCandidate; firstLegArrival?: LegArrival | null; isCurrent: boolean; selecting: boolean; disabled: boolean; onPress: () => void; onViewRoute?: () => void }) {
  const colors = useThemeColors();
  const segments = candidate.segments;
  const priorityLabels = (candidate.priority_types ?? []).map((t) => PRIORITY_LABELS[t]).filter(Boolean);
  // 현재 알림(대표) 카드는 READY가 아니게 돼도 흐리지 않는다 — 유저가 "내가 탈 경로"로 계속
  // 참고할 수 있어야 하므로, 흐림 처리는 더 이상 선택 가능성이 없는 미채택 카드에만 준다.
  const dimmed = disabled && !isCurrent;
  // 대중교통만 — 도보 구간 좌표가 2개 이상이거나(직선으로라도 그릴 수 있음) SUBWAY의
  // ride_lane_legs(온디맨드로 승차 구간 곡선을 더 받아올 수 있음)가 있으면
  // 버튼을 보여준다. 둘 다 없으면(구버전 캐시, WALK_ONLY 등) 그릴 경로 자체가 없다.
  // DRIVING은 지도가 항상 메인 화면이라 이 버튼이 따로 필요 없다.
  const canViewRoute = candidate.transit_type !== 'DRIVING'
    && ((candidate.coords?.length ?? 0) >= 2 || (candidate.ride_lane_legs?.length ?? 0) >= 1);

  return (
    <TouchableOpacity
      className={`bg-input rounded-2xl px-4 py-3.5 mb-3 ${isCurrent ? 'border-2 border-personal bg-personalTint' : 'border border-border'} ${dimmed ? 'opacity-50' : ''}`}
      activeOpacity={0.7}
      disabled={selecting || disabled}
      onPress={onPress}
    >
      <View className="flex-row items-center justify-between mb-2.5">
        <View className="flex-row items-baseline shrink">
          <Text className="text-[15px] font-bold text-foreground">{formatDurationMin(candidate.duration_sec)}</Text>
          <Text className="text-xs text-muted mx-1.5">|</Text>
          {/* 자가용은 도착 예정 시각이 항상 목표시각과 같아 표시 의미가 없으므로 거리로
              대체한다. distance_meter가 없는 구버전 캐시는 방어적으로 대중교통과
              동일하게 도착시각을 보여준다. */}
          {candidate.transit_type === 'DRIVING' && candidate.distance_meter != null ? (
            <Text className="text-[13px] font-semibold text-mutedForeground">{formatDistanceKm(candidate.distance_meter)}</Text>
          ) : (
            <Text className="text-[13px] font-semibold text-mutedForeground">{formatArrivalClock(candidate.arrival_time)}</Text>
          )}
        </View>
        <View className="flex-row items-center gap-1.5">
          {priorityLabels.map((label) => (
            <View key={label} className="bg-border rounded-[10px] px-2 py-[3px]">
              <Text className="text-[11px] font-semibold text-mutedForeground">{label}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 자가용은 구간이 항상 1개뿐이라(도보/환승 없음) SegmentBar가 색칠된 단색 막대 하나로만
          그려져 정보 없이 자리만 차지한다 — 대신 준비 시작/출발 마감을 두 줄로
          크게 보여준다. departure_deadline은 구버전 캐시엔 없을 수 있어(없으면 "NaN시 NaN분"
          대신 생략, RouteSummary와 동일한 방어) 그 줄만 건너뛴다. */}
      {candidate.transit_type === 'DRIVING' ? (
        <View className="gap-1 mb-2.5">
          <Text className="text-sm text-mutedForeground font-semibold">준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
          {candidate.departure_deadline && (
            <Text className="text-sm text-mutedForeground font-semibold text-destructive font-bold">출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
          )}
        </View>
      ) : (
        <View className="flex-row items-center gap-1 mb-2.5 flex-wrap">
          <Text className="text-xs text-mutedForeground font-medium">준비 시작 {formatColonClock(candidate.departure_alarm_time)}</Text>
          {candidate.departure_deadline && (
            <>
              <Feather name="arrow-right" size={10} className="text-muted" />
              <Text className="text-xs text-mutedForeground font-medium text-destructive font-bold">출발 마감 {formatColonClock(candidate.departure_deadline)}</Text>
            </>
          )}
        </View>
      )}

      {candidate.transit_type !== 'DRIVING' && segments && segments.length > 0 && (
        <>
          <SegmentBar segments={segments} colors={colors} />
          <RouteSummary
            segments={segments}
            boardingTime={candidate.boarding_time}
            firstLegArrival={firstLegArrival}
            colors={colors}
          />
        </>
      )}

      <View className="h-px bg-border mt-1 mb-2.5" />

      <View className="flex-row items-center justify-between flex-wrap">
        <Text className="text-xs text-mutedForeground">
          {/* 자가용은 환승/도보 개념이 없어 "환승 없음 | 도보 0분"처럼 어색한 문구 대신
              택시비를 보여준다(TMap 응답에 연료비 필드는 없어서 택시비만 표시).
              taxi_fare가 없는 구버전 캐시는 방어적으로 이동수단만 표기. */}
          {candidate.transit_type === 'DRIVING' ? (
            candidate.taxi_fare != null ? `택시비 약 ${formatWon(candidate.taxi_fare)}` : '자동차로 이동'
          ) : (
            <>
              {candidate.transfer_count === 0 ? '환승 없음' : `환승 ${candidate.transfer_count}회`}
              {' '}<Text className="text-xs text-muted mx-1.5">|</Text>{' '}
              도보 {candidate.total_walk_time}분
            </>
          )}
        </Text>
        <View className="flex-row items-center gap-2">
          {canViewRoute && (
            <TouchableOpacity className="flex-row items-center gap-1 bg-secondaryTint rounded-[10px] px-2 py-1" onPress={onViewRoute} hitSlop={8}>
              <Feather name="map" size={12} className="text-secondary" />
              <Text className="text-[11px] font-bold text-secondary">동선 보기</Text>
            </TouchableOpacity>
          )}
          {selecting ? (
            <ActivityIndicator size="small" color={colors.personal} />
          ) : isCurrent ? (
            <View className="bg-personal rounded-[10px] px-2 py-[3px]">
              <Text className="text-[11px] font-bold text-inverseText">현재 알림</Text>
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
}
