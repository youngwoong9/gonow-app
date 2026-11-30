import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { toDateKey } from '@/src/utils/repeatDates';
import { serviceDayOf } from '@/src/utils/serviceDay';
import { createApiClient } from './client';

// 여정 삭제/수정 성공 시 그 여정의 후보 카드 캐시를 비운다 — 삭제됐거나 목적지/시간/
// 이동수단이 바뀐 여정의 캐시가 계속 남아있을 이유가 없다.
function clearJourneyCandidates(journeyId: number): void {
  useRouteCandidatesStore.getState().clear(`j_${journeyId}`).catch(() => {});
}

function clearTodayCandidates(today: { journey_id: number } | null | undefined): void {
  if (today) clearJourneyCandidates(today.journey_id);
}

export type TransportType = 'TRANSIT' | 'DRIVING';

export type PersonalJourneyPayload = {
  target_time: string;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  transport_type: TransportType;
  repeat_days: number;
};

export type LastTransitJourneyPayload = {
  calendar_date: string;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  repeat_days: number;
};

export type JourneyStatus = 'SCHEDULED' | 'READY' | 'DEPARTING' | 'MOVING' | 'ARRIVED' | 'NEARDEST';

export type TodayJourney = {
  journey_id: number;
  journey_status: JourneyStatus;
};

// 알람 관리(생성/수정) 응답 — definition_id가 관리용 ID, today는 지금 추적할 회차(없으면 null).
export type DefinitionSaveResponse = {
  message: string;
  data: {
    definition_id: number;
    today: TodayJourney | null;
  };
};

export type TrackingAction =
  | { type: 'start'; journeyId: number }
  | { type: 'stop'; journeyId: number }
  | { type: 'none' };

// 저장 직후 추적을 어떻게 할지 — 스위치가 켜져 있고 오늘 회차가 READY면 시작, 오늘 회차가 없어졌으면 수정 전에
// 추적하던 회차를 정지한다(생성 직후엔 정지할 대상이 없다).
export function trackingActionAfterSave(today: TodayJourney | null, previousJourneyId?: number, isActive = true): TrackingAction {
  if (isActive && today?.journey_status === 'READY') return { type: 'start', journeyId: today.journey_id };
  if (previousJourneyId != null && today == null) {
    return { type: 'stop', journeyId: previousJourneyId };
  }
  return { type: 'none' };
}

// 구간별 진행 막대바 렌더링용 — 도보→역까지가 첫 구간,
// 목적지까지 도보가 마지막 구간으로 이미 포함된 전체 여정 순서. line_name은 BUS
// 구간에서만 채워짐(버스 번호, 그 자체가 식별자). SUBWAY는 대신 lane_id가 채워진다
// (2026-11-08 — 서버가 더 이상 노선명을 계산하지 않고, "이름/색상" 전부 lane_id
// 기반으로 프론트가 직접 매핑한다. transitLineInfo.ts 참고).
export type RouteSegment = {
  type: 'WALK' | 'SUBWAY' | 'BUS' | 'TRANSFER_WALK' | 'DRIVING';
  line_name: string | null;
  duration_min: number;
  // 도보/환승도보 전용(maasRP 기반) — 시간표 기반 지하철 단독 후보는 거리 소스가 없어 null.
  distance_meter?: number | null;
  // 승차/환승/하차 이름 요약 — SUBWAY/BUS 구간에서만 채워짐.
  start_name?: string | null;
  end_name?: string | null;
  // ODsay lane.type(버스 세부 종류 코드) — BUS 구간에서만 채워짐. 유형 라벨(간선/지선 등)
  // 표시에만 쓰고, 색은 아래 bus_lane_color를 쓴다.
  bus_type?: number | null;
  // ODsay maasRP lane.busLaneColor(BUS 구간에서만 채워짐, 2026-11-08) — 노선 뱃지 색을
  // 서버가 그대로 흘려보내는 값. 지자체별 자체 매핑표는 유지보수 실익이 없다고 판단해
  // 안 쓴다(theme.ts staticColors.bus 주석 참고) — 값이 없으면 BUS_SEGMENT_COLOR로 폴백.
  bus_lane_color?: string | null;
  // 대안 노선이 2개 이상 합쳐진 BUS 세그먼트에서만 채워짐 — 목록 텍스트에서 노선별로
  // 원래 색+배차간격을 따로 보여줄 때 씀(막대바는 BUS 공통 고정색이라 안 씀).
  alt_lines?: { name: string; bus_type: number | null; bus_lane_color: string | null; interval_min: number | null }[] | null;
  // alt_lines가 채워진 경우에만 값 있음(2026-11-08) — 카드에 보여주는 상위 2개 외에
  // 실제로 몇 대가 더 있는지. "외 N대" 표시용(네이버지도 참고) — 서버가 상위 2개를 어떤
  // 기준(배차간격→유형우선순위)으로 고를지 이미 정렬 로직을 갖고 있어서, 프론트가 같은
  // 판단을 다시 구현해 둘이 어긋날 위험 없이 서버 값을 그대로 쓴다.
  alt_lines_extra_count?: number | null;
  // 배차간격(분, BUS 구간에서만) — 대표 노선의 값, 첫 승차 구간 UI 표시에 사용.
  interval_min?: number | null;
  // "OO행 | OO역 방면" 표기용(SUBWAY만) — bound_for는 종착지, next_stop_name은 다음 정차역.
  bound_for?: string | null;
  next_stop_name?: string | null;
  // ODsay 공식 "지하철 노선 타입" 코드(SUBWAY 구간에서만 채워짐, 2026-11-08) — 이름/색상
  // 매핑의 유일한 키. 이름은 transitLineInfo.ts의 LANE_ID_TO_DISPLAY_NAME, 색상은
  // theme.ts의 staticColors.subway.byLaneId 참고.
  lane_id?: number | null;
};

// 후보 알림 카드 하나 — SUBWAY/BUS 모드 성공 시에만 옴,
// 그 외엔 LocationResponse.data.candidates 자체가 undefined/null.
export type RouteCandidate = {
  departure_alarm_time: string;
  // 도보시간까지만 뺀, 준비시간은 안 뺀 "진짜 마지노선" — 이 시각 넘으면 뛰어도
  // 이 열차는 못 탄다는 뜻. departure_alarm_time(1단계 알람, "준비를 시작해야 하는 시각")과
  // 별개 정보라 카드에 같이 보여준다. optional인 이유: 이 필드 추가 이전에 AsyncStorage에
  // 캐싱돼있던 구버전 후보 데이터엔 없을 수 있음(RouteCandidatesView의 방어 처리 참고).
  departure_deadline?: string;
  // 자가용(DRIVING) 후보는 항상 null — "나가는 순간"과 "운전 시작"이 같은 시점이라
  // 대중교통처럼 별도 탑승 시각 개념이 없음.
  boarding_time: string | null;
  arrival_time: string;
  duration_sec: number;
  transfer_count: number;
  walk_to_station_min: number;
  total_walk_time: number;
  which_station: string;
  // 이 후보가 이 이동수단 풀 안에서 최단시간/최소환승인지 알려주는 정보성 태그
  // ('MIN_TIME'/'MIN_TRANSFER', 보통 1개) — 순수 표시용이며, 탭 동작(selectPriority)과는
  // 무관하다.
  priority_types?: string[];
  segments?: RouteSegment[];
  // 이 후보의 이동수단 — optional인 이유는 위 departure_deadline과 동일(이 필드
  // 추가 이전 캐시엔 없을 수 있음).
  transit_type?: 'SUBWAY' | 'BUS' | 'MIXED' | 'DRIVING';
  // 플라스크가 뽑은 실제 대표 후보 표시 — "현재 알림" 배지는 이 값을 그대로
  // 읽는다. optional인 이유는 위 필드들과 동일(이 필드 추가 이전 캐시엔 없을 수 있음).
  is_representative?: boolean;
  // DRIVING 전용 — arrival_time이 자가용에서는 항상 목표시각 그대로라(도착
  // 예정 표시가 의미 없음) 카드에 대신 보여줄 값. 대중교통 후보에서는 항상 null/undefined.
  distance_meter?: number | null;
  taxi_fare?: number | null;
  // 지도 화면(네이버맵 SDK) 경로선 렌더링용 — DRIVING은 TMap 응답 좌표 그대로. SUBWAY/BUS/
  // MIXED는 승차 구간이 저밀도 좌표(원본 ODsay/maasRP 응답 그대로)만 채워져 있고, "동선
  // 보기" 탭 시 ride_lane_legs로 더 정밀한 곡선을 온디맨드로 받아야 한다. 도보 구간은
  // 이미 실제 도로 기반 좌표라 추가 조회가 필요 없다.
  coords?: { lat: number; lng: number }[] | null;
  // coords 앞/뒤에서 도보 구간 경계를 알려주는 옛 방식(SUBWAY 전용) — 처음/마지막 도보만
  // 구분하고, 중간 환승 도보는 ODsay 자체에 좌표가 없어 직선 근사로 처리하므로 경계
  // 표시가 필요 없다. BUS/MIXED는 아래 coord_segments를 쓴다.
  walk_to_board_point_count?: number | null;
  walk_from_alight_point_count?: number | null;
  // coords 안에서 도보/승차 구간 경계를 순서대로 나열(BUS/MIXED 전용) —
  // SUBWAY와 달리 중간 환승 도보도 실제 좌표가 있어서(maasRP routes[].xyInfos) 처음/
  // 마지막 2개로 단순화할 수 없다. RIDE 항목은 ride_lane_legs와 순서가 1:1 대응되므로,
  // n번째 RIDE 구간의 좌표를 ride_lane_legs[n]으로 온디맨드 교체하면 된다.
  coord_segments?: { kind: 'WALK' | 'RIDE'; count: number }[] | null;
  // "동선 보기" 탭 시 온디맨드 좌표 조회 API에 그대로 되돌려줘야 하는 구간 설명자
  // (SUBWAY/BUS 공통). 비어있으면(또는 null) 더 가져올 승차 구간 곡선이 없다는 뜻.
  // start_name/end_name/start_local_station_id 등 백엔드가 채워주는 필드는 프론트가
  // 내용을 몰라도 그대로 되돌려 보내기만 하면 된다(opaque 값, 타입에 일부러 다 안
  // 적는다) — mode/lane_id만 색칠에 직접 쓴다(SUBWAY는 lane_id, BUS는 고정색). line_name은
  // BUS만 값이 있고(버스 번호, 식별자) SUBWAY는 null — 서버가 더 이상 노선명을 계산하지
  // 않는다. stops는 아래 별도 선언(화면에 직접 표시하는 용도로 쓰기 시작해서 opaque가
  // 아님). 응답 legs는 이 배열과 길이·순서가 항상 같다(실패한 leg는 null) — 색은
  // 응답이 아니라 같은 인덱스의 요청 쪽 mode/lane_id로 결정해야 한다.
  // 실시간 도착정보 배지의 유형 라벨/색은 leg 대표값이 아니라 /api/arrival/realtime
  // 응답의 행 단위 arrival_bus_types/arrival_bus_lane_colors를 쓴다(2026-11-08) — 대안
  // 노선이 병합되면 행마다 유형이 다를 수 있어서 leg 대표값으로는 틀릴 수 있기 때문
  // (arrival.ts 참고).
  // way_code는 SUBWAY leg 전용(BUS는 null) — 실시간 도착정보 조회(/api/arrival/realtime)의
  // 방향 판정용 opaque 값(1=상행/2=하행), 그대로 되돌려 보내기만 하면 된다(arrival.ts 참고).
  ride_lane_legs?: {
    lane_id: number; start_id: number; end_id: number;
    line_name: string | null; start_name: string; end_name: string;
    mode?: 'SUBWAY' | 'BUS';
    way_code?: number | null;
    // 승차~하차 전체 정차역(노선 진행 순서, 양끝 포함) 이름 목록 — 타임라인 "N개
    // 정류장/역 이동" 펼치기 UI용(SUBWAY/BUS 공통). lat/lng/local_station_id는 여전히
    // opaque로 둔다(지도 폴백용, 화면 표시엔 안 씀). ars_id(ARS 번호, BUS 전용 — SUBWAY는
    // 항상 null, 2026-11-08)는 승차/하차 줄 아래 작게 보여주는 보조 정보라 opaque가
    // 아니다 — stops[0]이 승차 지점, stops[stops.length-1]이 하차 지점.
    stops?: { name: string; ars_id?: string | null }[] | null;
    // 타임라인 "OO행 | OO역 방면" 표시용(SUBWAY 전용, BUS는 null). bound_for는 그
    // 열차의 실제 행선지, next_stop_name은 바로 다음역 — RouteSegment와 동일 개념.
    bound_for?: string | null;
    next_stop_name?: string | null;
    // 빠른환승 "차량-문" 표시용(SUBWAY 전용, BUS는 null) — 환승 관련 구간에만 채워지고
    // 최종 하차 구간은 항상 null.
    fast_transfer?: string | null;
  }[] | null;
  // 물리적 경로 고유 식별자 — 수동 선택(pin)한 카드 판별용. optional인 이유는 위와 동일.
  route_id?: string;
  // 승차/하차 출구 번호+좌표 — MIXED는 maasRP가 직접 주는 값, SUBWAY 단독은
  // OSM 자체 수집 데이터로 서버가 별도 계산한 값. BUS 단독은 지하철 leg 자체가 없어 null.
  board_exit_no?: string | null;
  board_exit_lat?: number | null;
  board_exit_lng?: number | null;
  alight_exit_no?: string | null;
  alight_exit_lat?: number | null;
  alight_exit_lng?: number | null;
};

export type LocationResponse = {
  status: boolean;
  message: string;
  data: {
    journey_status: JourneyStatus;
    departure_alarm_time: string;
    preparation_time: number;
    interval: number | null;
    which_station: string | null;
    boarding_time: string | null;
    candidates?: RouteCandidate[];
    // candidates가 비어있는 이유 — "WALK_ONLY"(도보 확정) / "ALL_ROUTES_LATE"(경로는
    // 있지만 전부 지각) / "NO_ROUTE_EXISTS"(경로 자체가 없음) / null(아직 계산 전)
    no_candidates_reason?: string | null;
    // 재계산이 일어난 GPS 좌표를 역지오코딩한 출발지 동 이름 — 재계산이 없는 폴링에서도
    // 서버 캐시 기준으로 항상 채워져서 온다(없으면 null).
    origin_name?: string | null;
  };
};

export type JourneyDetail = {
  journey_id: number;
  definition_id?: number | null;
  journey_type: 'PERSONAL' | 'LAST_TRANSIT';
  journey_status: JourneyStatus;
  // 막차(journey_type === 'LAST_TRANSIT')에서 서버가 아직 계산 전이면 null — 개인은 항상 non-null
  target_time: string | null;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  transport_type: TransportType;
  repeat_days: number;
  is_active: boolean;
  // 서버 캐시(RouteCandidateStore, 다음 새벽 5시 만료)에서 복원한 값 — 앱을 켤 때 복원 플로우
  // (restoreReadyAlarms)가 스위치 OFF 알람까지 포함해 이 상세조회로 인메모리 routeCandidatesStore를 채운다. 캐시가 없으면
  // (ARRIVED 이후, 5시 만료 등) 전부 null.
  candidates?: RouteCandidate[];
  no_candidates_reason?: string | null;
  origin_name?: string | null;
};

export type JourneyDetailResponse = {
  message: string;
  data: JourneyDetail;
};

// 수정 화면용 규칙 상세 — 추적 상태/후보 카드는 담기지 않는다(그건 회차 상세 JourneyDetail).
export type DefinitionDetail = {
  definition_id: number;
  journey_type: 'PERSONAL' | 'LAST_TRANSIT';
  calendar_date: string;
  // 개인은 'HH:mm:ss', 막차는 null
  target_time_of_day: string | null;
  dest_name: string;
  dest_address: string;
  dest_lat: number;
  dest_lng: number;
  transport_type: TransportType;
  repeat_days: number;
  is_active: boolean;
  today: TodayJourney | null;
};

export type DefinitionDetailResponse = {
  message: string;
  data: DefinitionDetail;
};

const DAY_BITS: Record<string, number> = {
  '월요일마다': 1,
  '화요일마다': 2,
  '수요일마다': 4,
  '목요일마다': 8,
  '금요일마다': 16,
  '토요일마다': 32,
  '일요일마다': 64,
};

// Date.getDay()(0=일~6=토) 인덱스 기준 — MainCalendarScreen.tsx의 DAY_TO_BIT와 동일한 매핑
const DAY_OF_WEEK_TO_BIT = [64, 1, 2, 4, 8, 16, 32];

// repeatDaysMask를 넘기면(반복 알람) 단순히 "다음 날"이 아니라 실제 반복 요일과 일치하면서
// 동시에 미래인 첫 날짜까지 전진한다 — 요일 체크 없이 하루씩만 전진하면(과거 버전의 버그)
// 반복 패턴과 무관한 날짜가 앵커가 되어버려 또 다른 유령 발생일을 만들 수 있다.
export function ensureFutureDateTime(date: string, targetTime: string, repeatDaysMask?: number): { date: string; target_time: string } {
  const now = new Date();
  // 아직 안 지났으면 그대로 둔다 — date가 repeat 요일과 안 맞아도(예: 다른 요일로 앵커를
  // 직접 고른 경우) 그건 정상 허용 범위(캘린더 표시 쪽에서 앵커는 항상 유효 발생일로 취급함) —
  // 여기서 강제로 맞추지 않는다. 아래 전진 로직은 "이미 지나서 어쩔 수 없이 옮겨야 할 때"만 탄다.
  if (new Date(targetTime) > now) return { date, target_time: targetTime };
  const matchesRepeat = (d: Date) => !repeatDaysMask || (repeatDaysMask & DAY_OF_WEEK_TO_BIT[d.getDay()]) !== 0;

  const timePart = targetTime.split('T')[1];
  const d = new Date(date);
  do {
    d.setDate(d.getDate() + 1);
  } while (
    new Date(`${d.toISOString().split('T')[0]}T${timePart}`) <= now ||
    !matchesRepeat(d)
  );

  const advancedDate = d.toISOString().split('T')[0];
  // date도 target_time과 같은 날짜로 함께 이동시킨다 — date만 원래 날짜(예: 오늘)에
  // 남아있으면 "이미 지난 시각의 오늘"이 유효한 발생일처럼 취급돼버린다.
  return { date: advancedDate, target_time: `${advancedDate}T${timePart}` };
}

export function repeatDaysToMask(repeat: string[]): number {
  if (repeat.includes('안함') || repeat.length === 0) return 0;
  return repeat.reduce((acc, day) => acc | (DAY_BITS[day] ?? 0), 0);
}

// 반복 알람의 앵커(첫 날짜)가 이미 지났을 때, "전체 관리" 목록 카드에 보여줄 다음 발생일을
// 계산한다. 오늘이 반복 요일에 해당하면 오늘 그대로 반환(서버가 이미 오늘 기준으로 상태를
// 갱신해뒀으므로 실시간 상태를 신뢰할 수 있음) — 오늘이 반복 요일이 아니면(예: 화요일→다음
// 월요일처럼 요일 사이 텀이 있는 경우) 다음으로 일치하는 미래 날짜까지 전진시킨다. 이 미래
// 날짜는 서버가 아직 계산한 적 없으므로, 호출부가 getAlarmTimeDisplay에 그대로 넘기면
// displayDate > todayStr 분기를 타서 자연스럽게 D-day로 표시된다(캘린더의 "다가오는 일정"
// 위젯과 동일한 방식 — MainCalendarScreen.tsx의 DAY_TO_BIT 전개 로직 참고).
// 막차는 반복 요일이 서비스데이 기준이라 byServiceDay=true로 부른다 — 자정~05시에 진행 중인 전날 밤 회차가
// "오늘"로 잡혀야 서버가 내려준 상태와 맞는다. 개인 알람은 울리는 달력 날짜 기준이라 기본값(달력)을 쓴다.
export function nextOccurrenceDate(anchor: string, repeatMask: number, now: Date = new Date(), byServiceDay = false): string {
  const anchorKey = anchor.split('T')[0];
  if (!repeatMask) return anchorKey;
  const today = byServiceDay ? serviceDayOf(now) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (anchorKey >= todayKey) return anchorKey;
  if ((repeatMask & DAY_OF_WEEK_TO_BIT[today.getDay()]) !== 0) return todayKey;
  const d = new Date(today);
  do {
    d.setDate(d.getDate() + 1);
  } while ((repeatMask & DAY_OF_WEEK_TO_BIT[d.getDay()]) === 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 막차 저장에 보낼 날짜. 1회성이 지난 날이면 null. 반복의 지난 앵커는 오늘 밤(서비스데이)부터 첫 반복일로 옮긴다
// — 내일 이후로 밀면 서버가 오늘 밤 회차를 지운다.
export function lastTransitSaveDate(date: string, repeatMask: number, now: Date = new Date()): string | null {
  const next = nextOccurrenceDate(date, repeatMask, now, true);
  return next < toDateKey(serviceDayOf(now)) ? null : next;
}

export function maskToRepeatDays(mask: number): string[] {
  if (mask === 0) return ['안함'];
  return Object.entries(DAY_BITS)
    .filter(([, bit]) => mask & bit)
    .map(([day]) => day);
}

// maskToRepeatDays()가 돌려주는 문자열 배열을 "매일"/"주중"/"주말"/"월, 수" 같은 짧은
// 표시 라벨로 축약 — 알람 카드에 반복 요일을 보여주는 모든 화면이 공용으로 쓴다.
export function getRepeatLabel(repeat: string[]): string {
  if (repeat.includes('안함') || repeat.length === 0) return '안함';
  const weekdays = ['월요일마다', '화요일마다', '수요일마다', '목요일마다', '금요일마다'];
  const weekend = ['토요일마다', '일요일마다'];
  const all = [...weekdays, ...weekend];
  if (all.every((d) => repeat.includes(d))) return '매일';
  if (weekdays.every((d) => repeat.includes(d)) && repeat.length === weekdays.length) return '주중';
  if (weekend.every((d) => repeat.includes(d)) && repeat.length === weekend.length) return '주말';
  return repeat.map((r) => r.replace('요일마다', '')).join(', ');
}

export function targetTimeToAmpmHourMinute(targetTime: string | null): { ampm: string; hour: string; minute: string } {
  // targetTime이 null이면(막차 모드 계산 전) 호출부가 이 반환값을 화면에 안 쓰는 게 원칙 —
  // 그래도 타입상 항상 유효한 문자열을 돌려줘야 해서 안전한 자리표시자를 준다.
  if (targetTime == null) {
    return { ampm: '오전', hour: '12', minute: '00' };
  }
  const d = new Date(targetTime);
  const h = d.getHours();
  return {
    ampm: h < 12 ? '오전' : '오후',
    hour: String(h % 12 || 12),
    minute: String(d.getMinutes()).padStart(2, '0'),
  };
}

// 규칙의 target_time_of_day('HH:mm:ss')를 휠 값으로 — targetTimeToAmpmHourMinute와 같은 표기를 쓴다.
export function timeOfDayToAmpmHourMinute(timeOfDay: string | null): { ampm: string; hour: string; minute: string } {
  if (timeOfDay == null) return targetTimeToAmpmHourMinute(null);
  const [h, m] = timeOfDay.split(':').map((v) => parseInt(v, 10));
  return {
    ampm: h < 12 ? '오전' : '오후',
    hour: String(h % 12 || 12),
    minute: String(m).padStart(2, '0'),
  };
}

export function toTargetTime(date: string, ampm: string, hour: string, minute: string): string {
  let h = parseInt(hour, 10);
  if (ampm === '오전') {
    if (h === 12) h = 0;
  } else {
    if (h !== 12) h += 12;
  }
  return `${date}T${String(h).padStart(2, '0')}:${minute}:00`;
}

export function createJourneysApi() {
  const { request } = createApiClient({ authenticated: true });

  return {
    createPersonal: (body: PersonalJourneyPayload) =>
      request<DefinitionSaveResponse>('/api/journey-definitions/personal', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    updatePersonal: (definitionId: number, body: PersonalJourneyPayload) =>
      request<DefinitionSaveResponse>(`/api/journey-definitions/personal/${definitionId}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }).then((res) => { clearTodayCandidates(res.data?.today); return res; }),

    // 회차(오늘 추적 대상) 상세 — 후보 카드 복원과 목적지 조회용. 수정 화면은 getDefinition을 쓴다.
    getJourney: (journeyId: number) =>
      request<JourneyDetailResponse>(`/api/journeys/${journeyId}`, { method: 'GET' }),

    getDefinition: (definitionId: number) =>
      request<DefinitionDetailResponse>(`/api/journey-definitions/${definitionId}`, { method: 'GET' }),

    createLastTransit: (body: LastTransitJourneyPayload) =>
      request<DefinitionSaveResponse>('/api/journey-definitions/last-transit', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    updateLastTransit: (definitionId: number, body: LastTransitJourneyPayload) =>
      request<DefinitionSaveResponse>(`/api/journey-definitions/last-transit/${definitionId}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }).then((res) => { clearTodayCandidates(res.data?.today); return res; }),

    toggleActive: (definitionId: number, isActive: boolean) =>
      request<{ status: boolean; message: string; data: null }>(`/api/journey-definitions/${definitionId}/active`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: isActive }),
      }),

    // 후보 알림 카드 탭 → 이번 대표만 교체한다(플라스크 재호출 없음). 막차는 목표 시각이 고른
    // 경로의 도착 시각이라 arrivalTime도 보낸다. 다음 재계산(GPS 갱신)에서는 이 선택과
    // 무관하게 항상 회원 전역 설정 기준으로 대표가 다시 뽑힌다.
    selectPriority: (journeyId: number, departureAlarmTime: string, arrivalTime: string, routeId?: string | null) =>
      request<{ status: boolean; message: string; data: null }>(`/api/journeys/${journeyId}/priority-selection`, {
        method: 'PATCH',
        body: JSON.stringify({ departure_alarm_time: departureAlarmTime, arrival_time: arrivalTime, route_id: routeId }),
      }),

    // 후보 카드 캐시는 회차(추적) ID로 저장돼 있어서, 규칙 삭제 때 그 회차 ID를 같이 받아 비운다.
    deleteDefinition: (definitionId: number, trackingJourneyId?: number | null) =>
      request<{ status: boolean; message: string; data: null }>(`/api/journey-definitions/${definitionId}`, {
        method: 'DELETE',
      }).then((res) => { if (trackingJourneyId != null) clearJourneyCandidates(trackingJourneyId); return res; }),

    // "동선 보기" 탭 시점에만 호출되는 온디맨드 승차 구간 좌표 조회 — 후보 카드의
    // ride_lane_legs를 그대로 되돌려 보내면 실제 선로/도로 곡선을 받는다. journeyId와
    // 무관한 순수 조회라 개인/막차/그룹 공통으로 쓴다. 응답 legs는 요청과 길이·순서가
    // 항상 같다(실패한 leg는 null) — 지도 선 색은 mode 무관 고정색(BUS_SEGMENT_COLOR)과
    // getSubwayLineColor(lane_id)로 결정하고, 이 요청 타입 자체는 색 결정에 안 쓴다.
    getSubwayRouteShape: (legs: {
      lane_id: number; start_id: number; end_id: number;
      line_name: string | null; start_name: string; end_name: string;
      mode?: 'SUBWAY' | 'BUS';
    }[]) =>
      request<{
        status: boolean; message: string;
        data: { legs: ({ line_name: string; coords: { lat: number; lng: number }[] } | null)[] };
      }>('/api/route-shape/subway', {
        method: 'POST',
        body: JSON.stringify({ legs }),
      }),

    updateLocation: (journeyId: number, lat: number, lng: number) =>
      request<LocationResponse>(`/api/journeys/${journeyId}/location`, {
        method: 'PATCH',
        body: JSON.stringify({ lat, lng }),
      }),

    arrive: (journeyId: number) =>
      request<{ status: boolean; message: string; data: null }>(`/api/journeys/${journeyId}/arrive`, {
        method: 'PATCH',
      }),
  };
}
