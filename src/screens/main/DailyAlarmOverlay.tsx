import ArrivalDashboardSheet from '@/src/screens/alarmManage/ArrivalDashboardSheet';
import GroupAlarmSheet from '@/src/screens/alarmManage/GroupAlarmSheet';
import LastTransitAlarmSheet from '@/src/screens/alarmManage/LastTransitAlarmSheet';
import PersonalAlarmSheet from '@/src/screens/alarmManage/PersonalAlarmSheet';
import DailyAlarmScreen from '@/src/screens/main/DailyAlarmScreen';
import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Platform } from 'react-native';

type PersonalLastTransitSheetState = { mode: 'add' | 'edit'; id?: number; alarm?: any } | null;
type GroupSheetState = { mode: 'create' | 'edit'; id?: number; alarm?: any } | null;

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
}

export default function DailyAlarmOverlay({ onClose, initialDate, autoEditKind, autoEditId }: Props) {
  const [personalSheet, setPersonalSheet] = useState<PersonalLastTransitSheetState>(null);
  const [groupSheet, setGroupSheet] = useState<GroupSheetState>(null);
  const [lastTransitSheet, setLastTransitSheet] = useState<PersonalLastTransitSheetState>(null);
  const [showArrivalSheet, setShowArrivalSheet] = useState(false);
  const [selectedGroupAlarm, setSelectedGroupAlarm] = useState<any>(null);

  // 알람 생성(+)/카드 탭으로 여는 시트들은 새 화면(라우트)이 아니라 이 오버레이 위에 얹는
  // 오버레이라 내비게이션 스택은 그대로다 — 그래서 시트가 열린 채로 뒤로가기(스와이프 포함)를
  // 하면 시트만 닫혀야 하는데 이 오버레이 자체가 통째로 닫혀버렸다(MainCalendarScreen 하단바
  // 시트에서 2026-08-25에 먼저 발견·수정된 것과 동일한 유형의 문제, 2026-08-26). 열린 시트가
  // 있으면 그것부터 닫고 이번 뒤로가기는 소비하며, 아무 시트도 없을 때는 이 리스너가 나중에
  // 등록돼(LIFO) 먼저 검사되므로 소비하지 않고 그대로 흘려보내 MainCalendarScreen 쪽 체인이
  // (뒤로가기로) 오버레이 자체를 닫게 둔다. 가장 위에 겹쳐 뜨는 도착 대시보드부터 먼저 검사한다.
  // 후보 알림 카드(candidates) 뷰는 DailyAlarmScreen 내부 view 전환으로 옮겨서(2026-09-05,
  // 이중 바텀시트 방지) 여기서는 더 이상 관리하지 않는다 — 그쪽 자체 BackHandler가 처리한다.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showArrivalSheet) { setShowArrivalSheet(false); return true; }
      if (lastTransitSheet) { setLastTransitSheet(null); return true; }
      if (groupSheet) { setGroupSheet(null); return true; }
      if (personalSheet) { setPersonalSheet(null); return true; }
      return false;
    });
    return () => sub.remove();
  }, [showArrivalSheet, lastTransitSheet, groupSheet, personalSheet]);

  return (
    <>
      <DailyAlarmScreen
        onClose={onClose}
        initialDate={initialDate}
        autoEditKind={autoEditKind}
        autoEditId={autoEditId}
        onPersonalAdd={() => setPersonalSheet({ mode: 'add' })}
        onPersonalEdit={(journeyId, alarm) => setPersonalSheet({ mode: 'edit', id: journeyId, alarm })}
        onGroupAdd={() => setGroupSheet({ mode: 'create' })}
        onGroupEdit={(appointmentId, alarm) => setGroupSheet({ mode: 'edit', id: appointmentId, alarm })}
        onLastTransitAdd={() => setLastTransitSheet({ mode: 'add' })}
        onLastTransitEdit={(journeyId, alarm) => setLastTransitSheet({ mode: 'edit', id: journeyId, alarm })}
        onArrivalPress={(appointmentId) => {
          setSelectedGroupAlarm({ appointmentId });
          setShowArrivalSheet(true);
        }}
      />
      {personalSheet && (
        <PersonalAlarmSheet
          onClose={() => setPersonalSheet(null)}
          initialMode={personalSheet.mode}
          editJourneyId={personalSheet.id}
          initialAlarm={personalSheet.alarm}
        />
      )}
      {groupSheet && (
        <GroupAlarmSheet
          onClose={() => setGroupSheet(null)}
          initialMode={groupSheet.mode}
          editAppointmentId={groupSheet.id}
          initialAlarm={groupSheet.alarm}
        />
      )}
      {showArrivalSheet && selectedGroupAlarm?.appointmentId != null && (
        <ArrivalDashboardSheet
          onClose={() => setShowArrivalSheet(false)}
          appointmentId={selectedGroupAlarm.appointmentId}
        />
      )}
      {lastTransitSheet && (
        <LastTransitAlarmSheet
          onClose={() => setLastTransitSheet(null)}
          initialMode={lastTransitSheet.mode}
          editJourneyId={lastTransitSheet.id}
          initialAlarm={lastTransitSheet.alarm}
        />
      )}
    </>
  );
}
