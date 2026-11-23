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
  // 유저가 카드를 직접 탭해서 골랐을 때 채워지는 pin(2026-09-09). 서버엔 override 개념이
  // 없어서(2026-09-10 폐기) 탭은 이번 회차 departureAlarmTime만 바꾸고, 다음 GPS 재계산
  // (callFlaskAndUpdate, 500m 이탈마다)은 항상 회원 전역 설정 기준으로 대표를 다시 뽑는다 —
  // 그 사이(탭 직후 ~ 다음 실제 재계산) 화면에 즉시 반영하려고 로컬에만 잠깐 기억해두는
  // 값이다. setCandidates()가 매 폴링마다 이 값이 서버의 실제 departure_alarm_time과 여전히
  // 일치하는지 검사해서, 다음 재계산이 다른 대표를 들고 오면 자동으로 null로 풀린다 —
  // "이미 서버가 되돌린 값을 계속 대표인 것처럼 보여주는" 거짓 표시를 방지.
  manualDepartureAlarmTime: string | null;
  // manualDepartureAlarmTime과 함께 비교하는 물리적 경로 식별자 — 두 후보의 시각이 우연히
  // 같아도 route_id로 확실히 구분한다.
  manualRouteId: string | null;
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
    // 이 폴링/액션이 실제로 확인한 현재 departure_alarm_time — manualDepartureAlarmTime이
    // 여전히 유효한지 판정하는 데 쓴다(위 필드 주석 참고).
    currentDepartureAlarmTime: string | null | undefined,
    noCandidatesReason: string | null | undefined,
    originName: string | null,
  ) => Promise<void>;
  // 카드 수동 선택 pin(2026-09-09) — RouteCandidatesView의 handleSelect가 카드 탭 직후
  // 호출한다. setCandidates와 분리한 이유: 이건 폴링 결과 반영이 아니라 "방금 유저가 이
  // 카드를 골랐다"는 별도 사실이기 때문.
  pinManualSelection: (key: string, departureAlarmTime: string, routeId: string) => Promise<void>;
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
    setCandidates: async (key, candidates, currentDepartureAlarmTime, noCandidatesReason, originName) => {
      const prev = get().byKey[key];
      // manualDepartureAlarmTime은 이번 폴링이 확인한 실제 시각과 여전히 일치할 때만 넘어간다
      // — 다음 GPS 재계산이 회원 전역 설정 기준으로 다른 대표를 들고 왔다면 여기서 자동으로 풀린다.
      const manualPinStillValid =
        prev?.manualDepartureAlarmTime != null
        && currentDepartureAlarmTime != null
        && prev.manualDepartureAlarmTime === currentDepartureAlarmTime;
      const manualDepartureAlarmTime = manualPinStillValid ? prev!.manualDepartureAlarmTime : null;
      const manualRouteId = manualPinStillValid ? prev!.manualRouteId : null;
      let next: JourneyCandidates;
      // 후보 목록이 실제로 교체될 때만 "동선 보기" 메모리 캐시를 정리하면 된다.
      let candidatesReplaced = false;
      if (candidates && candidates.length > 0) {
        next = { candidates, noCandidatesReason: null, originName, manualDepartureAlarmTime, manualRouteId };
        candidatesReplaced = true;
      } else if (noCandidatesReason) {
        // 확정된 이유로 후보가 없음 — prev가 있어도 이번에 확정된 사실이 더 최신이므로 덮어쓴다.
        next = { candidates: [], noCandidatesReason, originName, manualDepartureAlarmTime, manualRouteId };
        candidatesReplaced = true;
      } else if (prev) {
        // 이번 폴링엔 candidates가 없다 — 후보 목록은 유지하고 manualDepartureAlarmTime
        // 유효성과 originName만 최신화한다(재계산이 없어도 서버가 캐시 기준으로 항상 보내줌).
        next = { ...prev, originName, manualDepartureAlarmTime, manualRouteId };
      } else if (originName) {
        // candidates/noCandidatesReason 둘 다 없어도 originName만 있으면 entry를 새로 만든다
        // — prev가 아직 없는(이 세션에서 한 번도 안 채워진) 상태에서 originName만 오는 경우.
        // 로그인 복원(restoreReadyAlarms, 서버 캐시에 candidates는 없고 origin만 남은 경우)이나
        // 그룹 MOVING 연속 폴링(freezeCandidates로 candidates/reason이 매번 비지만 origin_name은
        // DEPARTING에서 확정된 값이 계속 내려옴) 첫 호출에서 발생한다.
        next = { candidates: [], noCandidatesReason: null, originName, manualDepartureAlarmTime: null, manualRouteId: null };
      } else {
        return; // 보여줄 게 아무것도 없으면 할 것 없음
      }
      const byKey = { ...get().byKey, [key]: next };
      set({ byKey });
      if (candidatesReplaced) pruneShapeCache(byKey);
    },
    pinManualSelection: async (key, departureAlarmTime, routeId) => {
      const prev = get().byKey[key];
      if (!prev) return; // 후보 목록 자체가 없으면 pin할 대상이 없음
      set({
        byKey: {
          ...get().byKey,
          [key]: { ...prev, manualDepartureAlarmTime: departureAlarmTime, manualRouteId: routeId },
        },
      });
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
