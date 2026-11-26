import { useThemeColors } from '@/src/hooks/useThemeColors';
import SwipeableAlarmCard from '@/src/components/common/SwipeableAlarmCard';
import AlarmListCard from '@/src/components/common/AlarmListCard';
import AlarmCardSkeleton from '@/src/components/common/AlarmCardSkeleton';
import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { createJourneysApi, getRepeatLabel, maskToRepeatDays, nextOccurrenceDate, repeatDaysToMask, targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { alarmService } from '@/src/services/alarmService';
import { extractApiErrorMessage } from '@/src/utils/notifications';
import { toTransportMode, handleNavigateAlarm } from '@/src/utils/kakaoMapDeeplink';
import { getAlarmTimeDisplay } from '@/src/utils/alarmTimeDisplay';
import { subscribeAlarmLocationUpdate } from '@/src/services/alarmEvents';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const journeysApi = createJourneysApi();
const alarmsApi = createAlarmsApi();

const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];


interface LastTransitAlarm {
  id: string;
  // 관리(수정·삭제·스위치)는 definitionId, 추적(후보 카드·상태 갱신)은 journeyId
  definitionId?: number;
  journeyId?: number;
  home_name: string;
  home_address: string;
  home_lat?: number;
  home_lng?: number;
  repeat: string[];
  enabled: boolean;
  date: string;
  isActive?: boolean;
  myStatus?: string;
  departureAlarmTime: string | null;
  // 원본 target_time(ISO) — getAlarmTimeDisplay의 "다음날 새벽" 판정용
  targetTime: string | null;
  // 막차 target_time 확정 여부(getAlarmTimeDisplay의 hasTargetTime으로 전달)
  targetTimeKnown?: boolean;
}

interface Props { onClose: () => void; initialEditId?: number; }

function fromAlarmItem(item: AlarmItem): LastTransitAlarm {
  return {
    id: String(item.definition_id),
    definitionId: item.definition_id ?? undefined,
    journeyId: item.journey_id ?? undefined,
    home_name: item.dest_name,
    home_address: '',
    home_lat: item.dest_lat,
    home_lng: item.dest_lng,
    repeat: maskToRepeatDays(item.repeat_days ?? 0),
    enabled: item.is_active,
    // UI 표시 기준(calendar_date, 없으면 start_date로 대체) — MainCalendarScreen과 동일 규칙
    date: item.calendar_date ?? item.start_date,
    isActive: ['MOVING'].includes(item.my_status),
    myStatus: item.my_status,
    departureAlarmTime: item.departure_alarm_time,
    targetTime: item.target_time,
    targetTimeKnown: item.target_time != null,
  };
}

function formatCardDate(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${DAY_LABEL[d.getDay()]}요일`;
}

function isRepeatingAlarm(repeat: string[]): boolean {
  return !repeat.includes('안함') && repeat.length > 0;
}

// className으로 못 옮기는 곳(서드파티 컴포넌트 전용 prop)에만 쓰는 정적 스타일.
const contentStyle = { paddingHorizontal: 16, paddingBottom: 24 };

// 생성/수정은 전체 화면 라우트(LastTransitAllAlarmEditScreen)다 — 이 컴포넌트는
// 'list'+'candidates'만 바텀시트로 남는다. 저장/삭제 후 그 화면이 bumpAlarmVersion()을
// 부르면 아래 loadAlarms가 alarmVersion 구독으로 알아서 재조회한다.
export default function LastTransitAllAlarmSheet({ onClose, initialEditId }: Props) {
  const router = useRouter();
  const colors = useThemeColors();
  const alarmTypeMeta = useMemo(() => getAlarmTypeMeta(colors), [colors]);
  // 라이트/다크에 따라 값이 바뀌어야 해서 모듈 상수가 아니라 렌더마다 계산한다.
  const indicatorStyle = { backgroundColor: colors.border, width: 40 };
  const backgroundStyle = { backgroundColor: colors.card, borderRadius: 20 };
  const bottomSheetRef = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const snapPoints = useMemo(() => ['88%'], []);
  const { bumpAlarmVersion, alarmVersion } = useCalendarStore();

  const [alarms, setAlarms] = useState<LastTransitAlarm[]>([]);
  // 시트는 터치 즉시 열고, 카드 목록 API 응답을 기다리는 동안엔 AlarmCardSkeleton으로
  // 대체한다(응답 도착 시 그 자리에 실제 카드로 교체) — loaded는 그 전환 시점만 표시.
  const [loaded, setLoaded] = useState(false);
  // DEPARTING 카드 문구 분기용
  const routeCandidatesByKey = useRouteCandidatesStore((s) => s.byKey);

  // 재조회(loadAlarms)와 실시간 패치(subscribeAlarmLocationUpdate)가 거의 동시에 발생할 때,
  // 먼저 나간 재조회가 네트워크 지연으로 나중에 도착하면 이미 반영된 최신 패치를 덮어써버리는
  // 경쟁 조건 방지용(2026-08-26). 매 loadAlarms 호출과 패치마다 세대를 올려서, 그 사이 더
  // 최신 정보가 이미 반영됐다면(세대가 바뀌었다면) 낡은 응답은 버린다.
  const loadGenRef = useRef(0);

  const loadAlarms = useCallback(async () => {
    const gen = ++loadGenRef.current;
    try {
      const res = await alarmsApi.getAlarmsByType('LAST_TRANSIT');
      if (loadGenRef.current !== gen) return;
      setAlarms((res.data ?? []).map(fromAlarmItem));
    } catch {
    } finally {
      setLoaded(true);
    }
  }, []);

  // alarmService가 GPS 응답마다(로컬 패치로 못 따라잡는 target_time 등 포함) alarmVersion을 올려 다시 불러오게 한다.
  useEffect(() => { loadAlarms(); }, [loadAlarms, alarmVersion]);

  // 생성/수정 직후엔 서버가 아직 GPS 응답을 못 받아서 departureAlarmTime이 비어있는 채로
  // 카드가 렌더된다 — alarmService가 실제 GPS 응답을 받는 시점에 재조회 없이 바로 반영한다.
  useEffect(() => {
    return subscribeAlarmLocationUpdate((update) => {
      if (update.journeyId == null) return;
      loadGenRef.current++;
      setAlarms((prev) => prev.map((a) =>
        a.journeyId === update.journeyId
          ? { ...a, departureAlarmTime: update.departureAlarmTime, myStatus: update.status }
          : a
      ));
    });
  }, []);

  // 알람 생성/수정과 경로 후보 확인(각각 전체 화면 라우트)은 이 목록 시트와 별도
  // 컴포넌트다 — 이 시트는 이제 'list' 하나뿐이라 서브뷰 전환용 BackHandler가 필요 없다.
  const consumedEditIdRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!initialEditId || alarms.length === 0) return;
    if (consumedEditIdRef.current === initialEditId) return;
    const match = alarms.find((a) => a.journeyId === initialEditId);
    if (match?.definitionId != null) {
      consumedEditIdRef.current = initialEditId;
      router.push({ pathname: '/last-transit-all-alarm-edit', params: { definitionId: String(match.definitionId), journeyId: String(initialEditId) } });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditId, alarms]);

  const handleSheetChange = useCallback((index: number) => { if (index === -1) onClose(); }, [onClose]);

  const toggleAlarm = (alarm: LastTransitAlarm) => {
    const newEnabled = !alarm.enabled;
    setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: newEnabled } : a));
    if (alarm.definitionId) {
      journeysApi.toggleActive(alarm.definitionId, newEnabled).catch(() => {
        setAlarms((prev) => prev.map((a) => a.id === alarm.id ? { ...a, enabled: !newEnabled } : a));
      });
      if (!newEnabled) {
        alarmService.stopDefinition(alarm.definitionId, alarm.journeyId);
      } else if (alarm.journeyId != null && !!alarm.myStatus && ['READY', 'DEPARTING', 'MOVING', 'NEARDEST'].includes(alarm.myStatus)) {
        alarmService.start({ alarmType: 'lastTransit', destination: alarm.home_name, journeyId: alarm.journeyId, definitionId: alarm.definitionId, destLat: alarm.home_lat, destLng: alarm.home_lng, transportMode: toTransportMode(false), isLastMode: true, repeatDays: repeatDaysToMask(alarm.repeat) });
      }
    }
  };

  // 막차는 항상 대중교통 — 단일 딥링크 설계 (docs/reference/kakao-map-deeplink-spec.md §2.2~2.4 참고)

  // 매번 새로 GPS를 잡아 열기까지 1~2초 걸릴 수 있어(kakaoMapDeeplink.ts 참고),
  // 버튼이 멈춘 건지 헷갈리지 않도록 눌린 카드의 id만 로딩 표시한다.
  const [navigatingId, setNavigatingId] = useState<string | null>(null);
  const handleNavigate = async (alarm: LastTransitAlarm) => {
    setNavigatingId(alarm.id);
    try {
      await handleNavigateAlarm(alarm.home_lat, alarm.home_lng, false);
    } finally {
      setNavigatingId(null);
    }
  };

  return (
    <BottomSheet ref={bottomSheetRef} index={0} snapPoints={snapPoints} onChange={handleSheetChange}
      onClose={onClose} enablePanDownToClose enableDynamicSizing={false}
      handleIndicatorStyle={indicatorStyle} backgroundStyle={backgroundStyle}>

      {/* ── 목록 ── */}
      <View className="flex-1">
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={onClose}><Feather name="x" size={22} className="text-foreground" /></TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">막차</Text>
            <View className="w-9" />
          </View>
          <View className="items-center mb-3">
            <View className="bg-border rounded-[20px] px-5 py-[7px]"><Text className="text-[13px] font-semibold text-destructive">전체</Text></View>
          </View>
          <BottomSheetScrollView contentContainerStyle={contentStyle} showsVerticalScrollIndicator={false}>
            {!loaded ? <AlarmCardSkeleton /> : [...alarms].sort((a, b) => {
              if (!a.date) return 1; if (!b.date) return -1;
              return a.date.localeCompare(b.date);
            }).map((alarm) => {
              const { ampm, hour, minute } = targetTimeToAmpmHourMinute(alarm.targetTime);
              const display = getAlarmTimeDisplay({
                targetAmpm: ampm,
                targetHour: hour,
                targetMinute: minute,
                targetTime: alarm.targetTime,
                departureAlarmTime: alarm.departureAlarmTime,
                displayDate: nextOccurrenceDate(alarm.date, repeatDaysToMask(alarm.repeat)),
                isLastMode: true,
                hasTargetTime: alarm.targetTimeKnown,
                isRepeating: isRepeatingAlarm(alarm.repeat),
                myStatus: alarm.myStatus,
                noCandidatesReason: alarm.journeyId != null ? routeCandidatesByKey[`j_${alarm.journeyId}`]?.noCandidatesReason : null,
              });
              // MOVING이어도 이제 수정 가능하므로(백엔드 UNMODIFIABLE_STATUSES 폐지) 더 이상
              // 흐림 처리하지 않는다 — 언제든 편집 가능한 카드를 "비활성"처럼 보여주면 오해를 준다
              // (그룹 약속이 이미 같은 이유로 dim을 제거한 전례와 동일).
              return (
              <SwipeableAlarmCard key={alarm.id} colors={colors} onDelete={async () => {
                if (alarm.definitionId) {
                  try {
                    await journeysApi.deleteDefinition(alarm.definitionId, alarm.journeyId);
                    // alarmService.stop()이 내부적으로 ACTIVE_JOURNEYS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
                    alarmService.stopDefinition(alarm.definitionId, alarm.journeyId);
                  } catch (e: any) { Alert.alert('삭제 실패', extractApiErrorMessage(e?.message ?? '', '다시 시도해주세요.')); return; }
                }
                setAlarms((prev) => prev.filter((a) => a.id !== alarm.id));
                bumpAlarmVersion();
              }}>
                <AlarmListCard
                  colors={colors}
                  meta={alarmTypeMeta.lastTransit}
                  place={alarm.home_name}
                  dateLabel={alarm.date ? formatCardDate(alarm.date) : undefined}
                  display={display}
                  trailing={<>
                    <MaterialCommunityIcons name="bus-side" size={15} color={alarmTypeMeta.lastTransit.color} />
                    {getRepeatLabel(alarm.repeat) !== '안함' && (
                      <Text className="text-xs text-mutedForeground">· {getRepeatLabel(alarm.repeat)}</Text>
                    )}
                  </>}
                  onPress={() => {
                    // 후보 알림 카드 — DailyAlarmScreen과 동일하게 메인 영역 탭은 수정 대신
                    // 경로 후보 확인. 수정은 우측 연필 아이콘으로 이동. 막차는 항상
                    // 대중교통이라 isDrivingJourney는 넘기지 않는다.
                    if (!alarm.journeyId) return;
                    router.push({
                      pathname: '/route-candidates',
                      params: {
                        journeyId: String(alarm.journeyId),
                        destination: alarm.home_name,
                        ...(alarm.myStatus != null && { myStatus: alarm.myStatus }),
                        ...(alarm.home_lat != null && { destLat: String(alarm.home_lat) }),
                        ...(alarm.home_lng != null && { destLng: String(alarm.home_lng) }),
                      },
                    });
                  }}
                  onEditPress={() => {
                    if (!alarm.definitionId) return;
                    router.push({ pathname: '/last-transit-all-alarm-edit', params: { definitionId: String(alarm.definitionId), ...(alarm.journeyId != null && { journeyId: String(alarm.journeyId) }) } });
                  }}
                  navigating={navigatingId === alarm.id}
                  onNavigatePress={() => handleNavigate(alarm)}
                  enabled={alarm.enabled}
                  onToggle={() => toggleAlarm(alarm)}
                />
              </SwipeableAlarmCard>
              );
            })}
          </BottomSheetScrollView>
          <TouchableOpacity
            className="absolute right-5 w-14 h-14 rounded-[20px] bg-primary items-center justify-center"
            style={{ bottom: 24 + insets.bottom, shadowColor: colors.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6, elevation: 4 }}
            onPress={() => router.push({ pathname: '/last-transit-all-alarm-edit', params: {} })}
            activeOpacity={0.85}
          >
            <Feather name="plus" size={24} className="text-primaryForeground" />
        </TouchableOpacity>
      </View>
    </BottomSheet>
  );
}
