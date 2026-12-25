import { createArrivalApi, ArrivalLeg, LegArrival } from '@/src/api/arrival';
import { dlog } from '@/src/utils/deviceLogger';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsFocused } from 'expo-router';
import { AppState } from 'react-native';

const arrivalApi = createArrivalApi();

type LoadMode = 'initial' | 'manual' | 'silent';

// 네이버지도 경로 카드와 동일한 15초(ArrivalDashboardSheet.tsx의 AUTO_REFRESH_INTERVAL_MS와
// 같은 값·같은 근거).
const AUTO_REFRESH_INTERVAL_MS = 15000;

// 로딩 스피너 최소 노출 시간(2026-11-06) — 백엔드 캐시 히트(화면 재진입 등 7초/15초
// TTL 이내)는 거의 즉시 응답이 와서 스피너가 눈 깜짝할 새 사라지는데, 캐시 미스(실제
// 외부 API 호출)는 훨씬 오래 걸려 체감 속도가 들쭉날쭉해진다. 실제 걸린 시간과 무관하게
// 항상 이 시간만큼은 스피너를 보여줘서 일관된 속도로 느껴지게 한다.
const MIN_REFRESH_INDICATOR_MS = 1000;

// legs 배열은 매 렌더마다 새 참조로 생길 수 있어(상위에서 .map()으로 즉석 생성 등) 그대로
// 의존성에 넣으면 불필요한 재구독이 생긴다 — 내용이 실제로 바뀔 때만 재구독하도록 키로 비교.
function legsKey(legs: ArrivalLeg[]): string {
  return legs.map((l) => `${l.start_id}:${l.line_name}`).join('|');
}

// ArrivalDashboardSheet.tsx의 폴링/카운트다운 패턴을 그대로 추출한 공용 훅 — 경로 후보
// 목록 화면(카드별 첫 leg 배치)과 상세 타임라인 화면(선택된 카드의 SUBWAY/BUS leg 전부) 둘
// 다 이 훅 하나로 커버한다(2026-10-27 BUS 추가). 이 훅 자체는 mode로 필터링하지 않고
// 받은 legs를 그대로 보낸다 — 어떤 leg를 담을지는 호출측(화면) 책임.
//
// context는 dlog 구분용 라벨("목록"/"상세")일 뿐 동작에는 영향 없음 — 실기기 테스트 시
// 어느 화면에서 호출됐는지 로그만으로 구분하기 위함(RouteCandidatesView.tsx의 두 호출부 참고).
export function useRealtimeArrival(legs: ArrivalLeg[], context: string) {
  const [arrivals, setArrivals] = useState<(LegArrival | null)[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState<number | null>(null);

  const autoRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextRefreshAtRef = useRef<number | null>(null);
  const countdownTickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const legsRef = useRef(legs);
  const isFocused = useIsFocused();
  const isFocusedRef = useRef(isFocused);
  // load 시작·화면 이탈 때마다 올린다 — 응답이 돌아왔을 때 번호가 달라졌으면 그 load는 버려져서,
  // 사라진 화면이나 옛 legs의 요청이 타이머를 다시 걸어 폴링이 영원히 남는 일을 막는다.
  const generationRef = useRef(0);
  const loadedKeyRef = useRef<string | null>(null);
  const invalidatePendingLoad = useCallback(() => {
    generationRef.current++;
  }, []);
  const contextRef = useRef(context);
  const loadRef = useRef<(mode: LoadMode) => Promise<void>>(async () => {});
  // 아래 effect들보다 먼저 선언돼야 같은 커밋에서 최신 값을 읽는다.
  useEffect(() => {
    legsRef.current = legs;
    contextRef.current = context;
    isFocusedRef.current = isFocused;
  });

  const clearAutoRefreshTimer = useCallback(() => {
    if (autoRefreshTimerRef.current) {
      clearTimeout(autoRefreshTimerRef.current);
      autoRefreshTimerRef.current = null;
    }
  }, []);

  const clearCountdownTicker = useCallback(() => {
    if (countdownTickerRef.current) {
      clearInterval(countdownTickerRef.current);
      countdownTickerRef.current = null;
    }
    nextRefreshAtRef.current = null;
    setSecondsUntilRefresh(null);
  }, []);

  const startCountdown = useCallback((delayMs: number) => {
    clearCountdownTicker();
    nextRefreshAtRef.current = Date.now() + delayMs;
    setSecondsUntilRefresh(Math.ceil(delayMs / 1000));
    countdownTickerRef.current = setInterval(() => {
      if (nextRefreshAtRef.current == null) return;
      setSecondsUntilRefresh(Math.max(0, Math.ceil((nextRefreshAtRef.current - Date.now()) / 1000)));
    }, 1000);
  }, [clearCountdownTicker]);

  // 수동 새로고침(mode='manual')은 백엔드 캐시를 "짧은 TTL(7초)" 기준으로 우회한다 —
  // 자동(초기 로드/15초 폴링)은 15초 TTL을 그대로 따른다(2026-11-06, bus_realtime_arrival.py
  // `_fetch_with_cache`/realtime_arrival.py `_refresh_snapshot_if_stale` 참고). 'initial'/
  // 'silent'는 백엔드엔 둘 다 'auto'로 보낸다 — 화면 진입도 유저가 명시적으로 누른
  // 새로고침이 아니라 단순 자동 조회로 취급(그래야 화면 들락날락이 쿼터를 안 깎아먹음).
  const load = useCallback(async (mode: LoadMode = 'manual') => {
    clearAutoRefreshTimer();
    const generation = ++generationRef.current;
    const currentLegs = legsRef.current;
    const ctx = contextRef.current;
    if (currentLegs.length === 0) {
      setArrivals([]);
      setLoading(false);
      return;
    }
    // refreshing은 더 이상 수동 전용이 아니다(2026-11-06) — 자동 15초 폴링/화면
    // 재진입 때도 새로고침 버튼이 같은 스피너로 바뀌도록 모든 모드에서 켠다. loading은
    // 'initial'에서만 true로 둔다 — 카드 목록 자체가 비어 있는 최초 상태 전용 스피너
    // (위 arrivalLoading 분기)라 역할이 다르다.
    if (mode === 'initial') setLoading(true);
    setRefreshing(true);
    const startedAt = Date.now();
    const backendMode = mode === 'manual' ? 'MANUAL' : 'AUTO';
    // backendMode를 같이 찍어야 "자동/수동 7초·15초 TTL이 실제로 다르게 요청되는지"를
    // 로그만으로 확인할 수 있다 — mode('initial'/'silent'/'manual')는 프론트 내부
    // 상태일 뿐, 서버로 나가는 실제 값은 backendMode다(2026-11-06).
    dlog('ARRIVAL', `[요청] ${ctx} mode=${mode}(서버전송=${backendMode}) legs=${currentLegs.length}(${currentLegs.map((l) => `${l.line_name} ${l.start_name}`).join(', ')})`);
    try {
      const res = await arrivalApi.fetchRealtimeArrivals(currentLegs, backendMode);
      if (generation !== generationRef.current) return;
      if (res.data) {
        setArrivals(res.data.legs);
        const live = res.data.legs.filter((a) => a?.arrivals[0]?.status === 'REALTIME' || a?.arrivals[0]?.status === 'LEFT_DEPOT').length;
        const stale = res.data.legs.filter((a) => a?.arrivals[0]?.status === 'STATIC').length;
        const failed = res.data.legs.filter((a) => !a).length;
        dlog('ARRIVAL', `[응답] ${ctx} mode=${mode}(서버전송=${backendMode}) 실시간=${live} 시간표=${stale} 없음=${failed}`);
        // 행 단위 bus_type/bus_lane_color 실기기 검증용(2026-11-08) — 대안 노선이
        // 병합된 행마다 실제로 다른 유형/색이 오는지(leg 대표값으로 통일되는 버그가
        // 재발했는지) logcat만으로 확인하기 위함.
        const busRows = res.data.legs
          .map((a, i) => (a && a.arrivals.some((slot) => slot.line_name)
            ? `leg${i}:[${a.arrivals.map((slot) => `${slot.line_name ?? '?'}/${slot.bus_type ?? '-'}/${slot.bus_lane_color ?? '-'}/${slot.status}`).join(',')}]`
            : null))
          .filter((s): s is string => s !== null);
        if (busRows.length > 0) dlog('ARRIVAL', `[버스유형/색] ${ctx} ${busRows.join(' ')}`);
      }
    } catch (e) {
      if (generation !== generationRef.current) return;
      dlog('ARRIVAL', `[실패] ${ctx} mode=${mode}(서버전송=${backendMode}) 네트워크/파싱 오류 — ${e}`);
    }
    // 캐시 히트(거의 즉시 응답)와 실제 외부 API 호출(수백ms~수초)의 체감 속도 차이를
    // 없애기 위한 최소 노출 시간 — 응답이 이미 왔어도 이 시간을 다 채울 때까지 스피너를 유지.
    const remaining = MIN_REFRESH_INDICATOR_MS - (Date.now() - startedAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    if (generation !== generationRef.current) return;
    if (mode === 'initial') setLoading(false);
    setRefreshing(false);

    if (legsRef.current.length > 0 && AppState.currentState === 'active' && isFocusedRef.current) {
      clearAutoRefreshTimer();
      autoRefreshTimerRef.current = setTimeout(() => loadRef.current('silent'), AUTO_REFRESH_INTERVAL_MS);
      startCountdown(AUTO_REFRESH_INTERVAL_MS);
    } else {
      clearCountdownTicker();
    }
  }, [clearAutoRefreshTimer, startCountdown, clearCountdownTicker]);

  // 이 화면이 맨 위에 보이는 동안에만 조회한다 — 다른 화면이 위에 쌓이면 멈추고 돌아오면 다시 시작한다.
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const key = legsKey(legs);
  useEffect(() => {
    if (!isFocused) return;
    const sameLegsAsBefore = loadedKeyRef.current === key;
    loadedKeyRef.current = key;
    load(sameLegsAsBefore ? 'silent' : 'initial');
    return () => {
      invalidatePendingLoad();
      clearAutoRefreshTimer();
      clearCountdownTicker();
      setRefreshing(false);
    };
    // key나 포커스가 바뀔 때만 재구독하면 된다 — load/clearAutoRefreshTimer/clearCountdownTicker는
    // legsRef를 통해 최신 legs를 읽으므로 의존성에 넣을 필요가 없다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, isFocused]);

  // 화면이 떠 있어도 앱이 백그라운드로 가면 자동 새로고침을 멈추고, 포그라운드로 돌아오는
  // 순간 즉시 1회 갱신한다(ArrivalDashboardSheet.tsx와 동일한 근거).
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        if (isFocusedRef.current) load('silent');
      } else {
        clearAutoRefreshTimer();
        clearCountdownTicker();
      }
    });
    return () => subscription.remove();
  }, [load, clearAutoRefreshTimer, clearCountdownTicker]);

  return {
    arrivals,
    loading,
    refreshing,
    secondsUntilRefresh,
    // 유저가 새로고침 버튼을 직접 눌렀을 때만 쓴다 — 백엔드 캐시를 짧은 TTL(7초)로
    // 우회하므로(위 load() 주석 참고) 명시적 버튼 입력이 아닌 곳에서 함부로 쓰면 안 됨.
    refresh: () => load('manual'),
  };
}
