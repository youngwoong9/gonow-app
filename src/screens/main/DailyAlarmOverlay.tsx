import ArrivalDashboardSheet from '@/src/screens/alarmManage/ArrivalDashboardSheet';
import DailyAlarmScreen from '@/src/screens/main/DailyAlarmScreen';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { BackHandler } from 'react-native';

interface Props {
  onClose: () => void;
  // 이 오버레이가 보여줄 날짜 — MainCalendarScreen이 탭 시점에 동기적으로 아는 값을 그대로
  // 넘긴다(DailyAlarmScreen.tsx의 initialDate 주석 참고 — store의 selectedDate 갱신이 지연돼
  // 있어서 그 값을 직접 쓰면 첫 프레임에 잠깐 이전 날짜가 보이는 깜빡임이 있었다).
  initialDate: string;
  // "다가오는 일정" 카드 탭으로 진입한 경우(MainCalendarScreen) — 날짜별 리스트가 로드되면
  // 해당 알람의 수정 화면까지 자동으로 이어서 연다.
  autoEditKind?: 'personal' | 'group' | 'lastTransit';
  autoEditId?: number;
  autoOpenJourney?: { journeyId?: number } | null;
}

export default function DailyAlarmOverlay({ onClose, initialDate, autoEditKind, autoEditId, autoOpenJourney }: Props) {
  const router = useRouter();
  const [showArrivalSheet, setShowArrivalSheet] = useState(false);
  const [selectedGroupAlarm, setSelectedGroupAlarm] = useState<any>(null);

  // 개인/그룹/막차 알람 생성/수정은 전체 화면 라우트로 분리돼 있어(WheelPicker가
  // BottomSheetScrollView 안에서 스와이프를 못 받던 문제의 근본 해결 — PersonalAlarmEditScreen.tsx
  // 상단 주석 참고) 더 이상 이 오버레이가 관리하지 않는다. 가장 위에 겹쳐 뜨는 도착
  // 대시보드만 이 오버레이에 남아있어 그것만 검사한다.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showArrivalSheet) { setShowArrivalSheet(false); return true; }
      return false;
    });
    return () => sub.remove();
  }, [showArrivalSheet]);

  return (
    <>
      <DailyAlarmScreen
        onClose={onClose}
        initialDate={initialDate}
        autoEditKind={autoEditKind}
        autoEditId={autoEditId}
        autoOpenJourney={autoOpenJourney}
        onPersonalAdd={() => router.push({ pathname: '/personal-alarm-edit', params: { mode: 'add' } })}
        onPersonalEdit={(definitionId, alarm) => router.push({ pathname: '/personal-alarm-edit', params: { mode: 'edit', definitionId: String(definitionId), journeyId: alarm?.journeyId != null ? String(alarm.journeyId) : undefined, place: alarm?.place, ampm: alarm?.ampm, time: alarm?.time, transport: alarm?.transport } })}
        onGroupAdd={() => router.push({ pathname: '/group-alarm-edit', params: {} })}
        onGroupEdit={(appointmentId, alarm) => router.push({ pathname: '/group-alarm-edit', params: { appointmentId: String(appointmentId), place: alarm?.place, ampm: alarm?.ampm, time: alarm?.time, transport: alarm?.transport } })}
        onLastTransitAdd={() => router.push({ pathname: '/last-transit-alarm-edit', params: { mode: 'add' } })}
        onLastTransitEdit={(definitionId, alarm) => router.push({ pathname: '/last-transit-alarm-edit', params: { mode: 'edit', definitionId: String(definitionId), journeyId: alarm?.journeyId != null ? String(alarm.journeyId) : undefined, place: alarm?.place } })}
        onArrivalPress={(appointmentId) => {
          setSelectedGroupAlarm({ appointmentId });
          setShowArrivalSheet(true);
        }}
      />
      {showArrivalSheet && selectedGroupAlarm?.appointmentId != null && (
        <ArrivalDashboardSheet
          onClose={() => setShowArrivalSheet(false)}
          appointmentId={selectedGroupAlarm.appointmentId}
        />
      )}
    </>
  );
}
