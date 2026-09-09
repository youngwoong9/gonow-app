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
  // 지금 이 알람에 실제로 적용 중인 transit_type(2026-09-08, SUBWAY+BUS 혼합 풀 도입) —
  // "현재 알림" 카드 판별에 effectivePriorityType과 함께 쓴다(둘 다 일치해야 현재 대표).
  effectiveTransitType: string;
  // candidates가 빈 배열인 확정된 이유 — "아직 계산 안 됨"과 구분해서 시트가 안내 문구를
  // 고르는 데 쓴다. "WALK_ONLY" | "NO_ROUTE" | null.
  noCandidatesReason: string | null;
  // 비표준(priority_types가 빈) 카드를 유저가 직접 탭해서 골랐을 때만 채워지는 pin(2026-09-09).
  // 표준 카드는 priority_type/transit_type "레시피"만으로 다음 폴링에서도 같은 후보를 다시
  // 찾아낼 수 있지만, 비표준 카드는 그 레시피가 없어서(priority_types=[]) departure_alarm_time을
  // 직접 기억해두는 것 말고는 "이게 그 카드다"를 재현할 방법이 없다. setCandidates()가 매
  // 폴링마다 이 값이 서버의 실제 departure_alarm_time과 여전히 일치하는지 검사해서, 다음 GPS
  // 재계산(callFlaskAndUpdate, 500m 이탈마다)이 표준 override 기준으로 덮어써버리면 자동으로
  // null로 풀린다 — "이미 서버가 되돌린 값을 계속 대표인 것처럼 보여주는" 거짓 표시를 방지.
  manualDepartureAlarmTime: string | null;
  // manualDepartureAlarmTime과 함께 저장되는 후보 식별용 서명(2026-09-10) — 물리적으로 다른
  // 두 경로가 우연히 departure_alarm_time까지 완전히 같은 값으로 계산될 수 있어(멀티모달
  // 전환 후 실기기에서 발견: 서로 다른 정류장/버스인데 총 소요시간이 분 단위까지 같음),
  // 시각만으로는 "그 카드"를 못 가려낸다. 세그먼트 시퀀스로 만든 서명까지 같이 비교해야
  // 정확히 그 카드 하나만 "현재 알림"으로 표시된다(RouteCandidatesView.tsx의
  // candidateSignature() 참고).
  manualCandidateSignature: string | null;
}

interface RouteCandidatesState {
  byKey: Record<string, JourneyCandidates>;
  setCandidates: (
    key: string,
    candidates: RouteCandidate[] | undefined | null,
    effectivePriorityType: string | null | undefined,
    effectiveTransitType: string | null | undefined,
    // 이 폴링/액션이 실제로 확인한 현재 departure_alarm_time — manualDepartureAlarmTime이
    // 여전히 유효한지 판정하는 데 쓴다(위 필드 주석 참고).
    currentDepartureAlarmTime: string | null | undefined,
    noCandidatesReason?: string | null,
  ) => Promise<void>;
  // 비표준 카드 수동 선택 pin(2026-09-09) — RouteCandidatesView의 handleSelect가 비표준 카드
  // 탭 직후 호출한다. setCandidates와 분리한 이유: 이건 폴링 결과 반영이 아니라 "방금 유저가
  // 이 카드를 골랐다"는 별도 사실이라서, effectivePriorityType/effectiveTransitType 갱신
  // 로직과 섞으면 어느 쪽 우선인지 헷갈린다.
  pinManualSelection: (key: string, departureAlarmTime: string, candidateSignature: string) => Promise<void>;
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
    setCandidates: (key, candidates, effectivePriorityType, effectiveTransitType, currentDepartureAlarmTime, noCandidatesReason) => {
      if (!effectivePriorityType || !effectiveTransitType) return Promise.resolve();
      return withWriteLock(async () => {
        const prev = get().byKey[key];
        // manualDepartureAlarmTime은 이번 폴링이 확인한 실제 시각과 여전히 일치할 때만 넘어간다
        // — 서버가 다음 GPS 재계산에서 표준 override 기준으로 덮어썼다면 여기서 자동으로 풀린다.
        const manualPinStillValid =
          prev?.manualDepartureAlarmTime != null
          && currentDepartureAlarmTime != null
          && prev.manualDepartureAlarmTime === currentDepartureAlarmTime;
        const manualDepartureAlarmTime = manualPinStillValid ? prev!.manualDepartureAlarmTime : null;
        const manualCandidateSignature = manualPinStillValid ? prev!.manualCandidateSignature : null;
        let next: JourneyCandidates;
        if (candidates && candidates.length > 0) {
          next = { candidates, effectivePriorityType, effectiveTransitType, noCandidatesReason: null, manualDepartureAlarmTime, manualCandidateSignature };
        } else if (noCandidatesReason) {
          // 확정된 이유로 후보가 없음 — prev가 있어도 이번에 확정된 사실이 더 최신이므로 덮어쓴다.
          next = { candidates: [], effectivePriorityType, effectiveTransitType, noCandidatesReason, manualDepartureAlarmTime, manualCandidateSignature };
        } else if (prev) {
          // 이번 폴링엔 candidates가 없다 — 후보 목록은 유지하고 "현재 알림" 판별 기준인
          // effectivePriorityType/effectiveTransitType만 최신화한다. 안 하면 override 저장
          // 직후 재폴링이 플라스크 미호출 조건에 걸릴 때, 서버는 override를 반영했는데
          // 배지가 예전 카드에 남는다.
          next = { ...prev, effectivePriorityType, effectiveTransitType, manualDepartureAlarmTime, manualCandidateSignature };
        } else {
          return; // 보여줄 후보 자체가 없으면 할 것 없음
        }
        const byKey = { ...get().byKey, [key]: next };
        set({ byKey });
        await persist(byKey);
      });
    },
    pinManualSelection: (key, departureAlarmTime, candidateSignature) =>
      withWriteLock(async () => {
        const prev = get().byKey[key];
        if (!prev) return; // 후보 목록 자체가 없으면 pin할 대상이 없음
        const next: JourneyCandidates = {
          ...prev,
          manualDepartureAlarmTime: departureAlarmTime,
          manualCandidateSignature: candidateSignature,
        };
        const byKey = { ...get().byKey, [key]: next };
        set({ byKey });
        await persist(byKey);
      }),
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
