import { getToken } from '@/src/store/authStore';
import { createApiClient } from './client';
import type { RouteCandidate } from './journeys';

export type ArrivalLeg = NonNullable<RouteCandidate['ride_lane_legs']>[number];

export type LegArrival = {
  station_name: string;
  line_name: string;
  arrival_times: string[];
  // arrival_times와 동일 길이/순서(지하철 전용, 2026-11-03) — 각 열차의 실제 행선지,
  // 모르면 그 자리는 null. 버스는 이 개념이 없어 항상 빈 배열.
  arrival_destinations: (string | null)[];
  // REALTIME/STATIC(지하철)은 arrival_times에 실제 시각이 있음. WAITING/ENDED(버스
  // 전용, 2026-10-28)는 arrival_times가 항상 빈 배열 — WAITING="출발대기"(소스 호출은
  // 성공했지만 도착 예정 시각이 아직 계산 안 됨, 운행 종료 아님), ENDED="오늘 운행
  // 종료"(소스가 명시적으로 확정). leg 자체가 null이면 그 어느 것도 아닌 "실시간
  // 정보 없음"(조회 자체가 실패 — 노선/정류장 매칭 불가 등).
  source: 'REALTIME' | 'STATIC' | 'WAITING' | 'ENDED';
};

export type ArrivalResponse = {
  status: boolean;
  message: string;
  data: { legs: (LegArrival | null)[] };
};

export function createArrivalApi() {
  const { request } = createApiClient({ getToken });
  return {
    // 경로 후보 카드의 실시간 도착정보 조회(SUBWAY/BUS leg 공통). legs 순서·길이는
    // 응답과 항상 1:1 대응되고, 조회 실패한 leg는 그 자리에 null이 온다
    // (getSubwayRouteShape과 동일한 null-safety 패턴). 목록 화면은 카드별 첫 leg만
    // 모아 한 번에 배치 요청하고, 상세 화면은 선택된 카드의 leg 전부를 요청한다
    // (useRealtimeArrival 훅 참고).
    fetchRealtimeArrivals: (legs: ArrivalLeg[]) =>
      request<ArrivalResponse>('/api/arrival/realtime', {
        method: 'POST',
        body: JSON.stringify({ legs }),
      }),
  };
}
