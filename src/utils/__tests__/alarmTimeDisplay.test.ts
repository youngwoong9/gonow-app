import { getNoCandidatesKind } from '../alarmTimeDisplay';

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
