// "동선 보기" 승차 구간 좌표의 인메모리 캐시 — 앱 실행 중에만 유지한다(서버가 원본이라
// 앱을 껐다 켜면 서버에서 다시 받는다). 같은 카드를 다시 열 때 서버 왕복을 없애는 용도.

type RideLegResult = { line_name: string; coords: { lat: number; lng: number }[] } | null;

interface KeyLeg {
  mode?: string;
  lane_id: number;
  start_id: number;
  end_id: number;
  way_code?: number | null;
  stops?: { name: string }[] | null;
}

const MAX_ENTRIES = 50;
const cache = new Map<string, Promise<RideLegResult[]>>();

// 급행/일반처럼 시작·끝이 같아도 정차역이 다르면 다른 동선이라 정차역 이름까지 키에 넣는다.
export function routeShapeCacheKey(routeId: string | undefined, legs: KeyLeg[]): string | null {
  if (!routeId || legs.length === 0) return null;
  const legKeys = legs.map((l) =>
    [l.mode ?? 'SUBWAY', l.lane_id, l.start_id, l.end_id, l.way_code ?? '', (l.stops ?? []).map((s) => s.name).join('>')].join(':'),
  );
  return `${routeId}|${legKeys.join('|')}`;
}

// 후보 카드가 새로 계산돼 사라진 경로의 동선을 메모리에서 치운다 — 새 목록에도 그대로 있는
// 경로는 남겨서 다시 받지 않는다. 안 치워도 오동작은 없고(키에 경로 식별이 들어 있어 못 맞출 뿐)
// 메모리만 차지한다.
export function pruneRouteShapeCache(validKeys: Set<string>): number {
  let removed = 0;
  for (const key of Array.from(cache.keys())) {
    if (!validKeys.has(key)) {
      cache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

// 일부 leg라도 실패(null/좌표 부족)했거나 요청 자체가 실패하면 캐시에서 빼서 다음에 다시 시도한다.
export function loadRouteShapeCached(
  key: string | null,
  fetcher: () => Promise<RideLegResult[]>,
): { promise: Promise<RideLegResult[]>; hit: boolean } {
  if (!key) return { promise: fetcher(), hit: false };
  const cached = cache.get(key);
  if (cached) return { promise: cached, hit: true };

  const promise = fetcher().then(
    (legs) => {
      if (legs.length === 0 || legs.some((l) => !l || l.coords.length < 2)) cache.delete(key);
      return legs;
    },
    (e) => {
      cache.delete(key);
      throw e;
    },
  );
  cache.set(key, promise);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return { promise, hit: false };
}
