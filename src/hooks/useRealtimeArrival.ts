import { createArrivalApi, ArrivalLeg, LegArrival } from '@/src/api/arrival';
import { dlog } from '@/src/utils/deviceLogger';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

const arrivalApi = createArrivalApi();

// 네이버지도 경로 카드와 동일한 15초(ArrivalDashboardSheet.tsx의 AUTO_REFRESH_INTERVAL_MS와
// 같은 값·같은 근거).
const AUTO_REFRESH_INTERVAL_MS = 15000;

// legs 배열은 매 렌더마다 새 참조로 생길 수 있어(상위에서 .map()으로 즉석 생성 등) 그대로
// 의존성에 넣으면 불필요한 재구독이 생긴다 — 내용이 실제로 바뀔 때만 재구독하도록 키로 비교.
function legsKey(legs: ArrivalLeg[]): string {
  return legs.map((l) => `${l.start_id}:${l.line_name}`).join('|');
}

// ArrivalDashboardSheet.tsx의 폴링/카운트다운 패턴을 그대로 추출한 공용 훅 — 경로 후보
// 목록 화면(카드별 첫 leg 배치)과 상세 타임라인 화면(선택된 카드의 SUBWAY leg 전부) 둘 다
// 이 훅 하나로 커버한다. 호출측이 legs를 SUBWAY leg만 걸러서 넘겨야 한다(이 훅 자체는
// 필터링하지 않음) — BUS 실시간 도착정보는 이번 범위 밖이라 백엔드가 null을 돌려준다.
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
  legsRef.current = legs;
  const contextRef = useRef(context);
  contextRef.current = context;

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

  // 수동 새로고침(mode='manual')도 캐시를 우회하는 특별 호출이 아니라 이 함수를 그대로
  // 탄다 — 유저가 몇 초 간격으로 누르든 백엔드(TOPIS ALL 캐시 TTL/락)가 실제 호출 수를
  // 전담 제어하므로, 프론트는 그냥 같은 엔드포인트를 한 번 더 부르는 것뿐이면 된다.
  const load = useCallback(async (mode: 'initial' | 'manual' | 'silent' = 'manual') => {
    clearAutoRefreshTimer();
    const currentLegs = legsRef.current;
    const ctx = contextRef.current;
    if (currentLegs.length === 0) {
      setArrivals([]);
      setLoading(false);
      return;
    }
    if (mode === 'initial') setLoading(true);
    else if (mode === 'manual') setRefreshing(true);
    dlog('ARRIVAL', `[요청] ${ctx} mode=${mode} legs=${currentLegs.length}(${currentLegs.map((l) => `${l.line_name} ${l.start_name}`).join(', ')})`);
    try {
      const res = await arrivalApi.fetchSubwayArrivals(currentLegs);
      if (res.data) {
        setArrivals(res.data.legs);
        const live = res.data.legs.filter((a) => a?.source === 'REALTIME').length;
        const stale = res.data.legs.filter((a) => a?.source === 'STATIC').length;
        const failed = res.data.legs.filter((a) => !a).length;
        dlog('ARRIVAL', `[응답] ${ctx} mode=${mode} 실시간=${live} 시간표=${stale} 없음=${failed}`);
      }
    } catch (e) {
      dlog('ARRIVAL', `[실패] ${ctx} mode=${mode} 네트워크/파싱 오류 — ${e}`);
    }
    if (mode === 'initial') setLoading(false);
    else if (mode === 'manual') setRefreshing(false);

    if (legsRef.current.length > 0 && AppState.currentState === 'active') {
      clearAutoRefreshTimer();
      autoRefreshTimerRef.current = setTimeout(() => load('silent'), AUTO_REFRESH_INTERVAL_MS);
      startCountdown(AUTO_REFRESH_INTERVAL_MS);
    } else {
      clearCountdownTicker();
    }
  }, [clearAutoRefreshTimer, startCountdown, clearCountdownTicker]);

  const key = legsKey(legs);
  useEffect(() => {
    load('initial');
    return () => {
      clearAutoRefreshTimer();
      clearCountdownTicker();
    };
    // key가 바뀔 때만 재구독하면 된다 — load/clearAutoRefreshTimer/clearCountdownTicker는
    // legsRef를 통해 최신 legs를 읽으므로 의존성에 넣을 필요가 없다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // 화면이 떠 있어도 앱이 백그라운드로 가면 자동 새로고침을 멈추고, 포그라운드로 돌아오는
  // 순간 즉시 1회 갱신한다(ArrivalDashboardSheet.tsx와 동일한 근거).
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        load('silent');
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
    refresh: () => load('manual'),
  };
}
