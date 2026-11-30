import { useRouteCandidatesStore } from '../routeCandidatesStore';
import { loadRouteShapeCached, routeShapeCacheKey } from '@/src/utils/routeShapeCache';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));

const legOf = (laneId: number) => ({ mode: 'SUBWAY', lane_id: laneId, start_id: 1, end_id: 2, way_code: 1, stops: [{ name: 'A' }, { name: 'B' }] });
const candidateOf = (laneId: number): any => ({ route_id: `r${laneId}`, ride_lane_legs: [legOf(laneId)] });
const okLeg = { line_name: '1호선', coords: [{ lat: 37.5, lng: 127.0 }, { lat: 37.51, lng: 127.01 }] };

async function fillShape(laneId: number) {
  const key = routeShapeCacheKey(`r${laneId}`, [legOf(laneId)]);
  await loadRouteShapeCached(key, async () => [okLeg]).promise;
  return key;
}

const isCached = (key: string | null) => loadRouteShapeCached(key, async () => [okLeg]).hit;

describe('routeCandidatesStore', () => {
  beforeEach(async () => {
    await useRouteCandidatesStore.getState().clearAll();
  });

  it('후보가 교체되면 새 목록에 없는 경로의 동선 메모리 캐시를 지운다', async () => {
    const store = useRouteCandidatesStore.getState();
    await store.setCandidates('j_1', [candidateOf(1), candidateOf(2)], null, '사당동');
    const key1 = await fillShape(1);
    const key2 = await fillShape(2);

    await store.setCandidates('j_1', [candidateOf(1)], null, '사당동');

    expect(isCached(key1)).toBe(true);
    expect(isCached(key2)).toBe(false);
  });

  it('후보가 없는 폴링 응답은 기존 후보와 동선 캐시를 그대로 둔다', async () => {
    const store = useRouteCandidatesStore.getState();
    await store.setCandidates('j_2', [candidateOf(3)], null, '사당동');
    const key = await fillShape(3);

    await store.setCandidates('j_2', null, null, '사당동');

    expect(useRouteCandidatesStore.getState().getCandidates('j_2')?.candidates).toHaveLength(1);
    expect(isCached(key)).toBe(true);
  });

  it('여정을 지우면 그 경로의 동선 캐시와 복원 시도 표식이 함께 사라진다', async () => {
    const store = useRouteCandidatesStore.getState();
    await store.setCandidates('j_3', [candidateOf(4)], null, '사당동');
    const key = await fillShape(4);
    store.markHydrateTried('j_3');

    await store.clear('j_3');

    expect(isCached(key)).toBe(false);
    expect(useRouteCandidatesStore.getState().hydrateTried['j_3']).toBeUndefined();
  });

  it('대표 표시를 고른 경로 하나로 옮기고, 후보 없는 응답이 와도 유지한다', async () => {
    const store = useRouteCandidatesStore.getState();
    await store.setCandidates('j_6', [{ ...candidateOf(1), is_representative: true }, candidateOf(2)], null, '사당동');

    store.markRepresentative('j_6', 'r2');
    await store.setCandidates('j_6', null, null, '사당동');

    expect(useRouteCandidatesStore.getState().getCandidates('j_6')?.candidates.map((c) => c.is_representative)).toEqual([false, true]);
  });

  it('식별자가 없거나 목록에 없으면 대표 표시를 그대로 둔다', async () => {
    const store = useRouteCandidatesStore.getState();
    await store.setCandidates('j_7', [{ ...candidateOf(1), is_representative: true }, candidateOf(2)], null, '사당동');

    store.markRepresentative('j_7', undefined);
    store.markRepresentative('j_7', 'none');
    store.markRepresentative('j_8', 'r1');

    expect(useRouteCandidatesStore.getState().getCandidates('j_7')?.candidates[0].is_representative).toBe(true);
    expect(useRouteCandidatesStore.getState().getCandidates('j_8')).toBeUndefined();
  });

  it('clearAll은 모든 복원 시도 표식을 지운다', async () => {
    const store = useRouteCandidatesStore.getState();
    store.markHydrateTried('j_4');
    store.markHydrateTried('a_5');

    await store.clearAll();

    expect(useRouteCandidatesStore.getState().hydrateTried).toEqual({});
  });
});
