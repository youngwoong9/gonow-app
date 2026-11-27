import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { createJourneysApi, type RouteCandidate } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { alarmService } from '@/src/services/alarmService';
import { emitAlarmLocationUpdate, subscribeAlarmLocationUpdate, subscribeSecondAlarmDelivered } from '@/src/services/alarmEvents';
import { isDeadlinePassed } from '@/src/components/alarmManage/routeCandidateShared';
import { useEffect, useState } from 'react';

const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();

// RouteCandidatesListScreen.tsx(후보 목록)와 RouteDrivingMapScreen.tsx(자가용 지도, 캐러셀
// 탭으로 대표 선택)가 공유하는 "후보 선택 + READY 여부/실시간 상태" 로직. TRANSIT "동선 보기"
// 화면(RouteMapDetailScreen)은 선택 액션이 없어 이 훅을 쓰지 않는다.
export function useRouteCandidateSelection({
  journeyId, appointmentId, myStatus,
}: {
  journeyId?: number;
  appointmentId?: number;
  myStatus?: string;
}) {
  // routeCandidatesStore/alarmService의 키 규약과 동일한 문자열 키 — journeyId와 appointmentId는
  // 서로 독립된 시퀀스라 숫자만으로는 충돌 위험이 있다(store 파일 주석 참고).
  const storeKey = journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  // myStatus 인자는 화면을 "연 시점"의 스냅샷이라 그 이후 READY→DEPARTING이 일어나도 자체로는
  // 안 바뀐다 — 화면이 떠 있는 동안에도 실시간 반영되도록 poll 응답이 쏘는 이벤트
  // (emitAlarmLocationUpdate, DailyAlarmScreen과 동일한 버스)를 직접 구독한다.
  const [liveStatus, setLiveStatus] = useState(myStatus);
  useEffect(() => {
    setLiveStatus(myStatus);
  }, [myStatus]);
  // 서버의 READY→DEPARTING 전이는 매분 정각 스케줄러 배치라, 카드를 탭한 시점부터 실제
  // 전이가 반영될 때까지 최대 1분 가까이 지연될 수 있다(지연 자체는 서버 부하를 줄이려는
  // 의도된 설계). 그 텀 동안 화면은 아직 READY라 카드가 계속
  // 눌리는 것처럼 보여 "버그인가?" 하는 오해를 살 수 있어서, liveStatus와 별개로
  // departureAlarmTime을 직접 들고 있다가 "지금 시각이 이미 그 시각을 지났는지"도 잠금
  // 판정에 같이 쓴다 — 서버에 아무것도 미리 쓰지 않는 순수 화면 표시용 낙관적 판단이라
  // source of truth(서버 status)와 충돌하지 않는다.
  const [liveDepartureAlarmTime, setLiveDepartureAlarmTime] = useState<string | null>(null);
  // storeKey(다른 여정/약속의 후보 화면으로 전환)가 바뀌면 이전 여정의 시각이 새 여정에
  // 잘못 적용되지 않도록 리셋 — activeTab/sortOption과 동일한 이유.
  useEffect(() => {
    setLiveDepartureAlarmTime(null);
  }, [storeKey]);
  useEffect(() => {
    if (journeyId == null && appointmentId == null) return;
    return subscribeAlarmLocationUpdate((update) => {
      if (journeyId != null ? update.journeyId === journeyId : update.appointmentId === appointmentId) {
        setLiveStatus(update.status);
        if (update.departureAlarmTime) setLiveDepartureAlarmTime(update.departureAlarmTime);
      }
    });
  }, [journeyId, appointmentId]);
  // 시각 비교만으로 잠그는 경우, "지금 시각이 그 시각을 지났는지"를 재평가할 리렌더 트리거가
  // 필요하다 — 전체 잠금(대표 카드 준비 시각)은 폭넓게 도는 폴링 타이머 대신, 2차 알람이
  // 실제로 발동(notifee DELIVERED)하는 정확한 순간에만 재평가한다(후보 카드 화면이
  // 열려 있다는 건 앱이 포그라운드라는 뜻이라 이 이벤트가 안정적으로 온다 —
  // DELIVERED 시각 자체가 곧 liveDepartureAlarmTime이므로 값 재전달 없이 리렌더만
  // 트리거해도 충분).
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    return subscribeSecondAlarmDelivered((key) => {
      if (key === storeKey) setNowTick(Date.now());
    });
  }, [storeKey]);
  // 개별 카드의 출발 마감(departure_deadline)은 대표 카드가 아닌 이상 발동 이벤트가 없어서
  // (2차 알람은 대표 카드 기준으로만 울림) 이벤트로 재평가를 트리거할 수 없다 — 1분마다
  // nowTick을 갱신해서, 마감이 지난 미채택 카드를 다음 tick에 흐림 처리한다. 이건 순수
  // UI 장식(흐림 표시)이라 몇십 초 늦어도 체감 차이가 없어 정밀 타이머 대신 단순 폴링을
  // 그대로 쓴다.
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);
  const isReadOnly = (liveStatus != null && liveStatus !== 'READY')
    || (liveDepartureAlarmTime != null && new Date(liveDepartureAlarmTime).getTime() <= nowTick);

  const data = useRouteCandidatesStore((s) => s.getCandidates(storeKey));
  // liveDepartureAlarmTime은 이벤트(카드 탭/폴링)로만 채워지므로, 화면이 열린 시점에 이미
  // 대표 카드의 준비 시각이 지나 있었다면(=스케줄러가 아직 못 돈 채로 화면부터 열린 경우)
  // 최초 1회는 store에 이미 있는 대표 카드 값으로 시드해야 곧바로 잠금이 반영된다.
  useEffect(() => {
    if (liveDepartureAlarmTime != null || !data) return;
    const seed = data.manualDepartureAlarmTime
      ?? data.candidates.find((c) => c.is_representative)?.departure_alarm_time
      ?? null;
    if (seed) setLiveDepartureAlarmTime(seed);
  }, [data, liveDepartureAlarmTime]);
  // 탭한 카드 인덱스만 스피너 표시용으로 잠깐 들고 있는다 — 서버 저장(departureAlarmTime만
  // 갱신)은 즉시 끝나고, pollNow()의 서버 왕복은 백그라운드에서 진행되므로, 응답이 오면
  // (store 갱신) 자동으로 사라짐.
  const [selectingIndex, setSelectingIndex] = useState<number | null>(null);

  // manualDepartureAlarmTime이 있으면(방금 카드를 pin함) 그게 유일한 판정 기준이다 — pin 전
  // 대표였던 카드와 동시에 "현재 알림"이 뜨는 걸 막는다. 아니면
  // 플라스크가 직접 표시한 is_representative를 그대로 읽는다 —
  // candidate.transit_type을 effectiveTransitType과 비교해서 재구성하던 예전 방식은 ALL 선호
  // 회원(대표가 SUBWAY/BUS/MIXED 중 아무거나 될 수 있음)에서 구조적으로 항상 실패했다.
  const isCandidateCurrent = (candidate: RouteCandidate): boolean =>
    data?.manualDepartureAlarmTime != null
      ? candidate.departure_alarm_time === data.manualDepartureAlarmTime
        && candidate.route_id === data.manualRouteId
      : !!candidate.is_representative;

  // 카드 탭 → 이번 대표(departure_alarm_time)만 교체. candidate엔 이미 확정된
  // departure_alarm_time/which_station이 다 있으므로, 플라스크를 다시 부를 필요 없이 그
  // 값을 그대로 서버에 반영하고(Journey.departureAlarmTime) 로컬 단계별 알람도 즉시
  // 재등록한다. override 축 자체가 없으므로 모든 카드가 동일하게 동작한다. 그룹(appointment)은
  // candidate 전체를 같이 보낸다 — 서버가 MOVING 진행률 추적용 ProgressTrack을 이 후보로
  // 즉시 갱신한다(2026-10-20, 개인/막차는 이 추적 자체가 없어 변경 없음).
  const handleSelect = (index: number, candidate: RouteCandidate) => {
    if (isReadOnly) return; // READY가 아니면 서버가 400으로 거부함 — 아예 요청을 보내지 않음
    if (isDeadlinePassed(candidate, nowTick)) return; // 이 카드는 이미 출발 마감이 지나 선택 불가
    setSelectingIndex(index);
    const request = journeyId != null
      ? journeysApi.selectPriority(journeyId, candidate.departure_alarm_time)
      : appointmentsApi.selectParticipantPriority(appointmentId!, candidate);
    request
      .then(() => {
        // is_representative는 플라스크가 다음 GPS 재계산 때만 새로 찍어주는 값이라, 지금 탭한
        // 카드가 그 전까지 화면에서 바로 "현재 알림"으로 보이려면 로컬에서 departure_alarm_time을
        // 직접 pin하는 수밖에 없다. 다음 실제 재계산이 오면(항상 회원 전역 설정 기준으로 새
        // 대표가 다시 뽑힘) manualPinStillValid 검사로 이 pin은 자동 해제된다.
        useRouteCandidatesStore.getState().pinManualSelection(
          storeKey, candidate.departure_alarm_time, candidate.route_id ?? '',
        );
        alarmService.applyPrioritySelection(journeyId, appointmentId, candidate.departure_alarm_time, candidate.which_station);
        // 알람 목록 화면(DailyAlarmScreen)의 "준비 시작 HH:MM"이 재조회 없이 바로 갱신되도록
        // departureAlarmTime 변경을 이 이벤트로도 알린다.
        emitAlarmLocationUpdate({ journeyId, appointmentId, status: 'READY', departureAlarmTime: candidate.departure_alarm_time });
      })
      .catch(() => {}) // 실패해도 카드 목록은 그대로 두고 조용히 무시 — 다음 자연 폴링이 정정함
      .finally(() => setSelectingIndex(null));
  };

  return { storeKey, data, isReadOnly, nowTick, selectingIndex, isCandidateCurrent, handleSelect };
}
