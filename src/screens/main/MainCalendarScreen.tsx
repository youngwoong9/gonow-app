import { colors } from '@/src/config/theme';
import LocationPermissionWarningIcon from '@/src/components/common/LocationPermissionWarningIcon';
import ArrivalDashboardSheet from '@/src/screens/alarmManage/ArrivalDashboardSheet';
import GroupAllAlarmSheet from '@/src/screens/allAlarmManage/GroupAllAlarmSheet';
import LastTransitAllAlarmSheet from '@/src/screens/allAlarmManage/LastTransitAllAlarmSheet';
import PersonalAllAlarmSheet from '@/src/screens/allAlarmManage/PersonalAllAlarmSheet';
import AlarmSettingsSheet from '@/src/screens/main/AlarmSettingsSheet';
import DailyAlarmOverlay from '@/src/screens/main/DailyAlarmOverlay';
import { AlarmItem, createAlarmsApi } from '@/src/api/alarms';
import { targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { isLastModeCrossingMidnight } from '@/src/utils/alarmTimeDisplay';
import { AlarmCardType, ALARM_TYPE_META } from '@/src/utils/alarmTypeMeta';
import { consumePendingInviteCode, useInviteCodeVersion } from '@/src/utils/inviteDeepLink';
import { consumePendingCandidatesTarget, usePendingCandidatesVersion } from '@/src/utils/pendingCandidatesDeepLink';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useDoubleBackToExit } from '@/src/hooks/useDoubleBackToExit';
import { Feather, Ionicons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const TOTAL_MONTHS = 49;
const CENTER_INDEX = 24;

const SERVICE_KEY = 'f72192a95a1f1c519e3d89b202a2e0811505d0fbb33385bc5770a4ec5fa03ba6';
const BASE_URL = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService';

interface Holiday {
  dateName: string;
  locdate: number;
}

async function fetchHolidays(year: number, month: number): Promise<Holiday[]> {
  const url = `${BASE_URL}/getRestDeInfo?serviceKey=${SERVICE_KEY}&solYear=${year}&solMonth=${String(month).padStart(2, '0')}&_type=json&numOfRows=20`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    const items = json?.response?.body?.items?.item;
    if (!items) return [];
    return Array.isArray(items) ? items : [items];
  } catch (e) {
    console.error('공휴일 API 오류:', e);
    return [];
  }
}

function locdateToString(locdate: number): string {
  const s = String(locdate);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

type EventMap = Record<string, { label: string; color: string }[]>;
type AlarmCountMap = Record<string, { personal: number; group: number; lastTransit: number }>;
type AlarmKind = AlarmCardType;
interface UpcomingItem {
  id: string;
  kind: AlarmKind;
  targetId: number;
  title: string;
  meta: string;
  dday: string;
  color: string;
  bg: string;
  dateKey: string;
}

// 개인/막차/그룹 아이콘·색상은 alarmTypeMeta.ts가 유일한 소스 — 카드 배지와 항상 같은 값을 쓴다.
const KIND_META = ALARM_TYPE_META;

function getOffsetFromBase(baseYear: number, baseMonth: number, targetYear: number, targetMonth: number) {
  return (targetYear - baseYear) * 12 + (targetMonth - baseMonth);
}

// FlatList가 "이 설정이 매 렌더마다 바뀌지 않는다"고 가정하므로 컴포넌트 바깥에서 고정값으로 둔다.
const MONTH_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 51 };

function getYearMonthFromIndex(baseYear: number, baseMonth: number, index: number) {
  const offset = index - CENTER_INDEX;
  let m = baseMonth - 1 + offset;
  let y = baseYear + Math.floor(m / 12);
  m = ((m % 12) + 12) % 12;
  return { year: y, month: m + 1 };
}

function getCalendarWeeks(year: number, month: number) {
  const firstDay = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysInPrevMonth = new Date(year, month - 1, 0).getDate();
  const days: { date: number; month: 'prev' | 'cur' | 'next'; fullDate: string }[] = [];

  for (let i = firstDay - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i;
    const pm = month - 1 === 0 ? 12 : month - 1;
    const py = month - 1 === 0 ? year - 1 : year;
    days.push({ date: d, month: 'prev', fullDate: `${py}-${String(pm).padStart(2, '0')}-${String(d).padStart(2, '0')}` });
  }
  for (let i = 1; i <= daysInMonth; i++) {
    days.push({ date: i, month: 'cur', fullDate: `${year}-${String(month).padStart(2, '0')}-${String(i).padStart(2, '0')}` });
  }
  const remaining = 7 - (days.length % 7);
  if (remaining < 7) {
    const nm = month + 1 === 13 ? 1 : month + 1;
    const ny = month + 1 === 13 ? year + 1 : year;
    for (let i = 1; i <= remaining; i++) {
      days.push({ date: i, month: 'next', fullDate: `${ny}-${String(nm).padStart(2, '0')}-${String(i).padStart(2, '0')}` });
    }
  }
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

interface CalendarMonthProps {
  year: number;
  month: number;
  todayStr: string;
  onDayPress: (date: string) => void;
  containerHeight: number;
  events: EventMap;
  alarmCounts: AlarmCountMap;
}

const alarmsApi = createAlarmsApi();

type CalendarDay = { date: number; month: 'prev' | 'cur' | 'next'; fullDate: string };

interface DayCellProps {
  day: CalendarDay;
  di: number;
  isToday: boolean;
  dayWidth: number;
  dayEvents: EventMap[string];
  alarmCounts: AlarmCountMap;
  onDayPress: (date: string) => void;
}

// 눌려있는 동안만 검게 유지하고(onPressIn) 떼는 순간 부드럽게 사라지는(onPressOut) 탭 피드백 —
// 날짜 칸마다 독립된 애니메이션 값이 필요해서(useSharedValue는 반복문 안에서 못 씀) 별도
// 컴포넌트로 분리했다. 실제 onDayPress(시트 열기)는 기존처럼 onPress(release-inside)에서만
// 발화 — 드래그로 벗어난 뒤 떼면 onPressOut만 돌고 onPress는 안 불려서 자연히 취소된다.
function DayCell({ day, di, isToday, dayWidth, dayEvents, alarmCounts, onDayPress }: DayCellProps) {
  const isCur = day.month === 'cur';
  const [isPressed, setIsPressed] = useState(false);
  const pressProgress = useSharedValue(0);
  const overlayStyle = useAnimatedStyle(() => ({ opacity: pressProgress.value }));

  return (
    <TouchableOpacity
      style={[styles.dayCell, { width: dayWidth }]}
      onPress={() => { if (isCur) onDayPress(day.fullDate); }}
      onPressIn={() => {
        if (!isCur || isToday) return;
        setIsPressed(true);
        pressProgress.value = withTiming(1, { duration: 80 });
      }}
      onPressOut={() => {
        if (!isCur || isToday) return;
        setIsPressed(false);
        pressProgress.value = withTiming(0, { duration: 350 });
      }}
      activeOpacity={0.7}
    >
      <View style={[styles.dayNumWrap, isToday && styles.todayCircle]}>
        {isCur && !isToday && (
          <Animated.View pointerEvents="none" style={[styles.pressedOverlay, overlayStyle]} />
        )}
        <Text style={[
          styles.dayNum,
          !isCur && styles.otherMonthDay,
          isToday && styles.todayText,
          isPressed && styles.pressedText,
          di === 0 && isCur && !isToday && !isPressed && styles.sundayText,
          di === 6 && isCur && !isToday && !isPressed && styles.saturdayText,
        ]}>
          {day.date}
        </Text>
      </View>
      {dayEvents.slice(0, 1).map((ev, ei) => (
        <View key={ei} style={[styles.eventBadge, { maxWidth: dayWidth - 4, backgroundColor: ev.color + '22' }]}>
          <View style={[styles.eventDot, { backgroundColor: ev.color }]} />
          <Text style={[styles.eventLabel, { color: ev.color }]} numberOfLines={1}>{ev.label}</Text>
        </View>
      ))}
      {(() => {
        const c = alarmCounts[day.fullDate];
        const dots: string[] = [];
        if (c?.personal) dots.push(KIND_META.personal.color);
        if (c?.group) dots.push(KIND_META.group.color);
        if (c?.lastTransit) dots.push(KIND_META.lastTransit.color);
        if (dots.length === 0) return null;
        return (
          <View style={[styles.dotRow, !isCur && { opacity: 0.35 }]}>
            {dots.map((color, i) => (
              <View key={i} style={[styles.dot, { backgroundColor: color }]} />
            ))}
          </View>
        );
      })()}
    </TouchableOpacity>
  );
}

const CalendarMonth = memo(function CalendarMonth({
  year, month, todayStr, onDayPress, containerHeight, events, alarmCounts,
}: CalendarMonthProps) {
  // 모듈 최상단에서 Dimensions.get('window')로 한 번만 고정하면 분할화면/폴더블 등으로 화면
  // 폭이 바뀌어도 요일 칸 너비가 안 따라가는 문제가 있었다(2026-08-25 발견) — useWindowDimensions()로
  // 실시간 반응하게 바꾼다.
  const { width } = useWindowDimensions();
  const dayWidth = Math.floor(width / 7);
  const weeks = getCalendarWeeks(year, month);
  const WEEKDAY_H = 32;
  const GRID_H = containerHeight - WEEKDAY_H;
  const ROW_HEIGHT = Math.floor(GRID_H / weeks.length);

  return (
    <View style={{ width, height: containerHeight }}>
      <View style={[styles.weekdayRow, { height: WEEKDAY_H }]}>
        {DAYS.map((d, i) => (
          <Text key={d} style={[styles.weekdayText, { width: dayWidth }, i === 0 && styles.sundayText, i === 6 && styles.saturdayText]}>
            {d}
          </Text>
        ))}
      </View>
      <View>
        {weeks.map((week, wi) => (
          <View key={wi} style={[styles.weekRow, { height: ROW_HEIGHT }, wi < weeks.length - 1 && styles.weekBorder]}>
            {week.map((day, di) => (
              <DayCell
                key={di}
                day={day}
                di={di}
                isToday={day.fullDate === todayStr}
                dayWidth={dayWidth}
                dayEvents={events[day.fullDate] || []}
                alarmCounts={alarmCounts}
                onDayPress={onDayPress}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
});

export default function MainCalendarScreen() {
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const router = useRouter();

  const { selectedYear, selectedMonth, setSelectedDate, setYearMonth, alarmVersion } = useCalendarStore();

  const [containerHeight, setContainerHeight] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [showPersonalSheet, setShowPersonalSheet] = useState(false);
  const [showGroupSheet, setShowGroupSheet] = useState(false);
  const [showLastTransitSheet, setShowLastTransitSheet] = useState(false);
  const [showArrivalSheet, setShowArrivalSheet] = useState(false);
  const [selectedGroupAlarm, setSelectedGroupAlarm] = useState<any>(null);
  const [showDailyAlarm, setShowDailyAlarm] = useState(false);
  // 탭 시점에 동기적으로 아는 날짜를 그대로 넘긴다 — DailyAlarmScreen.tsx의 initialDate 주석 참고.
  const [dailyAlarmDate, setDailyAlarmDate] = useState<string>(todayStr);
  const [dailyAlarmAutoEdit, setDailyAlarmAutoEdit] = useState<{ kind: AlarmKind; id: number } | null>(null);
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(null);
  const [events, setEvents] = useState<EventMap>({});
  const [alarmCounts, setAlarmCounts] = useState<AlarmCountMap>({});
  const [upcoming, setUpcoming] = useState<UpcomingItem[]>([]);
  const flatListRef = useRef<FlatList>(null);
  const isAtTodayRef = useRef(true);
  const isMountedRef = useRef(false);
  const pendingScrollRef = useRef(false);
  // 스와이프 자체(onMomentumScrollEnd)가 selectedYear/selectedMonth를 바꾼 경우엔 FlatList가
  // pagingEnabled로 이미 정확한 위치에 스냅돼 있으므로 보정 스크롤이 불필요하다 — 그런데도
  // 보정 스크롤을 또 걸면, 빠르게 스와이프했을 때 아직 안 멈춘 네이티브 스크롤과 부딪혀서
  // 달이 앞뒤로 튕기는 버그가 있었다(2026-08-24). 버튼(이전/다음달, 오늘) 변경에는 여전히
  // 보정이 필요하므로, 스와이프로 인한 변경일 때만 다음 보정을 건너뛴다.
  const skipPendingScrollRef = useRef(false);
  const containerHeightRef = useRef(0);
  const prevContainerHeightRef = useRef(0);

  const currentIndex = CENTER_INDEX + getOffsetFromBase(
    today.getFullYear(), today.getMonth() + 1,
    selectedYear, selectedMonth
  );

  const months = Array.from({ length: TOTAL_MONTHS }, (_, i) => i);

  const monthStats = useMemo(() => {
    const stats = { personal: 0, group: 0, lastTransit: 0 };
    getCalendarWeeks(selectedYear, selectedMonth).forEach((week) => week.forEach((day) => {
      if (day.month !== 'cur') return;
      const c = alarmCounts[day.fullDate];
      if (c) { stats.personal += c.personal; stats.group += c.group; stats.lastTransit += c.lastTransit; }
    }));
    return stats;
  }, [selectedYear, selectedMonth, alarmCounts]);

  const goPrevMonth = useCallback(() => {
    let y = selectedYear, m = selectedMonth - 1;
    if (m === 0) { m = 12; y -= 1; }
    setYearMonth(y, m);
  }, [selectedYear, selectedMonth]);

  const goNextMonth = useCallback(() => {
    let y = selectedYear, m = selectedMonth + 1;
    if (m === 13) { m = 1; y += 1; }
    setYearMonth(y, m);
  }, [selectedYear, selectedMonth]);

  useEffect(() => {
    if (!isMountedRef.current) return;
    if (skipPendingScrollRef.current) {
      skipPendingScrollRef.current = false;
      return;
    }
    pendingScrollRef.current = true;
  }, [selectedYear, selectedMonth]);

  useEffect(() => {
    if (containerHeight === 0) return;
    const clampedIndex = Math.max(0, Math.min(TOTAL_MONTHS - 1, currentIndex));
    const heightChanged = prevContainerHeightRef.current !== containerHeight;
    prevContainerHeightRef.current = containerHeight;

    if (!isMountedRef.current) {
      isMountedRef.current = true;
      requestAnimationFrame(() => {
        flatListRef.current?.scrollToOffset({ offset: clampedIndex * containerHeight, animated: false });
      });
      return;
    }

    if (heightChanged) {
      // 레이아웃 재계산으로 높이가 바뀌면 현재 달 위치로 즉시 재스냅
      flatListRef.current?.scrollToOffset({ offset: clampedIndex * containerHeight, animated: false });
      return;
    }

    if (pendingScrollRef.current) {
      pendingScrollRef.current = false;
      flatListRef.current?.scrollToOffset({ offset: clampedIndex * containerHeight, animated: true });
    }
  }, [containerHeight, selectedYear, selectedMonth]);

  useEffect(() => {
    // 달력 표시 범위: 오늘 기준 ±24개월
    const rangeStart = new Date(today.getFullYear(), today.getMonth() - 24, 1);
    const rangeEnd = new Date(today.getFullYear(), today.getMonth() + 25, 0);

    // getDay() → repeat_days 비트 (0=일, 1=월, ..., 6=토)
    const DAY_TO_BIT = [64, 1, 2, 4, 8, 16, 32];

    function toDateKey(d: Date): string {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function addCount(key: string, type: 'personal' | 'group' | 'lastTransit', counts: AlarmCountMap) {
      if (!counts[key]) counts[key] = { personal: 0, group: 0, lastTransit: 0 };
      counts[key][type]++;
    }

    // displayDateRaw: 앵커 자신의 점(UI 표시 기준, calendar_date??plan_date) — planDateRaw: 반복
    // 전개 시작점(서비스데이 기준, 항상 plan_date). 서로 다른 값이라 인자를 분리했다.
    function expandAlarm(displayDateRaw: string, planDateRaw: string, repeatDays: number | null, type: 'personal' | 'group' | 'lastTransit', counts: AlarmCountMap) {
      const baseKey = displayDateRaw.split('T')[0]; // datetime 형식 대비 정규화

      if (!repeatDays) {
        addCount(baseKey, type, counts);
        return;
      }

      // 반복 알람: 앵커 발생일(표시 기준)은 무조건 카운트 — 생성한 날짜 자체도 유효한 발생일이다.
      addCount(baseKey, type, counts);

      // 반복 알람: 각 요일별로 범위 내 모든 날짜에 카운트 (앵커 발생일 제외 — 이미 위에서 카운트)
      const planDate = new Date(planDateRaw.split('T')[0]);
      planDate.setHours(0, 0, 0, 0);

      for (let dow = 0; dow < 7; dow++) {
        if (!(repeatDays & DAY_TO_BIT[dow])) continue;

        // plan_date와 rangeStart 중 더 늦은 날부터 해당 요일 첫 날 찾기
        const start = new Date(Math.max(planDate.getTime(), rangeStart.getTime()));
        const daysUntil = (dow - start.getDay() + 7) % 7;
        const cur = new Date(start);
        cur.setDate(cur.getDate() + daysUntil);

        while (cur <= rangeEnd) {
          if (toDateKey(cur) !== baseKey) addCount(toDateKey(cur), type, counts);
          cur.setDate(cur.getDate() + 7);
        }
      }
    }

    function diffDays(dateStr: string): number {
      const d1 = new Date(dateStr + 'T00:00:00');
      const d2 = new Date(todayStr + 'T00:00:00');
      return Math.round((d1.getTime() - d2.getTime()) / 86400000);
    }

    function formatUpcomingMeta(kind: AlarmKind, displayDate: string, targetTime: string | null, isLastMode: boolean, isRepeating: boolean): string {
      const dateLabel = displayDate === todayStr
        ? '오늘'
        : (() => { const d = new Date(displayDate + 'T00:00:00'); return `${d.getMonth() + 1}/${d.getDate()}`; })();
      // 막차+반복 조합은 target_time이 "오늘" 발생일에만 유효하다(alarmTimeDisplay.ts와 동일 이유
      // — 레코드 필드 하나뿐이라 새벽 5시 READY 전환 때 오늘 것으로만 재계산됨). 오늘이 아닌
      // 발생일(dateKey)에 그 값을 그대로 쓰면 실제로는 무관한 시각이 새어나온다.
      const targetTimeTrusted = isLastMode && isRepeating ? displayDate === todayStr : true;
      // 막차 모드에서 target_time이 서버 계산 전(null)이거나 이 발생일엔 신뢰할 수 없으면
      // 실제 시각 대신 자리표시자를 쓴다 (alarmTimeDisplay.ts의 "막차 기준"과 동일한 문구로 통일)
      if (targetTime == null || !targetTimeTrusted) {
        return `${KIND_META[kind].label} · ${dateLabel} 막차 기준`;
      }
      const { ampm, hour, minute } = targetTimeToAmpmHourMinute(targetTime);
      // 막차 모드는 displayDate가 항상 plan_date(서비스데이)라, target_time이 그보다 뒤 날짜면
      // 자정 넘긴 막차라는 뜻 — "다음날 새벽"으로 안내한다. 그 외 모드는 displayDate 자체가
      // 이미 target_time의 실제 날짜(calendar_date)라 이 분기에 걸릴 일이 없다.
      if (isLastModeCrossingMidnight(isLastMode, targetTime, displayDate)) {
        return `${KIND_META[kind].label} · 다음날 새벽 ${hour}:${minute}`;
      }
      return `${KIND_META[kind].label} · ${dateLabel} ${ampm} ${hour}:${minute}`;
    }

    // 같은 dateKey(서비스데이) 안에서 정렬용. target_time은 (막차 모드가 자정을 넘긴 경우를
    // 포함해) 항상 정확한 실제 날짜가 붙어 있으므로(플라스크가 datetime 연산으로 계산, 문자열
    // 조작 아님 — 확인 완료) 실제 타임스탬프로 비교하면 자정 넘긴 항목도 자동으로 맨 뒤에 온다.
    function upcomingSortValue(targetTime: string | null): number {
      if (targetTime == null) return Infinity; // 막차 기준(계산 전) — 이 그룹의 맨 뒤로
      return new Date(targetTime).getTime();
    }

    function buildUpcoming(items: { kind: AlarmKind; item: AlarmItem }[]): UpcomingItem[] {
      // expandAlarm()과 동일하게 반복 알람(repeat_days)은 7일 이내에 걸리는 요일마다
      // 별도 항목으로 펼친다 — 캘린더의 날짜별 점 표시와 동일한 기준을 맞추기 위함.
      const horizonEnd = new Date(today);
      horizonEnd.setDate(horizonEnd.getDate() + 7);

      const occurrences: { kind: AlarmKind; item: AlarmItem; dateKey: string }[] = [];
      items.forEach(({ kind, item }) => {
        const baseKey = (item.calendar_date ?? item.plan_date).split('T')[0];
        if (baseKey >= todayStr && diffDays(baseKey) <= 7) {
          occurrences.push({ kind, item, dateKey: baseKey });
        }
        if (!item.repeat_days) return;

        // 반복 전개 시작점은 항상 서비스데이(plan_date) 기준 — baseKey(표시 기준)와 다를 수 있다.
        const planDate = new Date(item.plan_date.split('T')[0]);
        planDate.setHours(0, 0, 0, 0);
        for (let dow = 0; dow < 7; dow++) {
          if (!(item.repeat_days & DAY_TO_BIT[dow])) continue;
          const start = new Date(Math.max(planDate.getTime(), today.getTime()));
          const daysUntil = (dow - start.getDay() + 7) % 7;
          const cur = new Date(start);
          cur.setDate(cur.getDate() + daysUntil);
          while (cur <= horizonEnd) {
            const key = toDateKey(cur);
            if (key !== baseKey) occurrences.push({ kind, item, dateKey: key });
            cur.setDate(cur.getDate() + 7);
          }
        }
      });

      return occurrences
        .filter(({ item }) => (item.journey_id ?? item.appointment_id) != null)
        // my_status는 "오늘 시점" 상태만 담고 있어 오늘 occurrence에만 적용 —
        // 반복 알람의 미래 occurrence까지 같이 걸러지면 안 된다.
        .filter(({ item, dateKey }) => !(dateKey === todayStr && item.my_status === 'ARRIVED'))
        .sort((a, b) => (a.dateKey !== b.dateKey
          ? a.dateKey.localeCompare(b.dateKey)
          : upcomingSortValue(a.item.target_time) - upcomingSortValue(b.item.target_time)))
        .map(({ kind, item, dateKey }) => ({
          id: `${kind}-${item.journey_id ?? item.appointment_id}-${dateKey}`,
          kind,
          targetId: (item.journey_id ?? item.appointment_id) as number,
          title: item.dest_name,
          meta: formatUpcomingMeta(kind, dateKey, item.target_time, item.alarm_type === 'LAST_TRANSIT', !!item.repeat_days),
          dday: dateKey === todayStr ? 'D-DAY' : `D-${diffDays(dateKey)}`,
          color: KIND_META[kind].color,
          bg: KIND_META[kind].bg,
          dateKey,
        }));
    }

    Promise.all([
      alarmsApi.getAlarmsByType('PERSONAL'),
      alarmsApi.getAlarmsByType('GROUP'),
      alarmsApi.getAlarmsByType('LAST_TRANSIT'),
    ]).then(([personal, group, home]) => {
      const counts: AlarmCountMap = {};
      (personal.data ?? []).forEach((a) => expandAlarm(a.calendar_date ?? a.plan_date, a.plan_date, a.repeat_days, 'personal', counts));
      (group.data ?? []).forEach((a) => expandAlarm(a.calendar_date ?? a.plan_date, a.plan_date, a.repeat_days, 'group', counts));
      (home.data ?? []).forEach((a) => expandAlarm(a.calendar_date ?? a.plan_date, a.plan_date, a.repeat_days, 'lastTransit', counts));
      setAlarmCounts(counts);

      setUpcoming(buildUpcoming([
        ...(personal.data ?? []).map((item) => ({ kind: 'personal' as const, item })),
        ...(group.data ?? []).map((item) => ({ kind: 'group' as const, item })),
        ...(home.data ?? []).map((item) => ({ kind: 'lastTransit' as const, item })),
      ]));
    }).catch(() => {});
  }, [alarmVersion, todayStr]);

  useEffect(() => {
    fetchHolidays(selectedYear, selectedMonth).then((holidays) => {
      const map: EventMap = {};
      holidays.forEach((h) => {
        const dateStr = locdateToString(h.locdate);
        map[dateStr] = [{ label: h.dateName, color: colors.destructive }];
      });
      setEvents((prev) => ({ ...prev, ...map }));
    });
  }, [selectedYear, selectedMonth]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h > 0) {
      containerHeightRef.current = h;
      setContainerHeight(h);
    }
  }, []);

  // onMomentumScrollEnd(관성까지 완전히 멈춘 뒤 발동) 대신 onViewableItemsChanged를 쓴다 —
  // 다음 달이 화면에 51% 이상 보이는 순간 바로 발동해서(전환 애니메이션이 채 끝나기 전) 상단
  // 월 표시/건수 갱신이 스와이프 동작과 훨씬 가깝게 맞아떨어진다(2026-08-24, "숫자가 한 템포
  // 늦게 바뀐다" 피드백으로 발견).
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: Array<{ item: number; isViewable: boolean }> }) => {
    const visible = viewableItems.find((v) => v.isViewable);
    if (visible == null) return;
    const { year, month } = getYearMonthFromIndex(today.getFullYear(), today.getMonth() + 1, visible.item);
    // pagingEnabled로 FlatList가 이미 정확한 위치로 스냅되는 중이라, 여기서 비롯된 변경은 보정
    // 스크롤이 필요 없다(오직 실제로 달이 바뀔 때만 표시해서, 값이 그대로일 때 플래그가
    // 잘못 남아 다음 버튼 조작의 정상 보정을 막지 않게 한다).
    if (year !== selectedYear || month !== selectedMonth) {
      skipPendingScrollRef.current = true;
    }
    setYearMonth(year, month);
    isAtTodayRef.current = year === today.getFullYear() && month === today.getMonth() + 1;
  }, [selectedYear, selectedMonth]);

  const goToToday = useCallback(() => {
    if (isAtTodayRef.current) {
      setDailyAlarmDate(todayStr);
      setDailyAlarmAutoEdit(null);
      setShowDailyAlarm(true);
    } else {
      setYearMonth(today.getFullYear(), today.getMonth() + 1);
      setSelectedDate(todayStr);
      isAtTodayRef.current = true;
    }
  }, [todayStr]);

  // 그룹 초대 유니버설 링크(app/_layout.tsx가 AsyncStorage에 저장해둠)로 들어온 경우 그룹 탭을
  // 참여 화면이 이미 열린 채로 띄운다(2026-09-05 — 이전엔 날짜별 오버레이를 거쳤는데, 참여를
  // 취소하면 "오늘 날짜"라는 맥락에 안 맞는 화면에 남는 문제가 있었다. 그룹 탭이면 취소해도
  // 자연스럽게 내 그룹 목록에 남는다). daily-alarm이 별도 라우트였을 때는 그 화면이 매번 새로
  // 마운트되며 소비했는데, 지금은 이 화면이 계속 떠 있으므로 마운트 1회가 아니라 focus될
  // 때마다(콜드/웜스타트 둘 다 포함) 확인해야 같은 효과를 낸다 — consumePendingInviteCode()
  // 자체가 1회성 소비라 이미 처리된 뒤엔 매번 호출해도 아무 일도 안 일어나 안전하다.
  const checkPendingInvite = useCallback(() => {
    consumePendingInviteCode().then((code) => {
      if (code) {
        setPendingInviteCode(code);
        setShowGroupSheet(true);
      }
    });
  }, []);

  useFocusEffect(useCallback(() => { checkPendingInvite(); }, [checkPendingInvite]));

  // 위 useFocusEffect만으로는 놓치는 경우가 있다 — 이미 (tabs)에 포커스가 가 있는 상태에서
  // 웜스타트 딥링크를 타면 _layout.tsx가 dismissAll() + replace('/(tabs)')로 이동해도 이미
  // 같은 화면이라 새 focus 이벤트가 안 생길 수 있다(daily-alarm이 별도 라우트였을 때는 항상
  // 새로 마운트되는 화면이라 이 문제 자체가 없었음). setPendingInviteCode 호출 시마다 올라가는
  // 카운터를 구독해서 포커스 여부와 무관하게 즉시 확인한다.
  const inviteCodeVersion = useInviteCodeVersion();
  useEffect(() => { checkPendingInvite(); }, [inviteCodeVersion, checkPendingInvite]);

  // 출발 알람(1차/2차) 알림 탭으로 들어온 경우 — 초대링크와 동일한 이유로 AsyncStorage에
  // 잠깐 보관된 값을 소비한다. dailyAlarmAutoEdit이 이미 "카드 화면 바로 열기" 용도로
  // 쓰이고 있어(위 "다가오는 일정" 카드 탭과 동일 메커니즘, DailyAlarmScreen.tsx의
  // autoEditKind 처리 참고) 새 상태를 만들지 않고 그대로 재사용한다. 출발 알람은 항상
  // 오늘 날짜 기준이라 todayStr 고정.
  const checkPendingCandidates = useCallback(() => {
    consumePendingCandidatesTarget().then((target) => {
      if (target) {
        setDailyAlarmDate(todayStr);
        setDailyAlarmAutoEdit({ kind: target.kind, id: target.id });
        setShowDailyAlarm(true);
      }
    });
  }, [todayStr]);

  useFocusEffect(useCallback(() => { checkPendingCandidates(); }, [checkPendingCandidates]));
  const pendingCandidatesVersion = usePendingCandidatesVersion();
  useEffect(() => { checkPendingCandidates(); }, [pendingCandidatesVersion, checkPendingCandidates]);

  // 하단바(개인/그룹/막차/설정) 버튼은 새 화면으로 이동하는 게 아니라 이 화면 위에 바텀시트를
  // 띄우는 것뿐이라 내비게이션 스택은 그대로다 — 그래서 시트가 열려있는 채로 뒤로가기를 누르면
  // (시트를 안 닫고) 곧장 종료 안내가 뜨는 게 비직관적이었다(2026-08-25 발견). 열린 시트가
  // 있으면 그 시트부터 닫고, 아무 시트도 없을 때만 종료 안내 로직(useDoubleBackToExit)을 탄다.
  // 가장 위에 겹쳐 뜨는 도착 대시보드(그룹 시트 위)부터 먼저 검사해야 한 번 누를 때마다 가장
  // 바깥 레이어부터 닫힌다. 날짜별 오버레이(showDailyAlarm)는 자기 내부 BackHandler가 나중에
  // 등록되어(LIFO) 먼저 처리되므로, 여기까지 이벤트가 넘어온다는 건 그 오버레이 내부에 열린
  // 하위 시트가 없다는 뜻 — 그때만 오버레이 자체를 닫는다.
  useDoubleBackToExit({
    onBackPressed: useCallback(() => {
      if (showArrivalSheet) { setShowArrivalSheet(false); return true; }
      if (showSettings) { setShowSettings(false); return true; }
      if (showPersonalSheet) { setShowPersonalSheet(false); return true; }
      if (showGroupSheet) { setShowGroupSheet(false); return true; }
      if (showLastTransitSheet) { setShowLastTransitSheet(false); return true; }
      if (showDailyAlarm) { setShowDailyAlarm(false); setDailyAlarmAutoEdit(null); return true; }
      return false;
    }, [showArrivalSheet, showSettings, showPersonalSheet, showGroupSheet, showLastTransitSheet, showDailyAlarm]),
  });

  const renderItem = useCallback(({ item }: { item: number }) => {
    const { year, month } = getYearMonthFromIndex(today.getFullYear(), today.getMonth() + 1, item);
    return (
      <CalendarMonth
        year={year}
        month={month}
        todayStr={todayStr}
        onDayPress={(date) => {
          // 오버레이 자체는 탭한 날짜를 initialDate prop으로 바로 받아서 정확한 날짜를
          // 보여준다(DailyAlarmScreen.tsx의 initialDate 주석 참고). 예전엔 router.push(진짜
          // 화면 전환)와 상태 갱신을 같은 틱에 실행하면 Fabric이 크래시했었는데(daily-alarm이
          // 별도 라우트였던 시절, "View already has a parent"), 지금은 라우트 전환 자체가 없는
          // 오버레이 방식이라 그 지연이 더 이상 필요 없다 — 실기기 확인 후 제거(2026-09-05).
          setDailyAlarmDate(date);
          setDailyAlarmAutoEdit(null);
          setShowDailyAlarm(true);
          setSelectedDate(date);
        }}
        containerHeight={containerHeight}
        events={events}
        alarmCounts={alarmCounts}
      />
    );
  }, [containerHeight, events, alarmCounts, todayStr]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View style={styles.monthNav}>
          <TouchableOpacity style={styles.monthNavBtn} onPress={goPrevMonth} hitSlop={8}>
            <Ionicons name="chevron-back" size={18} color={colors.foreground} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => router.push('/year-calendar')}>
            <Text style={styles.monthNavText}>{selectedYear}년 {selectedMonth}월</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.monthNavBtn} onPress={goNextMonth} hitSlop={8}>
            <Ionicons name="chevron-forward" size={18} color={colors.foreground} />
          </TouchableOpacity>
        </View>
        <View style={styles.headerRight}>
          <LocationPermissionWarningIcon />
          <TouchableOpacity style={styles.devToolBtn} onPress={() => router.push('/alarm-test' as any)}>
            <Feather name="tool" size={14} color={colors.mutedForeground} />
          </TouchableOpacity>
          <View style={styles.headerIconPill}>
            <TouchableOpacity style={styles.headerIconBtn} onPress={() => router.push('/home-address')}>
              <Feather name="home" size={18} color={colors.foreground} />
            </TouchableOpacity>
            <View style={styles.headerIconDivider} />
            <TouchableOpacity style={styles.headerIconBtn} onPress={() => router.push('/profile-settings')}>
              <Feather name="user" size={18} color={colors.foreground} />
            </TouchableOpacity>
          </View>
        </View>
      </View>

      <View style={styles.statRow}>
        <View style={styles.statCard}>
          <View style={styles.statLabelRow}>
            <View style={[styles.statDot, { backgroundColor: KIND_META.personal.color }]} />
            <Text style={styles.statLabel}>개인</Text>
          </View>
          <Text style={styles.statCount}>{monthStats.personal}<Text style={styles.statUnit}> 건</Text></Text>
        </View>
        <View style={styles.statCard}>
          <View style={styles.statLabelRow}>
            <View style={[styles.statDot, { backgroundColor: KIND_META.group.color }]} />
            <Text style={styles.statLabel}>그룹</Text>
          </View>
          <Text style={styles.statCount}>{monthStats.group}<Text style={styles.statUnit}> 건</Text></Text>
        </View>
        <View style={styles.statCard}>
          <View style={styles.statLabelRow}>
            <View style={[styles.statDot, { backgroundColor: KIND_META.lastTransit.color }]} />
            <Text style={styles.statLabel}>막차</Text>
          </View>
          <Text style={styles.statCount}>{monthStats.lastTransit}<Text style={styles.statUnit}> 건</Text></Text>
        </View>
      </View>

      <View style={styles.calendarArea} onLayout={onLayout}>
        {containerHeight > 0 && (
          <FlatList
            ref={flatListRef}
            data={months}
            keyExtractor={(item) => String(item)}
            pagingEnabled
            showsVerticalScrollIndicator={false}
            initialScrollIndex={Math.max(0, Math.min(TOTAL_MONTHS - 1, currentIndex))}
            getItemLayout={(_, index) => ({
              length: containerHeight,
              offset: containerHeight * index,
              index,
            })}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={MONTH_VIEWABILITY_CONFIG}
            renderItem={renderItem}
            initialNumToRender={3}
            maxToRenderPerBatch={3}
            windowSize={5}
            removeClippedSubviews
          />
        )}
      </View>

      <View style={styles.upcomingSection}>
        <Text style={styles.upcomingTitle}>다가오는 일정 <Text style={styles.upcomingTitleSub}>(7일 이내)</Text></Text>
        {upcoming.length === 0 ? (
          <Text style={styles.upcomingEmpty}>다가오는 일정이 없어요</Text>
        ) : (
          <ScrollView showsVerticalScrollIndicator={false}>
            {upcoming.map((u) => (
              <TouchableOpacity
                key={u.id}
                style={styles.upcomingCard}
                activeOpacity={0.7}
                onPress={() => {
                  // 전체 관리 리스트로 바로 점프하는 대신 날짜별 오버레이를 거쳐 수정 화면으로
                  // 이동한다 — 그 날의 다른 알람도 같이 보여주고, 카드 탭과 동일한 수정 시트
                  // 경로를 재사용해서 전체 관리 리스트가 잠깐 보였다 사라지는 깜빡임도 없앤다.
                  // 오버레이는 u.dateKey를 initialDate로 바로 받아 정확한 날짜를 보여준다
                  // (DailyAlarmScreen.tsx의 initialDate 주석 참고). 라우트 전환이 없는 오버레이
                  // 방식이라 selectedDate 갱신을 지연할 이유가 없다 — 실기기 확인 후 제거(2026-09-05).
                  setDailyAlarmDate(u.dateKey);
                  setDailyAlarmAutoEdit({ kind: u.kind, id: u.targetId });
                  setShowDailyAlarm(true);
                  setSelectedDate(u.dateKey);
                }}
              >
                <View style={[styles.upcomingIconChip, { backgroundColor: u.bg }]}>
                  <Feather name={KIND_META[u.kind].icon} size={17} color={u.color} />
                </View>
                <View style={styles.upcomingInfo}>
                  <Text style={styles.upcomingCardTitle} numberOfLines={1}>{u.title}</Text>
                  <Text style={styles.upcomingMeta}>{u.meta}</Text>
                </View>
                <View style={[styles.ddayBadge, { backgroundColor: u.bg }]}>
                  <Text style={[styles.ddayText, { color: u.color }]}>{u.dday}</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
      </View>

      <View style={styles.bottomBar}>
        <TouchableOpacity style={styles.todayBtn} onPress={goToToday} activeOpacity={0.7}>
          <Text style={styles.todayBtnNum}>{today.getDate()}</Text>
          <Text style={styles.todayBtnLabel}>오늘</Text>
        </TouchableOpacity>
        <View style={styles.rightBtns}>
          {/* 개인/막차/그룹 — 아이콘·색상은 KIND_META(alarmTypeMeta.ts) 하나만 참조 */}
          <TouchableOpacity style={styles.rightBtn} onPress={() => setShowPersonalSheet(true)} activeOpacity={0.7}>
            <Feather name={KIND_META.personal.icon} size={24} color={KIND_META.personal.color} />
            <Text style={[styles.rightBtnLabel, { color: KIND_META.personal.color }]}>{KIND_META.personal.label}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.rightBtn} onPress={() => setShowGroupSheet(true)} activeOpacity={0.7}>
            <Feather name={KIND_META.group.icon} size={24} color={KIND_META.group.color} />
            <Text style={[styles.rightBtnLabel, { color: KIND_META.group.color }]}>{KIND_META.group.label}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.rightBtn} onPress={() => setShowLastTransitSheet(true)} activeOpacity={0.7}>
            <Feather name={KIND_META.lastTransit.icon} size={24} color={KIND_META.lastTransit.color} />
            <Text style={[styles.rightBtnLabel, { color: KIND_META.lastTransit.color }]}>{KIND_META.lastTransit.label}</Text>
          </TouchableOpacity>
          {/* 설정 */}
          <TouchableOpacity style={styles.rightBtn} onPress={() => setShowSettings(true)} activeOpacity={0.7}>
            <Feather name="settings" size={24} color={colors.mutedForeground} />
            <Text style={styles.rightBtnLabel}>설정</Text>
          </TouchableOpacity>
        </View>
      </View>

      {showSettings && (
        <AlarmSettingsSheet
          onClose={() => setShowSettings(false)}
          onSave={() => {}}
        />
      )}
      {showPersonalSheet && (
        <PersonalAllAlarmSheet
          onClose={() => setShowPersonalSheet(false)}
        />
      )}
      {showGroupSheet && (
        <GroupAllAlarmSheet
          onClose={() => setShowGroupSheet(false)}
          onArrivalPress={(alarm) => {
            setSelectedGroupAlarm(alarm);
            setShowArrivalSheet(true);
          }}
          initialInviteCode={pendingInviteCode ?? undefined}
          onInviteCodeConsumed={() => setPendingInviteCode(null)}
        />
      )}
      {showLastTransitSheet && (
        <LastTransitAllAlarmSheet
          onClose={() => setShowLastTransitSheet(false)}
        />
      )}
      {showArrivalSheet && selectedGroupAlarm?.appointmentId && (
        <ArrivalDashboardSheet
          onClose={() => setShowArrivalSheet(false)}
          appointmentId={selectedGroupAlarm.appointmentId}
        />
      )}
      {showDailyAlarm && (
        <DailyAlarmOverlay
          onClose={() => { setShowDailyAlarm(false); setDailyAlarmAutoEdit(null); }}
          initialDate={dailyAlarmDate}
          autoEditKind={dailyAlarmAutoEdit?.kind}
          autoEditId={dailyAlarmAutoEdit?.id}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.card },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  monthNav: { flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: colors.input, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 20 },
  monthNavBtn: { padding: 6 },
  monthNavText: { fontSize: 16, fontWeight: '700', color: colors.foreground, paddingHorizontal: 4 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  devToolBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.input, alignItems: 'center', justifyContent: 'center' },
  headerIconPill: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.input, borderRadius: 20, overflow: 'hidden' },
  headerIconBtn: { paddingHorizontal: 10, paddingVertical: 8 },
  headerIconDivider: { width: StyleSheet.hairlineWidth, height: 20, backgroundColor: colors.muted },
  calendarArea: { height: 380 },
  statRow: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12 },
  statCard: { flex: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 10, justifyContent: 'space-between', backgroundColor: colors.input },
  statLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statDot: { width: 7, height: 7, borderRadius: 4 },
  statLabel: { fontSize: 12, fontWeight: '600' },
  statCount: { fontSize: 19, fontWeight: '800', marginTop: 4 },
  statUnit: { fontSize: 12, fontWeight: '500' },
  weekdayRow: { flexDirection: 'row', paddingHorizontal: 4, alignItems: 'center' },
  weekdayText: { textAlign: 'center', fontSize: 12, fontWeight: '500', color: colors.mutedForeground },
  sundayText: { color: colors.destructive },
  saturdayText: { color: colors.personal },
  weekRow: { flexDirection: 'row' },
  weekBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  dayCell: { paddingTop: 4, alignItems: 'center' },
  dayNumWrap: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 2, position: 'relative' },
  todayCircle: { backgroundColor: colors.primary },
  pressedOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 16, backgroundColor: colors.inverseSurface },
  dayNum: { fontSize: 16, fontWeight: '400', color: colors.foreground },
  todayText: { color: colors.foreground, fontWeight: '700' },
  pressedText: { color: colors.inverseText, fontWeight: '700' },
  otherMonthDay: { color: colors.muted },
  eventBadge: { flexDirection: 'row', alignItems: 'center', borderRadius: 4, paddingHorizontal: 4, paddingVertical: 1, marginTop: 1, gap: 3 },
  eventDot: { width: 6, height: 6, borderRadius: 3 },
  eventLabel: { fontSize: 9, fontWeight: '500', flexShrink: 1 },
  upcomingSection: { flex: 1, paddingHorizontal: 20, paddingTop: 4 },
  upcomingTitle: { fontSize: 15, fontWeight: '700', color: colors.foreground, marginBottom: 10 },
  upcomingTitleSub: { fontSize: 12, fontWeight: '500', color: colors.mutedForeground },
  upcomingEmpty: { fontSize: 13, color: colors.mutedForeground, paddingVertical: 8 },
  upcomingCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: colors.card, borderRadius: 16, padding: 12, marginBottom: 10,
    shadowColor: colors.foreground, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.08, shadowRadius: 6, elevation: 2,
  },
  upcomingIconChip: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  upcomingInfo: { flex: 1, minWidth: 0, gap: 2 },
  upcomingCardTitle: { fontSize: 14, fontWeight: '600', color: colors.foreground },
  upcomingMeta: { fontSize: 12, color: colors.mutedForeground },
  ddayBadge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4 },
  ddayText: { fontSize: 11, fontWeight: '700' },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'ios' ? 28 : 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  todayBtn: { alignItems: 'center', justifyContent: 'center', minWidth: 44 },
  todayBtnNum: { fontSize: 20, fontWeight: '300', color: colors.destructive, lineHeight: 24 },
  todayBtnLabel: { fontSize: 11, color: colors.destructive, fontWeight: '500' },
  rightBtns: { flex: 1, flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center' },
  rightBtn: { alignItems: 'center', gap: 4 },
  rightBtnLabel: { fontSize: 10, fontWeight: '600', color: colors.mutedForeground },
  dotRow: { flexDirection: 'row', gap: 3, marginTop: 3, height: 5 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
});