import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { createJourneysApi, type RouteCandidate, type RouteSegment } from '@/src/api/journeys';
import { createAppointmentsApi } from '@/src/api/appointments';
import { alarmService } from '@/src/services/alarmService';
import { emitAlarmLocationUpdate, subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { getSubwayLineColor } from '@/src/utils/subwayLineColors';
import { Feather } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

const journeysApi = createJourneysApi();
const appointmentsApi = createAppointmentsApi();

// 후보 알림 카드 — 현재는 SUBWAY 모드에서만 후보가 옴(최단시간/최소환승 2개, 겹치면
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

// 구간별 진행 막대바 — 도보/지하철/환승도보 비율대로 폭을 나누고 구간마다 소요시간 숫자만
// 표기한다(노선/역 정보는 아래 RouteSummary가 텍스트로 보여주므로 막대는 "비율 + 시간"만).
// 2분 미만 구간은 숫자를 생략하고, 최소 폭(1.8)은 보장해 어떤 구간인지 항상 식별 가능하게 한다.
function SegmentBar({ segments }: { segments: RouteSegment[] }) {
  return (
    <View style={styles.segmentBar}>
      {segments.map((seg, i) => {
        const isWalk = seg.type !== 'SUBWAY';
        const bg = isWalk ? '#D1D1D6' : getSubwayLineColor(seg.line_name);
        const textColor = isWalk ? '#5A5A5F' : '#FFFFFF';
        const showLabel = seg.duration_min >= 2;
        return (
          <View
            key={i}
            style={[styles.segment, { flex: Math.max(seg.duration_min, 1.8), backgroundColor: bg }]}
          >
            {showLabel && (
              <Text style={[styles.segmentText, { color: textColor }]} numberOfLines={1}>
                {seg.duration_min}분
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

// 승차/환승/하차 타임라인 — SUBWAY 구간의 start_name/end_name을 이어붙여서 만든다. 구버전
// 캐시라 이 필드가 없는 경우(하나라도 비어있으면) "undefined"를 보여주는 대신 그냥 숨긴다.
function RouteSummary({ segments }: { segments: RouteSegment[] }) {
  const subwaySegments = useMemo(() => segments.filter((s) => s.type === 'SUBWAY'), [segments]);
  const hasFullInfo = subwaySegments.length > 0 && subwaySegments.every((s) => s.start_name && s.end_name);
  if (!hasFullInfo) return null;

  const first = subwaySegments[0];
  const last = subwaySegments[subwaySegments.length - 1];

  return (
    <View style={styles.routeSummary}>
      <View style={styles.routeSummaryLine}>
        <View style={[styles.routeSummaryDot, { backgroundColor: getSubwayLineColor(first.line_name) }]} />
        <Text style={styles.routeSummaryText} numberOfLines={1}>{first.start_name} ({first.line_name} 승차)</Text>
      </View>
      {subwaySegments.slice(0, -1).map((from, i) => {
        const to = subwaySegments[i + 1];
        return (
          <View key={i} style={styles.routeSummaryLine}>
            <View style={[styles.routeSummaryDot, { backgroundColor: getSubwayLineColor(to.line_name) }]} />
            <Text style={styles.routeSummaryText} numberOfLines={1}>{from.end_name} ({to.line_name} 환승)</Text>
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
  const subwayLines = useMemo(
    () => (segments ?? []).filter((s) => s.type === 'SUBWAY').map((s) => s.line_name).filter((n): n is string => !!n),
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
        {subwayLines.length > 0 ? (
          <View style={styles.lineDotsRow}>
            {subwayLines.map((line, i) => (
              <React.Fragment key={i}>
                {i > 0 && <Feather name="arrow-right" size={10} color="#C7C7CC" style={styles.lineDotsArrow} />}
                <View style={[styles.lineDot, { backgroundColor: getSubwayLineColor(line) }]} />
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
  onClose: () => void;
  // journeyId(개인/귀가) 또는 appointmentId(그룹) 중 정확히 하나만 넘긴다 — alarmService.ts의
  // key(journeyId, appointmentId) 관례와 동일.
  journeyId?: number;
  appointmentId?: number;
  destination: string;
  // READY가 아니면(DEPARTING 이후) 서버가 대표 경로 교체를 400으로 거부한다 — 안 막으면
  // 탭이 조용히 씹히는 것처럼 보이므로, 여기서 미리 막고 흐림 처리로 안내한다.
  myStatus?: string;
}

export default function RouteCandidatesSheet({ onClose, journeyId, appointmentId, destination, myStatus }: Props) {
  const bottomSheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => ['85%'], []);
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

  const handleSheetChange = (index: number) => {
    if (index === -1) onClose();
  };

  // 카드 탭 → 대표 경로 교체. candidate엔 이미 확정된 departure_alarm_time/which_station이
  // 다 있으므로, 플라스크를 다시 부를 필요 없이 그 값을 그대로 서버에 반영하고
  // (priorityOverride/departureAlarmTime) 로컬 단계별 알람도 즉시 재등록한다.
  const handleSelect = (index: number, candidate: RouteCandidate) => {
    if (isReadOnly) return; // READY가 아니면 서버가 400으로 거부함 — 아예 요청을 보내지 않음
    const priorityType = candidate.priority_types?.[0];
    if (!priorityType) return; // 방어적 — 지금은 SUBWAY 후보 전부 priority_types가 있음
    setSelectingIndex(index);
    const request = journeyId != null
      ? journeysApi.selectPriority(journeyId, priorityType, candidate.departure_alarm_time)
      : appointmentsApi.selectParticipantPriority(appointmentId!, priorityType, candidate.departure_alarm_time);
    request
      .then(() => {
        useRouteCandidatesStore.getState().setCandidates(storeKey, data?.candidates, priorityType);
        alarmService.applyPrioritySelection(journeyId, appointmentId, candidate.departure_alarm_time, candidate.which_station);
        // 알람 목록 화면(DailyAlarmScreen)의 "준비 시작 HH:MM"이 재조회 없이 바로 갱신되도록
        // departureAlarmTime 변경을 이 이벤트로도 알린다.
        emitAlarmLocationUpdate({ journeyId, appointmentId, status: 'READY', departureAlarmTime: candidate.departure_alarm_time });
      })
      .catch(() => {}) // 실패해도 카드 목록은 그대로 두고 조용히 무시 — 다음 자연 폴링이 정정함
      .finally(() => setSelectingIndex(null));
  };

  return (
    <BottomSheet
      ref={bottomSheetRef}
      index={0}
      snapPoints={snapPoints}
      onChange={handleSheetChange}
      onClose={onClose}
      enablePanDownToClose
      enableDynamicSizing={false}
      // 콘텐츠 팬 제스처를 꺼서 드래그는 핸들(상단 인디케이터)에서만 반응하고, 카드 목록
      // 스크롤과 시트 드래그가 충돌하지 않게 분리한다.
      enableContentPanningGesture={false}
      handleStyle={styles.handleContainer}
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.background}
    >
      <View style={styles.header}>
        <TouchableOpacity style={styles.headerBtn} onPress={onClose}>
          <Feather name="x" size={22} color="#1A1A1A" />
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
        <BottomSheetScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {data.candidates.map((candidate, i) => (
            <CandidateCard
              key={i}
              candidate={candidate}
              isCurrent={!!candidate.priority_types?.includes(data.effectivePriorityType)}
              selecting={selectingIndex === i}
              disabled={isReadOnly}
              onPress={() => handleSelect(i, candidate)}
            />
          ))}
          {isReadOnly && (
            <Text style={styles.footnote}>이미 이동이 시작되어 대표 경로를 바꿀 수 없어요.</Text>
          )}
        </BottomSheetScrollView>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // 옅은 테두리로 시트 영역을 화면 배경과 시각적으로 구분한다.
  background: { backgroundColor: '#FFFFFF', borderRadius: 20, borderWidth: 1, borderColor: '#E2E2E5' },
  handleContainer: { paddingTop: 10, paddingBottom: 20, alignItems: 'center', justifyContent: 'center' },
  indicator: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#DDDDDD' },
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
