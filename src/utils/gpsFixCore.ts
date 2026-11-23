export type Fix = { latitude: number; longitude: number; accuracy: number | null; timestamp?: number };

const GOOD_ACCURACY_M = 50;
const MAX_ATTEMPTS = 3;
export const WATCH_INTERVAL_MS = 2000;
const TOTAL_BUDGET_MS = 20000;
// Doze 모드에선 위치 요청이 응답 없이 무한 대기할 수 있다(실측: 백그라운드·종료 상태에서 지오펜스 콜백이 몇십 분씩
// 안 오다 포그라운드 복귀 때 한꺼번에 처리됨). 타임아웃으로 "실패"를 확정해야 호출부의 폴백 경로로 넘어간다.
const FIRST_FIX_TIMEOUT_MS = 15000;

export type WatchHandle = { remove: () => void };

export type AcquireDeps<T extends Fix> = {
  watch: (onFix: (fix: T) => void, onError: (error: unknown) => void) => Promise<WatchHandle>;
  setTimer: (callback: () => void, ms: number) => () => void;
  now: () => number;
  log: (message: string) => void;
};

const accuracyLabel = (fix: Fix) => (fix.accuracy == null ? 'null' : `${Math.round(fix.accuracy)}m`);
const coordLabel = (fix: Fix) => `(${fix.latitude.toFixed(6)}, ${fix.longitude.toFixed(6)})`;
const isGood = (fix: Fix) => fix.accuracy != null && fix.accuracy <= GOOD_ACCURACY_M;
const reasonOf = (error: unknown) => String((error as Error)?.message ?? error);

// accuracy가 null이면 정확도를 모르는 값이라 가장 나쁜 값으로 본다. 동률은 더 최신 측정을 고른다.
function pickBest<T extends Fix>(fixes: T[]): { fix: T; index: number } {
  let bestIndex = 0;
  let bestAccuracy = fixes[0].accuracy ?? Infinity;
  for (let i = 1; i < fixes.length; i++) {
    const accuracy = fixes[i].accuracy ?? Infinity;
    if (accuracy <= bestAccuracy) {
      bestIndex = i;
      bestAccuracy = accuracy;
    }
  }
  return { fix: fixes[bestIndex], index: bestIndex };
}

// 업데이트 구독 하나로 최대 3회 측정한다. 첫 업데이트가 안 오거나 구독을 못 켜면 던진다(호출부의 기존 폴백 유지).
// 첫 업데이트 이후엔 기준을 넘는 값이 나오거나 횟수·시간 상한에 닿거나 구독이 끊기면 그때까지의 최선 값으로 끝낸다.
export function acquireBestFix<T extends Fix>(deps: AcquireDeps<T>, label: string): Promise<T> {
  const { watch, setTimer, now, log } = deps;
  const startedAt = now();

  return new Promise<T>((resolve, reject) => {
    const fixes: T[] = [];
    let finished = false;
    let handle: WatchHandle | null = null;
    let cancelTimer = setTimer(() => fail(new Error(`timeout after ${FIRST_FIX_TIMEOUT_MS}ms`)), FIRST_FIX_TIMEOUT_MS);

    function stop() {
      finished = true;
      cancelTimer();
      handle?.remove();
    }

    function fail(error: Error) {
      if (finished) return;
      stop();
      log(`[${label}] 측정 실패 — ${error.message}`);
      reject(error);
    }

    function finish(reason: string) {
      if (finished) return;
      stop();
      const { fix, index } = pickBest(fixes);
      log(`[${label}] 선택 #${index + 1} accuracy=${accuracyLabel(fix)} ${coordLabel(fix)} (측정 ${fixes.length}회, ${reason}, +${now() - startedAt}ms)`);
      resolve(fix);
    }

    function onFix(fix: T) {
      if (finished) return;
      const lastTimestamp = fixes.length > 0 ? fixes[fixes.length - 1].timestamp : undefined;
      if (fix.timestamp != null && lastTimestamp != null && fix.timestamp <= lastTimestamp) return;
      fixes.push(fix);
      log(`[${label}] ${fixes.length}/${MAX_ATTEMPTS} accuracy=${accuracyLabel(fix)} ${coordLabel(fix)}`);

      if (fixes.length === 1) {
        cancelTimer();
        cancelTimer = setTimer(() => finish('시간 상한'), Math.max(0, TOTAL_BUDGET_MS - (now() - startedAt)));
      }
      if (isGood(fix)) finish('기준 충족');
      else if (fixes.length >= MAX_ATTEMPTS) finish('최대 횟수');
      else if (now() - startedAt >= TOTAL_BUDGET_MS) finish('시간 상한');
    }

    function onError(error: unknown) {
      if (fixes.length === 0) fail(new Error(reasonOf(error)));
      else finish(`구독 오류 ${reasonOf(error)}`);
    }

    watch(onFix, onError)
      .then((started) => {
        handle = started;
        if (finished) started.remove();
      })
      .catch(onError);
  });
}
