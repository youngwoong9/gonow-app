import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RouteCandidate } from '@/src/api/journeys';
import { pruneRouteShapeCache, routeShapeCacheKey } from '@/src/utils/routeShapeCache';
import { dlog } from '@/src/utils/deviceLogger';

// 후보 알림 카드 — 알람 key(`j_${journeyId}` | `a_${appointmentId}`, alarmService.ts/
// backgroundLocationTask.ts와 동일한 키 규약)별로 가장 최근 GPS 폴링 응답에 실려온 후보
// 목록을 들고 있는다. journeyId와 appointmentId는 서로 독립된 auto-increment 시퀀스라 값이
// 우연히 같아질 수 있어 숫자 키가 아니라 문자열 키를 쓴다.
//
// 인메모리 전용이다 — 원본은 서버(RouteCandidateStore, 다음 새벽 5시 만료)이고, 앱을 켜면
// restoreReadyAlarms(alarmService.ts)가 READY 이후 상태 알람의 후보를(스위치 OFF 포함) 서버에서 다시 채운다.
// 디스크에 복사해 두면 서버가 만료시킨 어제 카드가 앱에 남는다.
//
// candidates가 없는 응답(BUS/ALL/DRIVING이거나 이번 폴링에 플라스크가 안 불린 경우)이 오면
// 기존 값을 그대로 둔다 — "이번엔 후보가 없었다"가 "원래 후보가 없다"를 뜻하지 않는다.
const LEGACY_STORAGE_KEY = 'gonow_route_candidates';

export interface JourneyCandidates {
  candidates: RouteCandidate[];
  // candidates가 빈 배열인 확정된 이유 — "WALK_ONLY" | "ALL_ROUTES_LATE" | "NO_ROUTE_EXISTS" | null
  noCandidatesReason: string | null;
  // 출발지 동 이름(역지오코딩) — candidates/noCandidatesReason과 무관하게 재계산마다 갱신됨
  originName: string | null;
}

interface RouteCandidatesState {
  byKey: Record<string, JourneyCandidates>;
  // 서버 캐시 복원을 시도했지만 보여줄 후보가 없어 entry가 안 만들어진 키 — 앱 복귀마다
  // 같은 상세조회를 반복하지 않게 한다. clear/clearAll로 entry와 함께 지워진다.
  hydrateTried: Record<string, true>;
  markHydrateTried: (key: string) => void;
  setCandidates: (
    key: string,
    candidates: RouteCandidate[] | undefined | null,
    noCandidatesReason: string | null | undefined,
    originName: string | null,
  ) => Promise<void>;
  // 카드 탭을 서버가 저장한 뒤 호출한다 — 서버 캐시와 같은 방식으로 대표 표시를 고른 경로로 옮긴다.
  markRepresentative: (key: string, routeId: string | null | undefined) => void;
  getCandidates: (key: string) => JourneyCandidates | undefined;
  clear: (key: string) => Promise<void>;
  clearAll: () => Promise<void>;
}

// 후보가 바뀔 때마다, 더 이상 어떤 알람의 후보에도 없는 경로의 "동선 보기" 메모리 캐시를 치운다.
function pruneShapeCache(byKey: Record<string, JourneyCandidates>): void {
  const validKeys = new Set<string>();
  for (const entry of Object.values(byKey)) {
    for (const candidate of entry.candidates) {
      const key = routeShapeCacheKey(candidate.route_id, candidate.ride_lane_legs ?? []);
      if (key) validKeys.add(key);
    }
  }
  const removed = pruneRouteShapeCache(validKeys);
  if (removed > 0) dlog('ROUTE_SHAPE', `[메모리 캐시 정리] 사라진 경로 ${removed}건 제거 — 유효 경로 ${validKeys.size}건`);
}

export const useRouteCandidatesStore = create<RouteCandidatesState>((set, get) => {
  // 예전 버전이 디스크에 남긴 후보 캐시를 한 번 지운다(어제 카드가 되살아나지 않게).
  AsyncStorage.removeItem(LEGACY_STORAGE_KEY).catch(() => {});

  return {
    byKey: {},
    hydrateTried: {},
    markHydrateTried: (key) => set({ hydrateTried: { ...get().hydrateTried, [key]: true } }),
    // 아래 갱신 함수들은 await 없이 동기로 끝나서 JS 단일 스레드에서 서로 끼어들 수 없다.
    // 반환 타입만 호출부(.catch/await)와 맞추려고 Promise를 유지한다.
    setCandidates: async (key, candidates, noCandidatesReason, originName) => {
      const prev = get().byKey[key];
      let next: JourneyCandidates;
      // 후보 목록이 실제로 교체될 때만 "동선 보기" 메모리 캐시를 정리하면 된다.
      let candidatesReplaced = false;
      if (candidates && candidates.length > 0) {
        next = { candidates, noCandidatesReason: null, originName };
        candidatesReplaced = true;
      } else if (noCandidatesReason) {
        // 확정된 이유로 후보가 없음 — prev가 있어도 이번에 확정된 사실이 더 최신이므로 덮어쓴다.
        next = { candidates: [], noCandidatesReason, originName };
        candidatesReplaced = true;
      } else if (prev) {
        // 이번 폴링엔 candidates가 없다 — 후보 목록은 유지하고 originName만 최신화한다(재계산이 없어도
        // 서버가 캐시 기준으로 항상 보내줌).
        next = { ...prev, originName };
      } else if (originName) {
        // candidates/noCandidatesReason 둘 다 없어도 originName만 있으면 entry를 새로 만든다
        // — prev가 아직 없는(이 세션에서 한 번도 안 채워진) 상태에서 originName만 오는 경우.
        // 로그인 복원(restoreReadyAlarms, 서버 캐시에 candidates는 없고 origin만 남은 경우)이나
        // 그룹 MOVING 연속 폴링(freezeCandidates로 candidates/reason이 매번 비지만 origin_name은
        // DEPARTING에서 확정된 값이 계속 내려옴) 첫 호출에서 발생한다.
        next = { candidates: [], noCandidatesReason: null, originName };
      } else {
        return; // 보여줄 게 아무것도 없으면 할 것 없음
      }
      const byKey = { ...get().byKey, [key]: next };
      set({ byKey });
      if (candidatesReplaced) pruneShapeCache(byKey);
    },
    markRepresentative: (key, routeId) => {
      const prev = get().byKey[key];
      if (!prev || !routeId || !prev.candidates.some((c) => c.route_id === routeId)) return;
      const candidates = prev.candidates.map((c) => ({ ...c, is_representative: c.route_id === routeId }));
      set({ byKey: { ...get().byKey, [key]: { ...prev, candidates } } });
    },
    getCandidates: (key) => get().byKey[key],
    // 여정/약속 삭제 시 호출 — 없어진 알람의 후보가 store에 계속 남아있을 이유가 없음
    clear: async (key) => {
      const { [key]: _removed, ...rest } = get().byKey;
      const { [key]: _tried, ...triedRest } = get().hydrateTried;
      set({ byKey: rest, hydrateTried: triedRest });
      pruneShapeCache(rest);
    },
    // 로그아웃 시 호출(2026-09-10 추가) — 로그아웃하면 그 계정의 흔적을 기기에 남기지 않는 것이
    // 일반적인 개인정보 위생 관행이라 전체를 비운다.
    clearAll: async () => {
      set({ byKey: {}, hydrateTried: {} });
      pruneShapeCache({});
    },
  };
});
