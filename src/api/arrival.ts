import { getToken } from '@/src/store/authStore';
import { createApiClient } from './client';
import type { RouteCandidate } from './journeys';

export type ArrivalLeg = NonNullable<RouteCandidate['ride_lane_legs']>[number];

export type LegArrival = {
  station_name: string;
  line_name: string;
  arrival_times: string[];
  source: 'REALTIME' | 'STATIC';
};

export type ArrivalResponse = {
  status: boolean;
  message: string;
  data: { legs: (LegArrival | null)[] };
};

export function createArrivalApi() {
  const { request } = createApiClient({ getToken });
  return {
    // 경로 후보 카드의 실시간 도착정보 조회. legs 순서·길이는 응답과 항상 1:1 대응되고,
    // BUS leg나 조회 실패한 leg는 그 자리에 null이 온다(getSubwayRouteShape과 동일한
    // null-safety 패턴). 목록 화면은 카드별 첫 leg만 모아 한 번에 배치 요청하고, 상세
    // 화면은 선택된 카드의 SUBWAY leg 전부를 요청한다(useRealtimeArrival 훅 참고).
    fetchSubwayArrivals: (legs: ArrivalLeg[]) =>
      request<ArrivalResponse>('/api/arrival/subway', {
        method: 'POST',
        body: JSON.stringify({ legs }),
      }),
  };
}
