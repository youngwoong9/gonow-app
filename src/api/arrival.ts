import { createApiClient } from './client';
import type { RouteCandidate } from './journeys';

export type ArrivalLeg = NonNullable<RouteCandidate['ride_lane_legs']>[number];

// 칸 하나 = 열차·버스 한 대, 또는 대기·종료 같은 상태 하나. REALTIME/STATIC은 도착 시각이 있고,
// WAITING_DEPARTURE(출발대기)/WAITING_TURN(회차대기)/ENDED(운행종료)는 시각 없이 상태만 오고, LEFT_DEPOT(차고지출발)은 시각이 함께 온다.
// 값이 없는 필드는 키가 빠질 수 있다. destination은 지하철 전용, 나머지 노선 정보와
// stops_remaining은 버스 전용이다. 한 구간을 여러 대체 노선(742/752/040)이 함께 커버할 수 있어
// line_name/bus_type/bus_lane_color는 leg 대표값이 아니라 칸마다 따로 온다.
export type ArrivalStatus = 'REALTIME' | 'STATIC' | 'WAITING_DEPARTURE' | 'WAITING_TURN' | 'ENDED' | 'LEFT_DEPOT';

export type SlotArrival = {
  status: ArrivalStatus;
  arrival_time?: string | null;
  destination?: string | null;
  stops_remaining?: number | null;
  line_name?: string | null;
  bus_type?: number | null;
  bus_lane_color?: string | null;
};

export type TimedSlotArrival = SlotArrival & { arrival_time: string };

// leg 자체가 null이면 "실시간 정보 없음"(조회 실패 — 노선/정류장 매칭 불가 등)이다.
export type LegArrival = {
  station_name: string;
  line_name: string;
  arrivals: SlotArrival[];
};

export const ARRIVAL_STATUS_LABEL: Partial<Record<ArrivalStatus, string>> = {
  WAITING_DEPARTURE: '출발대기',
  WAITING_TURN: '회차대기',
  ENDED: '운행 종료',
  LEFT_DEPOT: '차고지출발',
};

export function timedArrivals(leg: LegArrival): TimedSlotArrival[] {
  return leg.arrivals.filter((slot): slot is TimedSlotArrival => !!slot.arrival_time);
}

export type ArrivalResponse = {
  status: boolean;
  message: string;
  data: { legs: (LegArrival | null)[] };
};

export function createArrivalApi() {
  const { request } = createApiClient({ authenticated: true });
  return {
    // 경로 후보 카드의 실시간 도착정보 조회(SUBWAY/BUS leg 공통). legs 순서·길이는
    // 응답과 항상 1:1 대응되고, 조회 실패한 leg는 그 자리에 null이 온다
    // (getSubwayRouteShape과 동일한 null-safety 패턴). 목록 화면은 카드별 첫 leg만
    // 모아 한 번에 배치 요청하고, 상세 화면은 선택된 카드의 leg 전부를 요청한다
    // (useRealtimeArrival 훅 참고).
    // mode: 'AUTO'(초기 로드/15초 자동 폴링) | 'MANUAL'(새로고침 버튼) — 백엔드 캐시
    // 신선도 기준 선택용(2026-11-06, Spring ArrivalRefreshMode enum과 동일 표기).
    // 생략하면 서버가 'AUTO'로 간주.
    fetchRealtimeArrivals: (legs: ArrivalLeg[], mode: 'AUTO' | 'MANUAL' = 'AUTO') =>
      request<ArrivalResponse>('/api/arrival/realtime', {
        method: 'POST',
        body: JSON.stringify({ legs, mode }),
      }),
  };
}
