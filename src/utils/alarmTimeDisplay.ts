import { DAY_BOUNDARY_HOUR, serviceDayOf } from './serviceDay';

export type AlarmTimeState =
  | 'confirmed' | 'pending_boundary' | 'pending_gps' | 'future'
  | 'departing' | 'moving' | 'neardest' | 'arrived';

export interface AlarmTimeDisplay {
  state: AlarmTimeState;
  heroText: string;
  subText: string;
}

// 카드 한 줄에 "출발 준비 시각"과 "목표 도착 시각"을 함께 넣으면 오전/오후 표기가
// 폭을 많이 잡아먹고 줄바꿈/말줄임으로 잘려서, 이 카드 안에서만 24시간제로 표기한다
// (그 외 화면은 기존 오전/오후 표기 그대로 유지).
function to24h(ampm: string, hour: string, minute: string): string {
  let h = parseInt(hour, 10) % 12;
  if (ampm === '오후') h += 12;
  return `${String(h).padStart(2, '0')}:${minute}`;
}

function to24hFromIso(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 알람 카드와 첫 화면의 다가오는 일정이 같은 문구를 쓴다
export function nextDayDawnLabel(targetTime: string): string {
  return `다음날 새벽 ${to24hFromIso(targetTime)}`;
}

function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function diffDays(displayDate: string, todayStr: string): number {
  const d1 = new Date(displayDate + 'T00:00:00');
  const d2 = new Date(todayStr + 'T00:00:00');
  return Math.round((d1.getTime() - d2.getTime()) / 86400000);
}

// 막차 전용 — target_time이 displayDate(그 밤)보다 늦은 달력 날짜면 자정을 넘긴 것.
// 이 카드(alarmTimeDisplay)와 MainCalendarScreen의 다가오는 일정 라벨이 동일 기준을 쓰도록 공용화.
export function isLastModeCrossingMidnight(isLastMode: boolean | undefined, targetTime: string | null, displayDate: string): boolean {
  return !!isLastMode && targetTime != null && targetTime.slice(0, 10) > displayDate;
}

export type NoCandidatesKind = 'finished' | 'scheduled' | 'waiting';

const ACTIVE_STATUSES = ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'];

// 후보가 비어 있는 이유별 안내 분기. 후보 캐시는 도착 처리 즉시 지워지므로 완료된 알람은 다시 안 채워진다.
// displayDate는 없을 수 있다(전체 관리 시트에서 연 경우) — 그땐 상태만으로 판정한다.
export function getNoCandidatesKind(params: { displayDate?: string; myStatus?: string; isLastMode?: boolean; now?: Date }): NoCandidatesKind {
  const { displayDate, myStatus, isLastMode, now = new Date() } = params;
  const todayStr = toDateStr(isLastMode ? serviceDayOf(now) : now);
  if (displayDate != null && displayDate < todayStr) return 'finished';
  if (myStatus === 'ARRIVED') return 'finished';
  if (myStatus != null && ACTIVE_STATUSES.includes(myStatus)) return 'waiting';
  if (myStatus === 'SCHEDULED' || (displayDate != null && displayDate > todayStr)) return 'scheduled';
  return 'waiting';
}

// READY 이후 실시간 상태 표시 — 해당 없으면 null
function activeStatusDisplay(
  myStatus: string | undefined,
  departureAlarmTime: string | null,
  targetLabel: string,
  noCandidatesReason?: string | null,
): AlarmTimeDisplay | null {
  if (myStatus === 'DEPARTING') {
    // 경로 자체가 없으면("지금 출발하세요"가 틀린 안내) 다른 문구로 분기
    const heroText = noCandidatesReason === 'NO_ROUTE_EXISTS' ? '경로를 찾을 수 없어요' : '지금 출발하세요';
    return { state: 'departing', heroText, subText: targetLabel };
  }
  if (myStatus === 'MOVING') return { state: 'moving', heroText: '이동 중', subText: targetLabel };
  if (myStatus === 'NEARDEST') {
    return departureAlarmTime
      ? { state: 'neardest', heroText: `준비 시작 ${to24hFromIso(departureAlarmTime)}`, subText: targetLabel }
      : { state: 'neardest', heroText: '곧 도착', subText: targetLabel };
  }
  if (myStatus === 'ARRIVED') return { state: 'arrived', heroText: '도착 완료', subText: targetLabel };
  if (departureAlarmTime) return { state: 'confirmed', heroText: `준비 시작 ${to24hFromIso(departureAlarmTime)}`, subText: targetLabel };
  return null;
}

/**
 * 알람 카드에 "몇 시까지 도착해야 하는지"뿐 아니라 "언제 출발 준비를 시작해야 하는지"를
 * 함께 보여주기 위한 표시 상태 계산. departureAlarmTime은 당일 READY 전환 + 첫 GPS 수신
 * 이후에야 채워지므로(CLAUDE.md "출발지 선택 정책" 참고), 그 전까지는 왜 아직 없는지
 * 구분해서 안내한다.
 */
export function getAlarmTimeDisplay(params: {
  targetAmpm: string;
  targetHour: string;
  targetMinute: string;
  // 원본 target_time(ISO, 날짜 포함) — 막차의 "다음날 새벽" 판정에만 쓴다. 그 외(개인/그룹)는
  // displayDate 자체가 이미 target_time의 실제 날짜라 이 값이 없어도 무방하지만, 일관성을 위해
  // 항상 받는다.
  targetTime: string | null;
  // 막차에서 target_time이 서버 계산 전(null)이면 false로 넘어온다 — 그 외(false를 안 넘기는
  // 모든 경우: 개인/그룹/계산 완료된 막차)는 기본값 true로 항상 유효한 값.
  hasTargetTime?: boolean;
  departureAlarmTime: string | null;
  displayDate: string; // 카드에 표시하는 날짜(calendar_date) "YYYY-MM-DD"
  isLastMode?: boolean;
  myStatus?: string;
  // DEPARTING 문구 분기용 — useRouteCandidatesStore 조회 결과(activeStatusDisplay 참고)
  noCandidatesReason?: string | null;
  // 반복 알람 여부(repeat_days 존재 여부). 막차의 target_time은 여정 레코드에 값이
  // 하나뿐이라(발생일별로 안 나뉨) 반복 알람이면 "오늘 계산된 값"이 미래/과거 발생일에도
  // 그대로 새어나간다 — 그래서 막차+반복 조합에서만 hasTargetTime을 오늘 카드 한정으로만
  // 신뢰한다. 비반복(막차 포함 전부)은 발생일이 하나뿐이라 언제나 신뢰해도 안전하다.
  isRepeating?: boolean;
  now?: Date;
}): AlarmTimeDisplay {
  const { targetAmpm, targetHour, targetMinute, targetTime, hasTargetTime = true, departureAlarmTime, displayDate, isLastMode, myStatus, noCandidatesReason, isRepeating, now = new Date() } = params;
  // 막차는 날짜가 서비스데이라 자정~05시엔 "오늘"이 전날이다(이동 중인 전날 밤 회차가 오늘 카드). D-n·"05:00 계산 예정"은
  // D-n도 같은 기준으로 센다 — 오늘 밤 회차는 자정~05시엔 아직 D-1이다.
  const todayStr = toDateStr(isLastMode ? serviceDayOf(now) : now);
  // 막차는 target_time이 채워지는 순간(=departureAlarmTime과 동시에 서버가 계산) 실제
  // 도착 목표 시각을 알 수 있으므로, 그 전까지만 "막차 기준"이라는 자리표시자를 쓴다.
  const targetTimeTrusted = isLastMode && isRepeating
    ? displayDate === todayStr && hasTargetTime
    : hasTargetTime;
  const crossesMidnight = isLastModeCrossingMidnight(isLastMode, targetTime, displayDate);
  const targetLabel = (isLastMode && !targetTimeTrusted)
    ? '막차 기준'
    : crossesMidnight && targetTime != null
    ? nextDayDawnLabel(targetTime)
    : `목표 시각 ${to24h(targetAmpm, targetHour, targetMinute)}`;
  // 막차는 목적지(귀가지) 700m 이내일 때 서버가 아예 계산을 보류한다(대중교통을
  // 탈 필요가 없는 도보 권역이라 막차 탐색 자체가 무의미 — gps_api/routes/alarm.py의
  // walk_fallback 분기 참고). "출발지 확인 중"은 위치 자체를 못 잡은 것처럼 읽혀서
  // 실제 이유(목적지 근처라 계산이 안 됨)와 어긋나므로 막차에서는 문구를 분리한다.
  const pendingGpsHero = isLastMode ? '이동 시 자동 계산' : '출발지 확인 중';

  // 이미 지난 날짜는 여정 레코드의 실시간 상태(myStatus)를 더 신뢰할 수 없다(반복 알람이면 그
  // 값이 이후 회차로 덮어써짐) — 하지만 서버의 "지각 정리" 스케줄러가 targetTime+1시간 안에
  // 무조건 ARRIVED로 강제 전환하므로, 하루가 완전히 지난 시점엔 반복 여부와 무관하게 사실상
  // 항상 도착 완료 상태라고 봐도 안전하다. 그래서 반복 여부를 따질 필요 없이 그냥 고정 표시한다.
  if (displayDate < todayStr) {
    return { state: 'arrived', heroText: '도착 완료', subText: targetLabel };
  }

  // 자정 넘은 목표시각으로 표시 날짜가 내일이어도(서비스데이는 오늘) 이미 READY 이후로
  // 진행 중일 수 있다 — 반복 알람은 제외(레코드 상태가 다른 회차 것일 수 있음).
  if (displayDate === todayStr || (displayDate > todayStr && !isRepeating)) {
    const active = activeStatusDisplay(myStatus, departureAlarmTime, targetLabel, noCandidatesReason);
    if (active) return active;
    // 이미 READY인데 departureAlarmTime이 아직 없으면(첫 GPS 계산 전) — displayDate가 미래로
    // 보여도 "미래 예정(SCHEDULED)"이 아니라 GPS 대기 중인 것뿐이다. future로 떨어지면 안 된다.
    if (myStatus === 'READY') {
      return { state: 'pending_gps', heroText: pendingGpsHero, subText: targetLabel };
    }
  }

  if (displayDate > todayStr) {
    const diff = diffDays(displayDate, todayStr);
    return { state: 'future', heroText: `D-${diff}`, subText: targetLabel };
  }

  // "05:00 계산 예정"은 아직 SCHEDULED 상태라 새벽 5시 전환을 기다려야 하는 경우에만 맞는
  // 문구다 — 이미 READY면(생성 시점에 바로 READY가 된 경우 포함) GPS만 기다리는 거라 제외.
  if (myStatus !== 'READY' && now.getHours() < DAY_BOUNDARY_HOUR) {
    return { state: 'pending_boundary', heroText: '05:00 계산 예정', subText: targetLabel };
  }

  return { state: 'pending_gps', heroText: pendingGpsHero, subText: targetLabel };
}
