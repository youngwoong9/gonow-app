import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { createJourneysApi, type RouteCandidate, type RouteSegment } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { alarmService } from '@/src/services/alarmService';
import { emitAlarmLocationUpdate, subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { getSubwayLineColor, getBusTypeColor } from '@/src/utils/subwayLineColors';
import { Feather } from '@expo/vector-icons';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();

// 후보 알림 카드 — SUBWAY/BUS 모드에서 후보가 옴(최단시간/최소환승 2개, 겹치면
// 플라스크가 1개로 병합). 카드를 탭하면 그 후보의 priority_type + 이미 계산되어 있던
// departure_alarm_time을 그대로 journeysApi.selectPriority()로 서버에 보내
// Journey.priorityOverride/departureAlarmTime을 직접 갱신한다 — 플라스크 재호출/재폴링 없음
// (READY 상태에서만 허용, 아래 handleSelect 참고).
// 실제로 채택된(대표) 카드에만 "현재 알림" 배지 + 굵은 파란 테두리를 주고, [최단시간]/
// [최소환승] 태그는 "왜 이 카드가 존재하는지"를 알려주는 정보라 모든 카드에 유지한다.

function formatClock(isoString: string): string {
  const d = new Date(isoString);
  const h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? '오후' : '오전';
  const displayH = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return m === 0 ? `${ampm} ${displayH}시` : `${ampm} ${displayH}시 ${m}분`;
}

function formatDurationMin(durationSec: number): string {
  const min = Math.round(durationSec / 60);
  if (min < 60) return `${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}

const PRIORITY_LABELS: Record<string, string> = {
  MIN_TIME: '최단시간',
  MIN_TRANSFER: '최소환승',
};

// 구간 하나의 막대 색 — SUBWAY는 노선 공식색, BUS는 유형별 색(간선/지선/마을 등, 2026-09-09 —
// 노선번호엔 공식색이 없어서 ODsay lane.type으로 매김), 도보 계열(WALK/TRANSFER_WALK)은 중립 회색.
function segmentColor(seg: RouteSegment): string {
  if (seg.type === 'SUBWAY') return getSubwayLineColor(seg.line_name);
  if (seg.type === 'BUS') return getBusTypeColor(seg.bus_type);
  return '#D1D1D6';
}

// 구간별 진행 막대바 — 도보/지하철/버스/환승도보 비율대로 폭을 나누고 구간마다 소요시간 숫자를
// 표기한다(노선/역 정보는 아래 RouteSummary가 텍스트로 보여주므로 막대는 "비율 + 시간"만).
// 순수 비율(flex)만으로 폭을 정하면 짧은 구간은 라벨("7분")이 잘려 "7.." 처럼 보이거나 아예
// 안 보일 정도로 좁아진다(2026-09-10 실기기 발견) — 라벨이 온전히 들어갈 최소폭(minWidth)을
// 자릿수 기준으로 먼저 확보하고, 남는 공간만 duration_min 비율대로 나눠서 텍스트 가독성을
// 비율 정확도보다 우선한다. Yoga가 minWidth를 floor로 두고 나머지를 flexGrow로 재분배해준다.
// 0분 구간(내리자마자 바로 타는 즉시 환승 등)도 자리를 명시해줘야 유저가 "이 구간은 왜
// 경계가 없지?"라고 헷갈리지 않는다 — minWidth로 라벨 자리를 확보해 얇은 구분선으로 남기되,
// "0분"이라는 어색한 표기 대신 대시(−)로 표시한다.
function SegmentBar({ segments }: { segments: RouteSegment[] }) {
  return (
    <View style={styles.segmentBar}>
      {segments.map((seg, i) => {
        const isRide = seg.type === 'SUBWAY' || seg.type === 'BUS';
        const bg = segmentColor(seg);
        const textColor = isRide ? '#FFFFFF' : '#5A5A5F';
        const isZero = seg.duration_min <= 0;
        const labelMinWidth = isZero ? 14 : 20 + String(seg.duration_min).length * 8;
        return (
          <View
            key={i}
            style={[
              styles.segment,
              { flex: Math.max(seg.duration_min, 0.5), minWidth: labelMinWidth, backgroundColor: bg },
            ]}
          >
            <Text style={[styles.segmentText, { color: textColor }]} numberOfLines={1}>
              {isZero ? '−' : `${seg.duration_min}분`}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

// 노선명이 비어있을 때(2026-09-10 실기기 발견) 보여줄 문구 — 데드라인 모드에서 그 구간의
// 유일한 버스 lane이 특수/한정 운행으로 제외되고 대체 lane이 없으면(bus_schedule.py
// _select_best_lane이 None 반환) segments[i].line_name이 빈 문자열로 온다. 백엔드는 이
// 구간을 버퍼 0으로 관대히 흡수해 후보 자체는 살려두는 기존 정책이라(안전한 쪽 근사),
// 프론트는 빈 텍스트로 어색하게 보이지 않도록 이 문구로 대체한다.
const NO_LINE_NAME_LABEL = '노선 미상';

// 세그먼트의 노선명 부분 — SUBWAY는 노선 공식색, BUS는 대안 유무와 무관하게 항상 유형별
// 색(간선/지선/마을 등)을 입힌다(2026-09-09). 대안 노선이 여러 개면(alt_lines, 플라스크가
// 배차간격→유형우선순위 순으로 이미 정렬해서 보냄) 노선별로 자기 유형색 뱃지로 갈라서
// "동작08(초록), 150(파랑) 환승"처럼 보여주고, 대안이 없으면 노선 하나만 같은 방식으로 칠한다.
function LineNameSpan({ segment }: { segment: RouteSegment }) {
  if (segment.type === 'SUBWAY') {
    const name = segment.line_name || NO_LINE_NAME_LABEL;
    const color = segment.line_name ? getSubwayLineColor(segment.line_name) : '#8E8E93';
    return <Text style={{ color, fontWeight: '700' }}>{name}</Text>;
  }
  if (segment.type === 'BUS') {
    const alts = segment.alt_lines && segment.alt_lines.length > 0
      ? segment.alt_lines
      : [{ name: segment.line_name || NO_LINE_NAME_LABEL, bus_type: segment.bus_type ?? null }];
    return (
      <>
        {alts.map((alt, i) => (
          <Text key={alt.name}>
            {i > 0 ? ', ' : ''}
            <Text style={{ color: getBusTypeColor(alt.bus_type), fontWeight: '700' }}>{alt.name}</Text>
          </Text>
        ))}
      </>
    );
  }
  return <>{segment.line_name}</>;
}

// 승차/환승/하차 타임라인 — SUBWAY/BUS 구간(2026-09-09, BUS 확장)의 start_name/end_name을
// 이어붙여서 만든다. 구버전 캐시라 이 필드가 없는 경우(하나라도 비어있으면) "undefined"를
// 보여주는 대신 그냥 숨긴다.
function RouteSummary({ segments }: { segments: RouteSegment[] }) {
  const rideSegments = useMemo(() => segments.filter((s) => s.type === 'SUBWAY' || s.type === 'BUS'), [segments]);
  const hasFullInfo = rideSegments.length > 0 && rideSegments.every((s) => s.start_name && s.end_name);
  if (!hasFullInfo) return null;

  const first = rideSegments[0];
  const last = rideSegments[rideSegments.length - 1];

  return (
    <View style={styles.routeSummary}>
      <View style={styles.routeSummaryLine}>
        <View style={[styles.routeSummaryDot, { backgroundColor: segmentColor(first) }]} />
        <Text style={styles.routeSummaryText} numberOfLines={1}>{first.start_name} (<LineNameSpan segment={first} /> 승차)</Text>
      </View>
      {rideSegments.slice(0, -1).map((from, i) => {
        const to = rideSegments[i + 1];
        return (
          <View key={i} style={styles.routeSummaryLine}>
            <View style={[styles.routeSummaryDot, { backgroundColor: segmentColor(to) }]} />
            <Text style={styles.routeSummaryText} numberOfLines={1}>{from.end_name} (<LineNameSpan segment={to} /> 환승)</Text>
          </View>
        );
      })}
      <View style={styles.routeSummaryLine}>
        <View style={styles.routeSummaryDotEnd} />
        <Text style={styles.routeSummaryText} numberOfLines={1}>{last.end_name} (하차)</Text>
      </View>
    </View>
  );
}

// 후보 하나를 물리적 경로 기준으로 식별하는 서명(2026-09-10) — departure_alarm_time만으로는
// 서로 다른 두 경로가 우연히 같은 값을 가질 수 있어(멀티모달 전환 후 실기기에서 발견: 정류장/
// 버스가 전혀 다른데 총 소요시간이 분 단위까지 같음) "현재 알림" pin 판별에 시각과 함께
// 같이 써야 한다(pinManualSelection 호출부, isCurrent 계산부 참고).
function candidateSignature(c: RouteCandidate): string {
  return (c.segments ?? []).map((s) => `${s.type}:${s.line_name ?? ''}`).join('|');
}

function FlowStep({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.flowStep}>
      <Text style={styles.flowLabel} numberOfLines={1}>{label}</Text>
      <Text style={styles.flowValue} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function CandidateCard({ candidate, isCurrent, selecting, disabled, onPress }: { candidate: RouteCandidate; isCurrent: boolean; selecting: boolean; disabled: boolean; onPress: () => void }) {
  const segments = candidate.segments;
  const rideSegments = useMemo(
    () => (segments ?? []).filter((s) => s.type === 'SUBWAY' || s.type === 'BUS'),
    [segments],
  );
  const priorityLabels = (candidate.priority_types ?? []).map((t) => PRIORITY_LABELS[t]).filter(Boolean);
  // 현재 알림(대표) 카드는 READY가 아니게 돼도 흐리지 않는다 — 유저가 "내가 탈 경로"로 계속
  // 참고할 수 있어야 하므로, 흐림 처리는 더 이상 선택 가능성이 없는 미채택 카드에만 준다.
  const dimmed = disabled && !isCurrent;

  return (
    <TouchableOpacity
      style={[styles.card, isCurrent ? styles.cardCurrent : styles.cardOther, dimmed && styles.cardDisabled]}
      activeOpacity={0.7}
      disabled={selecting || disabled}
      onPress={onPress}
    >
      <View style={styles.cardTop}>
        <Text style={styles.durationText}>소요 {formatDurationMin(candidate.duration_sec)}</Text>
        <View style={styles.badgeRow}>
          {priorityLabels.map((label) => (
            <View key={label} style={styles.reasonBadge}>
              <Text style={styles.reasonBadgeText}>{label}</Text>
            </View>
          ))}
          {selecting ? (
            <ActivityIndicator size="small" color="#0A84FF" />
          ) : isCurrent ? (
            <View style={styles.currentBadge}>
              <Text style={styles.currentBadgeText}>현재 알림</Text>
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.prepRow}>
        <Feather name="clock" size={12} color="#8E8E93" />
        <Text style={styles.prepText}>준비 시작 {formatClock(candidate.departure_alarm_time)}</Text>
        {/* departure_deadline은 구버전 캐시엔 없을 수 있다 — 없으면 "NaN시 NaN분" 대신 생략
            (RouteSummary와 동일한 방어). 다음 폴링이 오면 자연스럽게 채워진다. */}
        {candidate.departure_deadline && (
          <>
            <Feather name="arrow-right" size={10} color="#C7C7CC" />
            <Text style={[styles.prepText, styles.deadlineText]}>출발 마감 {formatClock(candidate.departure_deadline)}</Text>
          </>
        )}
      </View>

      <View style={styles.flowRow}>
        <FlowStep label={`${candidate.which_station} 탑승`} value={formatClock(candidate.boarding_time)} />
        <Feather name="arrow-right" size={14} color="#C7C7CC" style={styles.flowArrow} />
        <FlowStep label="도착 예정" value={formatClock(candidate.arrival_time)} />
      </View>

      {segments && segments.length > 0 && (
        <>
          <SegmentBar segments={segments} />
          <RouteSummary segments={segments} />
        </>
      )}

      <View style={styles.divider} />

      <View style={styles.metaRow}>
        {rideSegments.length > 0 ? (
          <View style={styles.lineDotsRow}>
            {rideSegments.map((seg, i) => (
              <React.Fragment key={i}>
                {i > 0 && <Feather name="arrow-right" size={10} color="#C7C7CC" style={styles.lineDotsArrow} />}
                <View style={[styles.lineDot, { backgroundColor: segmentColor(seg) }]} />
              </React.Fragment>
            ))}
            <Text style={styles.metaText}>
              {candidate.transfer_count === 0 ? ' 환승 없음' : ` 환승 ${candidate.transfer_count}회`}
            </Text>
          </View>
        ) : (
          <Text style={styles.metaText}>
            {candidate.transfer_count === 0 ? '환승 없음' : `환승 ${candidate.transfer_count}회`}
          </Text>
        )}
        <Text style={styles.metaDot}>·</Text>
        <Text style={styles.metaText}>도보 {candidate.total_walk_time}분</Text>
      </View>
    </TouchableOpacity>
  );
}

interface Props {
  // 이 뷰가 속한 부모 시트의 목록 화면으로 돌아간다 — 예전엔 이 컴포넌트가 자기 BottomSheet를
  // 따로 띄워서 "시트 전체 닫기"였지만, 지금은 부모 시트 내부의 view 전환이라 "한 단계 뒤로"다.
  onBack: () => void;
  // journeyId(개인/귀가) 또는 appointmentId(그룹) 중 정확히 하나만 넘긴다 — alarmService.ts의
  // key(journeyId, appointmentId) 관례와 동일.
  journeyId?: number;
  appointmentId?: number;
  destination: string;
  // READY가 아니면(DEPARTING 이후) 서버가 대표 경로 교체를 400으로 거부한다 — 안 막으면
  // 탭이 조용히 씹히는 것처럼 보이므로, 여기서 미리 막고 흐림 처리로 안내한다.
  myStatus?: string;
}

export default function RouteCandidatesView({ onBack, journeyId, appointmentId, destination, myStatus }: Props) {
  // routeCandidatesStore/alarmService의 키 규약과 동일한 문자열 키 — journeyId와 appointmentId는
  // 서로 독립된 시퀀스라 숫자만으로는 충돌 위험이 있다(store 파일 주석 참고).
  const storeKey = journeyId != null ? `j_${journeyId}` : `a_${appointmentId}`;
  // myStatus prop은 시트를 "연 시점"의 스냅샷이라 그 이후 READY→DEPARTING이 일어나도 자체로는
  // 안 바뀐다 — 시트가 떠 있는 동안에도 실시간 반영되도록 poll 응답이 쏘는 이벤트
  // (emitAlarmLocationUpdate, DailyAlarmScreen과 동일한 버스)를 직접 구독한다.
  const [liveStatus, setLiveStatus] = useState(myStatus);
  useEffect(() => {
    setLiveStatus(myStatus);
  }, [myStatus]);
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      if (journeyId != null ? update.journeyId === journeyId : update.appointmentId === appointmentId) {
        setLiveStatus(update.status);
      }
    });
  }, [journeyId, appointmentId]);
  const isReadOnly = liveStatus != null && liveStatus !== 'READY';

  const data = useRouteCandidatesStore((s) => s.getCandidates(storeKey));
  // 탭한 카드 인덱스만 스피너 표시용으로 잠깐 들고 있는다 — 실제 override 저장은 즉시 끝나고
  // pollNow()의 서버 왕복은 백그라운드에서 진행되므로, 응답이 오면(store 갱신) 자동으로 사라짐.
  const [selectingIndex, setSelectingIndex] = useState<number | null>(null);

  // 이동수단 탭(전체/버스/지하철/버스+지하철, 2026-09-09 도입, MIXED 탭 2026-09-10 추가) —
  // 후보 자체가 SUBWAY+BUS+MIXED 혼합 풀이라 candidate.transit_type으로 바로 필터링 가능.
  const [activeTab, setActiveTab] = useState<'ALL' | 'BUS' | 'SUBWAY' | 'MIXED'>('ALL');
  useEffect(() => {
    setActiveTab('ALL');
  }, [storeKey]);
  const busCount = data?.candidates.filter((c) => c.transit_type === 'BUS').length ?? 0;
  const subwayCount = data?.candidates.filter((c) => c.transit_type === 'SUBWAY').length ?? 0;
  const mixedCount = data?.candidates.filter((c) => c.transit_type === 'MIXED').length ?? 0;
  // 원래 인덱스를 유지해야 selectingIndex 스피너/현재 알림 판정이 필터링 후에도 어긋나지 않는다.
  const visibleCandidates = (data?.candidates ?? [])
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => activeTab === 'ALL' || candidate.transit_type === activeTab);

  // 카드 탭 → 대표 경로 교체. candidate엔 이미 확정된 departure_alarm_time/which_station이
  // 다 있으므로, 플라스크를 다시 부를 필요 없이 그 값을 그대로 서버에 반영하고
  // (transitTypeOverride/priorityOverride/departureAlarmTime) 로컬 단계별 알람도 즉시 재등록한다.
  // "표준 옵션"(자기 풀 안에서 MIN_TIME/MIN_TRANSFER 중 하나 이상을 이긴) 카드만 override
  // 두 값을 함께 갱신하고, 아니면 null/null을 보내 이번 대표(departure_alarm_time)만 바꾸고
  // override는 그대로 유지한다(2026-09-08, 이원 선호 정책 — CLAUDE.md 참고).
  const handleSelect = (index: number, candidate: RouteCandidate) => {
    if (isReadOnly) return; // READY가 아니면 서버가 400으로 거부함 — 아예 요청을 보내지 않음
    // MIXED는 항상 비표준 취급(2026-09-10) — transitTypeOverride는 TransitType(ALL/SUBWAY/BUS)만
    // 표현 가능해서 MIXED를 보낼 방법이 없고(혼합 경로는 선호 축이 아니라는 설계), 서버도
    // effectiveTransitType이 절대 'MIXED'가 될 수 없어 표준 레시피 매칭이 구조적으로 항상
    // 실패한다 — 그래서 애초에 표준 취급하면 안 된다.
    const isStandard = (candidate.priority_types?.length ?? 0) > 0 && candidate.transit_type !== 'MIXED';
    const transitType = isStandard ? candidate.transit_type ?? null : null;
    const priorityType = isStandard ? candidate.priority_types![0] : null;
    setSelectingIndex(index);
    const request = journeyId != null
      ? journeysApi.selectPriority(journeyId, transitType, priorityType, candidate.departure_alarm_time)
      : appointmentsApi.selectParticipantPriority(appointmentId!, transitType, priorityType, candidate.departure_alarm_time);
    request
      .then(() => {
        // 표준/비표준 모두 동일하게 pin — is_representative는 플라스크가 다음 GPS 재계산 때만
        // 새로 찍어주는 값이라(2026-09-10), 지금 탭한 카드가 그 전까지 화면에서 바로 "현재
        // 알림"으로 보이려면 로컬에서 departure_alarm_time을 직접 pin하는 수밖에 없다. 다음
        // 실제 재계산이 새 is_representative를 들고 오면(표준 카드는 override로 인해 같은
        // 대표가 다시 뽑히는 게 보통이지만, 비표준 카드는 override 축이 안 바뀌므로 다음
        // 재계산에서 표준 대표로 되돌아갈 수 있음) manualPinStillValid 검사로 자동 해제된다.
        useRouteCandidatesStore.getState().pinManualSelection(
          storeKey, candidate.departure_alarm_time, candidateSignature(candidate),
        );
        alarmService.applyPrioritySelection(journeyId, appointmentId, candidate.departure_alarm_time, candidate.which_station);
        // 알람 목록 화면(DailyAlarmScreen)의 "준비 시작 HH:MM"이 재조회 없이 바로 갱신되도록
        // departureAlarmTime 변경을 이 이벤트로도 알린다.
        emitAlarmLocationUpdate({ journeyId, appointmentId, status: 'READY', departureAlarmTime: candidate.departure_alarm_time });
      })
      .catch(() => {}) // 실패해도 카드 목록은 그대로 두고 조용히 무시 — 다음 자연 폴링이 정정함
      .finally(() => setSelectingIndex(null));
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.headerBtn} onPress={onBack}>
          <Feather name="chevron-left" size={22} color="#1A1A1A" />
        </TouchableOpacity>
        <Text style={styles.title} numberOfLines={1}>{destination} 경로</Text>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={() => Alert.alert('안내', '원하는 경로를 터치하면 해당 알림으로 변경돼요.')}
        >
          <Feather name="info" size={20} color="#8E8E93" />
        </TouchableOpacity>
      </View>

      {!data || data.candidates.length === 0 ? (
        <View style={styles.emptyContainer}>
          {/* WALK_ONLY(700m 이내 도보 확정)/NO_ROUTE(대중교통 없음 확정)/null(아직 계산 전)을
              구분해서 안내 — 뭉뚱그리면 "알람이 안 잡힌 건가" 하는 불필요한 불안을 준다. */}
          <Text style={[styles.emptyText, data?.noCandidatesReason === 'NO_ROUTE' && styles.emptyTextWarning]}>
            {data?.noCandidatesReason === 'WALK_ONLY'
              ? '가까운 거리라 지하철 대신 도보로 안내하고 있어요.\n출발 알람은 평소처럼 정상 작동해요.'
              : data?.noCandidatesReason === 'NO_ROUTE'
              ? '제시간에 도착할 수 있는 대중교통 경로가 없어요.\n택시 등 다른 이동 수단을 확인해 주세요.'
              : '아직 계산된 경로 후보가 없어요.\n위치 정보를 받으면 표시됩니다.'}
          </Text>
        </View>
      ) : (
        <>
          <View style={styles.tabsRow}>
            {([
              { key: 'ALL' as const, label: '전체', count: data.candidates.length },
              { key: 'BUS' as const, label: '버스', count: busCount },
              { key: 'SUBWAY' as const, label: '지하철', count: subwayCount },
              { key: 'MIXED' as const, label: '버스+지하철', count: mixedCount },
            ]).map((tab) => (
              <TouchableOpacity
                key={tab.key}
                style={[styles.tabItem, activeTab === tab.key && styles.tabItemActive]}
                onPress={() => setActiveTab(tab.key)}
              >
                <Text style={[styles.tabText, activeTab === tab.key && styles.tabTextActive]}>
                  {tab.label} {tab.count}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            {visibleCandidates.length === 0 ? (
              <Text style={[styles.emptyText, { marginTop: 40 }]}>해당 이동수단의 경로 후보가 없어요.</Text>
            ) : (
              visibleCandidates.map(({ candidate, index }) => (
                <CandidateCard
                  key={index}
                  candidate={candidate}
                  // manualDepartureAlarmTime이 있으면(비표준 카드를 방금 pin함) 그게 유일한 판정
                  // 기준이다 — pin 전 대표였던 카드와 동시에 "현재 알림"이 뜨는 걸 막는다
                  // (2026-09-09 실기기 발견). 아니면 플라스크가 직접 표시한 is_representative를
                  // 그대로 읽는다(2026-09-10) — candidate.transit_type을 effectiveTransitType과
                  // 비교해서 재구성하던 예전 방식은 ALL 선호 회원(대표가 SUBWAY/BUS/MIXED 중
                  // 아무거나 될 수 있음)에서 구조적으로 항상 실패했다.
                  isCurrent={
                    data.manualDepartureAlarmTime != null
                      ? candidate.departure_alarm_time === data.manualDepartureAlarmTime
                        && candidateSignature(candidate) === data.manualCandidateSignature
                      : !!candidate.is_representative
                  }
                  selecting={selectingIndex === index}
                  disabled={isReadOnly}
                  onPress={() => handleSelect(index, candidate)}
                />
              ))
            )}
            {isReadOnly && (
              <Text style={styles.footnote}>이미 이동이 시작되어 대표 경로를 바꿀 수 없어요.</Text>
            )}
          </BottomSheetScrollView>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 16,
  },
  headerBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  title: { fontSize: 16, fontWeight: '600', color: '#1A1A1A', flex: 1, textAlign: 'center' },
  emptyContainer: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30 },
  emptyText: { fontSize: 14, color: '#888888', textAlign: 'center', lineHeight: 20 },
  // "경로 없음 확정" 상황은 지각 위험을 알리는 거라 다른 두 상태보다 톤을 세게 준다
  emptyTextWarning: { color: '#FF3B30', fontWeight: '600' },
  tabsRow: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingBottom: 12,
  },
  tabItem: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14,
    backgroundColor: '#F5F5F5',
  },
  tabItemActive: { backgroundColor: '#1A1A1A' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#8E8E93' },
  tabTextActive: { color: '#FFFFFF' },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  card: {
    backgroundColor: '#F5F5F5', borderRadius: 16,
    paddingHorizontal: 16, paddingVertical: 14,
    marginBottom: 12,
  },
  // 채택(현재 알림) 카드 — 굵은 파란 테두리로 한눈에 구분
  cardCurrent: { borderWidth: 2, borderColor: '#0A84FF', backgroundColor: '#EAF3FF' },
  // 미채택 후보 카드 — 연한 회색 테두리로 서브 카드임을 표시
  cardOther: { borderWidth: 1, borderColor: '#E2E2E5' },
  // READY가 아니게 되어(DEPARTING 이후) 더 이상 대표 경로를 바꿀 수 없는 상태 — 탭 자체가
  // 막혀있다는 걸 흐린 카드로 시각적으로 알림
  cardDisabled: { opacity: 0.5 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  durationText: { fontSize: 15, fontWeight: '700', color: '#1A1A1A' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  currentBadge: { backgroundColor: '#0A84FF', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  currentBadgeText: { fontSize: 11, fontWeight: '700', color: '#FFFFFF' },
  reasonBadge: { backgroundColor: '#E5E5EA', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  reasonBadgeText: { fontSize: 11, fontWeight: '600', color: '#5A5A5F' },
  // 탑승/도착 시각(flowRow)보다는 덜 두드러지게 — 보조 정보라 별도 줄로 분리.
  prepRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 8, flexWrap: 'wrap' },
  prepText: { fontSize: 12, color: '#8E8E93', fontWeight: '500' },
  // "출발 마감"은 지각 마지노선이라 준비 시작보다 더 눈에 띄게(빨간 계열, 굵게)
  deadlineText: { color: '#FF3B30', fontWeight: '700' },
  flowRow: {
    flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap',
    rowGap: 6, marginBottom: 12,
  },
  flowStep: { minWidth: 56 },
  flowLabel: { fontSize: 10, color: '#999999', marginBottom: 2 },
  flowValue: { fontSize: 16, fontWeight: '700', color: '#1A1A1A' },
  flowArrow: { marginHorizontal: 6, marginBottom: 4 },
  segmentBar: {
    flexDirection: 'row', height: 22, borderRadius: 11,
    overflow: 'hidden', marginTop: 8, marginBottom: 10,
  },
  segment: {
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 2,
  },
  segmentText: { fontSize: 10, fontWeight: '700' },
  routeSummary: { marginTop: 10, marginBottom: 4, gap: 4 },
  routeSummaryLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  routeSummaryDot: { width: 8, height: 8, borderRadius: 4 },
  routeSummaryDotEnd: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#C7C7CC' },
  routeSummaryText: { fontSize: 12, color: '#3A3A3C', fontWeight: '500', flexShrink: 1 },
  divider: { height: 1, backgroundColor: '#E5E5E5', marginTop: 4, marginBottom: 10 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  metaText: { fontSize: 12, color: '#666666' },
  metaDot: { fontSize: 12, color: '#CCCCCC', marginHorizontal: 6 },
  lineDotsRow: { flexDirection: 'row', alignItems: 'center' },
  lineDot: { width: 8, height: 8, borderRadius: 4 },
  lineDotsArrow: { marginHorizontal: 2 },
  footnote: { fontSize: 11, color: '#AAAAAA', textAlign: 'center', marginTop: 4 },
});
