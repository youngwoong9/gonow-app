import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RouteCandidate } from '@/src/api/journeys';

// 후보 알림 카드 — 알람 key(`j_${journeyId}` | `a_${appointmentId}`, alarmService.ts/
// backgroundLocationTask.ts와 동일한 키 규약)별로 가장 최근 GPS 폴링 응답에 실려온 후보
// 목록을 들고 있는다. journeyId와 appointmentId는 서로 독립된 auto-increment 시퀀스라 값이
// 우연히 같아질 수 있어 숫자 키가 아니라 문자열 키를 쓴다.
//
// 진짜 저장소는 AsyncStorage이고 Zustand는 포그라운드 UI가 반응형으로 구독할 캐시 역할만
// 한다 — 안드로이드가 앱을 완전히 종료한 뒤 지오펜스가 깨우는 헤드리스 태스크
// (backgroundLocationTask.ts)는 포그라운드와 별도의 JS 엔진 인스턴스에서 돌아서, 순수
// 인메모리로만 두면 헤드리스가 갱신한 값이 포그라운드에 전달되지 않는다. 앱 프로세스가
// 살아있는 동안은 즉시 반영되고, 콜드 스타트에서는 이 모듈 로드 시점에 AsyncStorage에서
// 한 번 복원(hydrate)한다.
//
// candidates가 없는 응답(BUS/ALL/DRIVING이거나 이번 폴링에 플라스크가 안 불린 경우)이 오면
// 기존 값을 그대로 둔다 — "이번엔 후보가 없었다"가 "원래 후보가 없다"를 뜻하지 않는다.
const CANDIDATES_STORAGE_KEY = 'gonow_route_candidates'; // Record<key, JourneyCandidates>

interface JourneyCandidates {
  candidates: RouteCandidate[];
  // 지금 이 알람에 실제로 적용 중인 priority_type — "현재 알림" 카드 판별 기준. boarding_time
  // 대신 이걸 쓰는 이유: 서로 다른 두 경로가 같은 첫 열차로 출발한 뒤 다르게 환승하면
  // boarding_time이 우연히 같아져 두 카드 다 매칭될 수 있다.
  effectivePriorityType: string;
  // candidates가 빈 배열인 확정된 이유 — "아직 계산 안 됨"과 구분해서 시트가 안내 문구를
  // 고르는 데 쓴다. "WALK_ONLY" | "NO_ROUTE" | null.
  noCandidatesReason: string | null;
}

interface RouteCandidatesState {
  byKey: Record<string, JourneyCandidates>;
  setCandidates: (
    key: string,
    candidates: RouteCandidate[] | undefined | null,
    effectivePriorityType: string | null | undefined,
    noCandidatesReason?: string | null,
  ) => Promise<void>;
  getCandidates: (key: string) => JourneyCandidates | undefined;
  clear: (key: string) => Promise<void>;
}

// 같은 JS 컨텍스트 안에서 setCandidates/clear가 짧은 시간에 여러 번 불리면 읽고→고치고→쓰는
// 구조라 서로의 갱신을 덮어쓸 수 있어 직렬화한다(backgroundLocationTask.ts의 다른 락들과 동일한
// 패턴/이유 — 서로 다른 헤드리스 인스턴스 간의 동시 쓰기까지는 못 막지만, 애초에 한 key를
// 두 인스턴스가 정확히 동시에 갱신할 일은 거의 없어 감내 가능한 수준).
let writeQueue: Promise<void> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.then(() => {}, () => {});
  return run;
}

async function persist(byKey: Record<string, JourneyCandidates>): Promise<void> {
  try {
    await AsyncStorage.setItem(CANDIDATES_STORAGE_KEY, JSON.stringify(byKey));
  } catch {}
}

export const useRouteCandidatesStore = create<RouteCandidatesState>((set, get) => {
  // 콜드 스타트 복원 — 이 모듈이 로드되는 시점(앱 최초 기동, 또는 헤드리스 인스턴스 기동)에
  // 한 번 AsyncStorage에서 읽어온다. 헤드리스 인스턴스 안에서 읽혀도 그 인스턴스 안에서만
  // 쓰이고 곧 버려지므로 무해함.
  AsyncStorage.getItem(CANDIDATES_STORAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      const byKey: Record<string, JourneyCandidates> = JSON.parse(raw);
      set({ byKey });
    })
    .catch(() => {});

  return {
    byKey: {},
    setCandidates: (key, candidates, effectivePriorityType, noCandidatesReason) => {
      if (!effectivePriorityType) return Promise.resolve();
      return withWriteLock(async () => {
        const prev = get().byKey[key];
        let next: JourneyCandidates;
        if (candidates && candidates.length > 0) {
          next = { candidates, effectivePriorityType, noCandidatesReason: null };
        } else if (noCandidatesReason) {
          // 확정된 이유로 후보가 없음 — prev가 있어도 이번에 확정된 사실이 더 최신이므로 덮어쓴다.
          next = { candidates: [], effectivePriorityType, noCandidatesReason };
        } else if (prev) {
          // 이번 폴링엔 candidates가 없다 — 후보 목록은 유지하고 "현재 알림" 판별 기준인
          // effectivePriorityType만 최신화한다. 안 하면 override 저장 직후 재폴링이 플라스크
          // 미호출 조건에 걸릴 때, 서버는 override를 반영했는데 배지가 예전 카드에 남는다.
          next = { ...prev, effectivePriorityType };
        } else {
          return; // 보여줄 후보 자체가 없으면 할 것 없음
        }
        const byKey = { ...get().byKey, [key]: next };
        set({ byKey });
        await persist(byKey);
      });
    },
    getCandidates: (key) => get().byKey[key],
    // 여정/약속 삭제 시 호출 — 없어진 알람의 후보가 store에 계속 남아있을 이유가 없음
    clear: (key) =>
      withWriteLock(async () => {
        const { [key]: _removed, ...rest } = get().byKey;
        set({ byKey: rest });
        await persist(rest);
      }),
  };
});
