import { mergeServerAlarm } from '../groupAlarmDraft';

const server = {
  date: '2026-12-01', ampm: '오전', hour: '9', minute: '00',
  destName: '강남역', destAddress: '서울 강남구', destLat: 37.49, destLng: 127.02,
  transport: 'car', members: ['방장', '나'],
};

describe('mergeServerAlarm', () => {
  it('손대지 않았으면 서버 값을 그대로 쓴다', () => {
    const latest = { ...server, hour: '10', members: ['방장', '나', '새 참가자'] };

    expect(mergeServerAlarm(server, server, latest)).toEqual(latest);
  });

  it('저장 전 입력은 남기고 참가자 목록은 갱신한다', () => {
    const draft = { ...server, minute: '30', transport: 'public' };
    const latest = { ...server, members: ['방장', '나', '새 참가자'] };

    expect(mergeServerAlarm(draft, server, latest)).toEqual({ ...latest, minute: '30', transport: 'public' });
  });

  it('시각과 목적지는 묶음째 사용자 값이 이긴다', () => {
    const draft = { ...server, minute: '30', destName: '서울역', destAddress: '서울 중구', destLat: 37.55, destLng: 126.97 };
    const latest = { ...server, hour: '11', destName: '잠실역', destLat: 37.51, destLng: 127.1 };

    expect(mergeServerAlarm(draft, server, latest)).toEqual(draft);
  });

  it('손대지 않은 항목은 방장이 바꾼 값을 따른다', () => {
    const draft = { ...server, transport: 'public' };
    const latest = { ...server, date: '2026-12-02', hour: '11', destName: '잠실역' };

    expect(mergeServerAlarm(draft, server, latest)).toEqual({ ...latest, transport: 'public' });
  });
});
