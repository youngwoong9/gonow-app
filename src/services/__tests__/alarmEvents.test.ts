import { emitAlarmLocationUpdate, forgetAlarmState, syncAlarmListWithServer } from '@/src/services/alarmEvents';
import { useCalendarStore } from '@/src/store/calendarStore';

const version = () => useCalendarStore.getState().alarmVersion;
const ready = { journeyId: 1, status: 'READY', departureAlarmTime: '2026-11-30T09:00:00' };

describe('알람 상태 신호의 목록 갱신', () => {
  beforeEach(() => ['j_1', 'a_1'].forEach(forgetAlarmState));

  it('같은 상태가 반복되면 한 번만 갱신한다', () => {
    const before = version();

    emitAlarmLocationUpdate(ready);
    emitAlarmLocationUpdate(ready);

    expect(version()).toBe(before + 1);
  });

  it('상태나 출발 알람 시각이 바뀌면 갱신한다', () => {
    emitAlarmLocationUpdate(ready);
    const before = version();

    emitAlarmLocationUpdate({ ...ready, departureAlarmTime: '2026-11-30T09:10:00' });
    emitAlarmLocationUpdate({ ...ready, status: 'DEPARTING', departureAlarmTime: '2026-11-30T09:10:00' });

    expect(version()).toBe(before + 2);
  });

  it('도착은 출발 알람 시각이 달라도 같은 상태다', () => {
    emitAlarmLocationUpdate({ ...ready, status: 'ARRIVED' });
    const before = version();

    emitAlarmLocationUpdate({ ...ready, status: 'ARRIVED', departureAlarmTime: null });

    expect(version()).toBe(before);
  });

  it('같은 번호의 개인 회차와 약속은 따로 기억한다', () => {
    emitAlarmLocationUpdate(ready);
    const before = version();

    emitAlarmLocationUpdate({ appointmentId: 1, status: 'READY', departureAlarmTime: ready.departureAlarmTime });

    expect(version()).toBe(before + 1);
  });

  it('상태를 잊으면 같은 값도 다시 갱신한다', () => {
    emitAlarmLocationUpdate(ready);
    const before = version();

    forgetAlarmState('j_1');
    emitAlarmLocationUpdate(ready);

    expect(version()).toBe(before + 1);
  });
});

// 지난 조회 결과를 모듈이 기억하므로 순서대로 이어지는 한 흐름으로 검증한다
describe('서버 목록 비교에 따른 화면 갱신', () => {
  const list = [{ appointment_id: 1 }, { appointment_id: 2 }];

  it('처음과 변화가 없을 때는 갱신하지 않고, 목록이 달라지면 갱신한다', () => {
    const before = version();

    expect(syncAlarmListWithServer(list)).toBe(false);
    expect(syncAlarmListWithServer(list)).toBe(false);
    expect(version()).toBe(before);

    expect(syncAlarmListWithServer([list[0]])).toBe(true);
    expect(version()).toBe(before + 1);
    expect(syncAlarmListWithServer([list[0]])).toBe(false);
  });

  it('그사이 화면이 다시 읽었으면 서버 목록이 같아 보여도 한 번 갱신한다', () => {
    syncAlarmListWithServer(list);
    // 앱에서 약속에 참여한 뒤, 삭제 푸시를 놓쳐 서버 목록이 원래대로 돌아온 경우
    useCalendarStore.getState().bumpAlarmVersion();
    const before = version();

    expect(syncAlarmListWithServer(list)).toBe(true);
    expect(version()).toBe(before + 1);
    expect(syncAlarmListWithServer(list)).toBe(false);
  });
});
