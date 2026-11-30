import { getAlarmTimeDisplay, getNoCandidatesKind, nextDayDawnLabel } from '../alarmTimeDisplay';

const NOW = new Date(2030, 0, 15, 11, 0);

describe('getNoCandidatesKind', () => {
  it('지난 날짜는 상태와 무관하게 완료로 본다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-14', myStatus: 'READY', now: NOW })).toBe('finished');
    expect(getNoCandidatesKind({ displayDate: '2030-01-14', myStatus: 'SCHEDULED', now: NOW })).toBe('finished');
  });

  it('오늘이어도 ARRIVED면 완료다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'ARRIVED', now: NOW })).toBe('finished');
  });

  it('날짜 없이 열어도 ARRIVED면 완료다', () => {
    expect(getNoCandidatesKind({ myStatus: 'ARRIVED', now: NOW })).toBe('finished');
  });

  it('진행 중 상태는 날짜가 내일이어도 대기다 — 자정을 넘긴 목표 시각', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-16', myStatus: 'READY', now: NOW })).toBe('waiting');
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'DEPARTING', now: NOW })).toBe('waiting');
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'MOVING', now: NOW })).toBe('waiting');
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'NEARDEST', now: NOW })).toBe('waiting');
  });

  it('SCHEDULED이거나 미래 날짜면 아직 계산 전이다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'SCHEDULED', now: NOW })).toBe('scheduled');
    expect(getNoCandidatesKind({ displayDate: '2030-01-20', myStatus: 'SCHEDULED', now: NOW })).toBe('scheduled');
    expect(getNoCandidatesKind({ displayDate: '2030-01-20', now: NOW })).toBe('scheduled');
  });

  it('상태도 날짜도 모르면 대기로 둔다', () => {
    expect(getNoCandidatesKind({ now: NOW })).toBe('waiting');
  });
});

describe('getAlarmTimeDisplay — 자정~05시의 막차(서비스데이 기준)', () => {
  // 2030-01-15는 화요일, 서비스데이는 아직 월요일(01-14)
  const DAWN = new Date(2030, 0, 15, 0, 30);
  const base = {
    targetAmpm: '오전',
    targetHour: '12',
    targetMinute: '59',
    targetTime: '2030-01-15T00:59:34',
    departureAlarmTime: '2030-01-15T00:28:00',
    isLastMode: true,
    now: DAWN,
  };

  it('전날 밤 회차가 이동 중이면 반복 규칙이어도 이동 중으로 보인다', () => {
    const display = getAlarmTimeDisplay({ ...base, displayDate: '2030-01-14', myStatus: 'MOVING', isRepeating: true });
    expect(display.state).toBe('moving');
  });

  it('1회성 막차도 전날 밤 날짜로 고른 알람이 이동 중이면 이동 중으로 보인다', () => {
    const display = getAlarmTimeDisplay({ ...base, displayDate: '2030-01-14', myStatus: 'MOVING', isRepeating: false });
    expect(display.state).toBe('moving');
  });

  it('오늘 밤 회차(서비스데이 화요일)는 서비스데이 월요일 기준으로 D-1이다', () => {
    const display = getAlarmTimeDisplay({ ...base, displayDate: '2030-01-15', myStatus: 'SCHEDULED', isRepeating: true, hasTargetTime: false, targetTime: null, departureAlarmTime: null });
    expect(display).toMatchObject({ state: 'future', heroText: 'D-1' });
  });

  it('다음 울림이 며칠 뒤면 D-n은 서비스데이 기준으로 센다', () => {
    const display = getAlarmTimeDisplay({ ...base, displayDate: '2030-01-21', myStatus: 'SCHEDULED', isRepeating: true, hasTargetTime: false, targetTime: null, departureAlarmTime: null });
    expect(display).toMatchObject({ state: 'future', heroText: 'D-7' });
  });

  it('05시 이후에는 달력 기준과 같아 전날 날짜는 도착 완료다', () => {
    const display = getAlarmTimeDisplay({ ...base, now: new Date(2030, 0, 15, 11, 0), displayDate: '2030-01-14', myStatus: 'ARRIVED', isRepeating: false });
    expect(display.state).toBe('arrived');
  });

  it('개인 알람은 자정~05시에도 달력 날짜 기준을 유지한다', () => {
    const display = getAlarmTimeDisplay({ ...base, isLastMode: false, displayDate: '2030-01-14', myStatus: 'ARRIVED', isRepeating: false });
    expect(display.state).toBe('arrived');
  });
});

describe('getNoCandidatesKind — 자정~05시의 막차(서비스데이 기준)', () => {
  // 2030-01-15는 화요일, 서비스데이는 아직 월요일(01-14)
  const DAWN = new Date(2030, 0, 15, 0, 30);

  it('전날 밤 회차가 이동 중이면 지난 날짜여도 끝난 게 아니라 대기다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-14', myStatus: 'MOVING', isLastMode: true, now: DAWN })).toBe('waiting');
  });

  it('개인 알람은 같은 시각에 달력 기준이라 지난 날짜는 완료다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-14', myStatus: 'MOVING', now: DAWN })).toBe('finished');
  });

  it('오늘 밤 회차는 아직 계산 전이다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-15', myStatus: 'SCHEDULED', isLastMode: true, now: DAWN })).toBe('scheduled');
  });

  it('05시 이후에는 달력 기준과 같다', () => {
    expect(getNoCandidatesKind({ displayDate: '2030-01-14', myStatus: 'SCHEDULED', isLastMode: true, now: NOW })).toBe('finished');
  });
});

describe('자정을 넘긴 막차 문구', () => {
  it('새벽 0시대는 00으로 쓴다', () => {
    expect(nextDayDawnLabel('2030-01-16T00:59:34')).toBe('다음날 새벽 00:59');
  });
});
