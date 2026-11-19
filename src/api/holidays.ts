import { createApiClient } from './client';
import { dlog } from '@/src/utils/deviceLogger';

export type Holiday = {
  date: string; // 'YYYY-MM-DD'
  name: string; // 같은 날 공휴일이 겹치면 "개천절·추석"처럼 합쳐져 옴
};

type HolidayResponse = {
  message: string;
  data: Holiday[];
};

// 연도별 1회만 요청하고 앱 프로세스가 살아 있는 동안 재사용한다. 진행 중인 Promise를 담아
// 같은 해를 동시에 여러 번 요청해도 호출은 1번이다. 실패한 연도는 지워서 다음에 다시 시도한다.
const cache = new Map<number, Promise<Holiday[]>>();

export function fetchHolidays(year: number): Promise<Holiday[]> {
  const cached = cache.get(year);
  if (cached) return cached;

  const { request } = createApiClient({ authenticated: true });
  const promise = request<HolidayResponse>(`/api/holidays?year=${year}`)
    .then((res) => {
      dlog('HOLIDAY', `[fetch] year=${year} count=${res.data.length}`);
      return res.data;
    })
    .catch((e) => {
      cache.delete(year);
      dlog('HOLIDAY', `[fetch] year=${year} 실패: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    });
  cache.set(year, promise);
  return promise;
}
