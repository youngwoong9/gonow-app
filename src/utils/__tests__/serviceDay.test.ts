import { isServiceDayRolloverEvent, serviceDayOf } from '../serviceDay';

describe('isServiceDayRolloverEvent', () => {
  it('서버가 보내는 service_day_rollover와 태그 없는 메시지를 받는다', () => {
    expect(isServiceDayRolloverEvent('service_day_rollover')).toBe(true);
    expect(isServiceDayRolloverEvent(undefined)).toBe(true);
  });

  it('다른 이벤트는 받지 않는다', () => {
    expect(isServiceDayRolloverEvent('auto_arrived')).toBe(false);
    expect(isServiceDayRolloverEvent('departing_transition')).toBe(false);
  });
});

describe('serviceDayOf', () => {
  it('자정~05시 이전은 전날이다', () => {
    expect(serviceDayOf(new Date(2030, 0, 15, 0, 0)).getDate()).toBe(14);
    expect(serviceDayOf(new Date(2030, 0, 15, 4, 59)).getDate()).toBe(14);
  });

  it('05시 정각부터는 그 날이다', () => {
    expect(serviceDayOf(new Date(2030, 0, 15, 5, 0)).getDate()).toBe(15);
    expect(serviceDayOf(new Date(2030, 0, 15, 23, 59)).getDate()).toBe(15);
  });

  it('달 경계를 넘어도 전날로 계산한다', () => {
    const day = serviceDayOf(new Date(2030, 1, 1, 2, 0));
    expect([day.getMonth(), day.getDate()]).toEqual([0, 31]);
  });

  it('돌려주는 값은 날짜(자정)만 담는다', () => {
    const day = serviceDayOf(new Date(2030, 0, 15, 11, 45));
    expect([day.getHours(), day.getMinutes()]).toEqual([0, 0]);
  });
});
