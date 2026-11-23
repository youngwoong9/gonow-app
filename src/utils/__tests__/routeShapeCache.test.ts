import { loadRouteShapeCached, pruneRouteShapeCache, routeShapeCacheKey } from '../routeShapeCache';

const okLeg = { line_name: '7호선', coords: [{ lat: 37.5, lng: 127.0 }, { lat: 37.51, lng: 127.01 }] };

describe('routeShapeCacheKey', () => {
  const base = { mode: 'SUBWAY', lane_id: 9, start_id: 1, end_id: 2, way_code: 1 };

  it('route_id가 없거나 legs가 비면 캐시하지 않는다', () => {
    expect(routeShapeCacheKey(undefined, [base])).toBeNull();
    expect(routeShapeCacheKey('r1', [])).toBeNull();
  });

  it('시작·끝이 같아도 정차역이 다르면 키가 다르다(급행/일반)', () => {
    const express = { ...base, stops: [{ name: 'A' }, { name: 'C' }, { name: 'B' }] };
    const local = { ...base, stops: [{ name: 'A' }, { name: 'D' }, { name: 'E' }, { name: 'B' }] };
    expect(routeShapeCacheKey('r1', [express])).not.toEqual(routeShapeCacheKey('r1', [local]));
  });
});

describe('loadRouteShapeCached', () => {
  it('두 번째 호출은 서버를 부르지 않고 같은 결과를 돌려준다', async () => {
    const fetcher = jest.fn().mockResolvedValue([okLeg]);
    const first = loadRouteShapeCached('k-hit', fetcher);
    const second = loadRouteShapeCached('k-hit', fetcher);
    expect(first.hit).toBe(false);
    expect(second.hit).toBe(true);
    expect(await second.promise).toEqual([okLeg]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('일부 leg가 실패(null)하면 캐시에 남기지 않는다', async () => {
    const fetcher = jest.fn().mockResolvedValue([okLeg, null]);
    await loadRouteShapeCached('k-partial', fetcher).promise;
    expect(loadRouteShapeCached('k-partial', fetcher).hit).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('요청이 실패하면 캐시에 남기지 않고 오류를 그대로 전달한다', async () => {
    const fetcher = jest.fn().mockRejectedValueOnce(new Error('네트워크')).mockResolvedValue([okLeg]);
    await expect(loadRouteShapeCached('k-fail', fetcher).promise).rejects.toThrow('네트워크');
    const retry = loadRouteShapeCached('k-fail', fetcher);
    expect(retry.hit).toBe(false);
    expect(await retry.promise).toEqual([okLeg]);
  });

  it('prune은 새 목록에 없는 경로만 지우고 남은 경로는 그대로 둔다', async () => {
    const fetcher = jest.fn().mockResolvedValue([okLeg]);
    await loadRouteShapeCached('k-keep', fetcher).promise;
    await loadRouteShapeCached('k-drop', fetcher).promise;

    const removed = pruneRouteShapeCache(new Set(['k-keep']));
    expect(removed).toBeGreaterThanOrEqual(1);

    expect(loadRouteShapeCached('k-keep', fetcher).hit).toBe(true);
    expect(loadRouteShapeCached('k-drop', fetcher).hit).toBe(false);
  });

  it('키가 null이면 캐시를 쓰지 않는다', async () => {
    const fetcher = jest.fn().mockResolvedValue([okLeg]);
    await loadRouteShapeCached(null, fetcher).promise;
    expect(loadRouteShapeCached(null, fetcher).hit).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
