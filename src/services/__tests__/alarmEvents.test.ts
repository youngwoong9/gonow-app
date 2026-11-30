import { emitAlarmLocationUpdate, forgetAlarmState } from '@/src/services/alarmEvents';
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
