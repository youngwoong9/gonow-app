import { handlePushEvent } from '../pushEvents';

const mockCalls: string[] = [];
const record = (name: string) => jest.fn(async (...args: unknown[]) => { mockCalls.push([name, ...args.slice(0, 1)].join(' ')); });

const mockTask = {
  abandonTracking: record('abandon'),
  releaseTracking: record('release'),
  addActiveId: jest.fn(async (_journeyId?: number, _appointmentId?: number) => {}),
  completeArrivalsFromPush: jest.fn(async (_data: unknown) => {}),
  getAlarmNavInfo: jest.fn(async (_key: string) => ({ destLat: 37.5, destLng: 127 })),
  pollOnceNow: record('poll'),
  resetPollingState: record('reset'),
  saveAlarmNavInfo: jest.fn(async (_key: string, _nav: unknown) => {}),
  startGpsPolling: jest.fn(async () => {}),
};
let mockStale = false;
const mockRunner = {
  start: jest.fn(async (_target: unknown) => {}),
  isRunning: jest.fn((_journeyId?: number, _appointmentId?: number) => false),
  pollNow: jest.fn(),
};
const mockXhr = jest.fn(async (_method: string, path: string): Promise<any> => ({ data: mockDetails[path] }));
const mockStatus = { bumpParticipants: jest.fn() };
const mockGone = jest.fn();
const mockBumpList = jest.fn();
const mockAnchor = jest.fn(async (_key: string): Promise<{ latitude: number; longitude: number } | null> => null);
const mockEnterDeparting = jest.fn(async (..._args: unknown[]) => {});
let mockDetails: Record<string, unknown> = {};

// factory는 위 const들이 초기화되기 전에 실행되므로 호출 시점에 mockTask를 읽는다
jest.mock('@/src/tasks/backgroundLocationTask', () => {
  const forward = (name: string) => (...args: unknown[]) => (mockTask as any)[name](...args);
  const names = ['abandonTracking', 'releaseTracking', 'addActiveId', 'completeArrivalsFromPush', 'getAlarmNavInfo',
    'pollOnceNow', 'resetPollingState', 'saveAlarmNavInfo', 'startGpsPolling'];
  return {
    ...Object.fromEntries(names.map((name) => [name, forward(name)])),
    captureTrackingSession: () => () => mockStale,
  };
});
jest.mock('@/src/tasks/readyGeofenceTask', () => ({
  getReadyAnchor: (key: string) => mockAnchor(key),
  exitReadyGeofenceMode: jest.fn(async () => {}),
}));
jest.mock('@/src/tasks/departingGeofenceTask', () => ({ enterDepartingGeofenceMode: (...args: unknown[]) => mockEnterDeparting(...args) }));
jest.mock('@/src/services/alarmService', () => ({
  alarmService: {
    start: (target: unknown) => mockRunner.start(target),
    isRunning: (j?: number, a?: number) => mockRunner.isRunning(j, a),
    pollNow: (...args: unknown[]) => mockRunner.pollNow(...args),
  },
}));
jest.mock('@/src/services/alarmEvents', () => ({ emitAppointmentGone: (...args: unknown[]) => mockGone(...args) }));
jest.mock('@/src/api/client', () => ({
  callWithAuth: (call: (token: string) => unknown) => call('token'),
  xhrJson: (method: string, path: string) => mockXhr(method, path),
  verifySessionOnRevokeSignal: jest.fn(async () => {}),
}));
jest.mock('@/src/store/authStore', () => ({ useAuthStore: { getState: () => ({ memberId: 2 }) }, loadSession: jest.fn() }));
jest.mock('@/src/store/appointmentStatusStore', () => ({ useAppointmentStatusStore: { getState: () => mockStatus } }));
jest.mock('@/src/store/calendarStore', () => ({ useCalendarStore: { getState: () => ({ bumpAlarmVersion: mockBumpList }) } }));
jest.mock('@/src/utils/kakaoMapDeeplink', () => ({ toTransportMode: (driving: boolean) => (driving ? 'CAR' : 'PUBLICTRANSIT') }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));

const appointment = {
  dest_name: '강남역', dest_lat: 37.49, dest_lng: 127.02,
  participants: [{ member_id: 1, transport_type: 'TRANSIT' }, { member_id: 2, transport_type: 'DRIVING' }],
};
const journey = (isActive: boolean) => ({
  is_active: isActive, dest_name: '회사', dest_lat: 37.5, dest_lng: 127, transport_type: 'DRIVING',
  journey_type: 'PERSONAL', definition_id: 5, repeat_days: 3,
});
const hostEdit = { appointment_id: '7', participant_status: 'READY' };

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls.length = 0;
  mockStale = false;
  mockDetails = { '/api/appointments/7': appointment, '/api/journeys/1': journey(true), '/api/journeys/2': journey(false) };
});

describe('동기화 이벤트 구분', () => {
  it.each([true, false])('보여줄 알림은 처리하지 않는다(포그라운드:%s)', async (inForeground) => {
    await expect(handlePushEvent({ channel_id: 'arrival', appointment_id: '7' }, inForeground)).resolves.toBe(false);
  });

  it('처리 중 오류가 나도 던지지 않는다', async () => {
    mockTask.abandonTracking.mockRejectedValueOnce(new Error('boom'));

    await expect(handlePushEvent({ appointment_id: '7', sync_event: 'appointment_deleted' }, false)).resolves.toBe(true);
  });
});

describe('방장의 약속 수정', () => {
  it('포그라운드는 옛 추적을 풀고 새 목적지와 내 이동수단으로 러너를 시작한다', async () => {
    await handlePushEvent(hostEdit, true);

    expect(mockCalls).toEqual(['release a_7']);
    expect(mockRunner.start).toHaveBeenCalledWith({
      alarmType: 'group', appointmentId: 7, destination: '강남역', destLat: 37.49, destLng: 127.02, transportMode: 'CAR',
    });
    expect(mockStatus.bumpParticipants).toHaveBeenCalledWith(7);
    expect(mockBumpList).toHaveBeenCalled();
  });

  it('백그라운드는 러너 없이 nav info를 바꾸고 폴링을 이어 간다', async () => {
    await handlePushEvent(hostEdit, false);

    expect(mockRunner.start).not.toHaveBeenCalled();
    expect(mockTask.saveAlarmNavInfo).toHaveBeenCalledWith('a_7', expect.objectContaining({ destination: '강남역', transportMode: 'CAR' }));
    expect(mockTask.addActiveId).toHaveBeenCalledWith(undefined, 7);
    expect(mockTask.startGpsPolling).toHaveBeenCalled();
    expect(mockCalls).toEqual(['release a_7', 'reset a_7', 'poll a_7']);
  });

  it('새 일정 조회에 실패하면 남은 nav info로 폴링만 이어 간다', async () => {
    mockXhr.mockRejectedValueOnce(new Error('network'));

    await handlePushEvent(hostEdit, true);

    expect(mockRunner.start).not.toHaveBeenCalled();
    expect(mockTask.saveAlarmNavInfo).not.toHaveBeenCalled();
    expect(mockTask.addActiveId).toHaveBeenCalledWith(undefined, 7);
  });

  it('조회하는 동안 알람이 지워졌으면 되살리지 않는다', async () => {
    mockStale = true;

    await handlePushEvent(hostEdit, false);

    expect(mockTask.addActiveId).not.toHaveBeenCalled();
    expect(mockRunner.start).not.toHaveBeenCalled();
  });

  it('SCHEDULED로 돌아가면 추적을 버린다', async () => {
    await handlePushEvent({ appointment_id: '7', participant_status: 'SCHEDULED' }, false);

    expect(mockCalls).toEqual(['abandon a_7']);
    expect(mockTask.addActiveId).not.toHaveBeenCalled();
  });
});

describe('약속 삭제·추방', () => {
  it.each([true, false])('추적을 버리고 열린 화면에 알린다(포그라운드:%s)', async (inForeground) => {
    await handlePushEvent({ appointment_id: '7', sync_event: 'appointment_deleted' }, inForeground);
    await handlePushEvent({ appointment_id: '8', sync_event: 'removed_from_appointment' }, inForeground);

    expect(mockCalls).toEqual(['abandon a_7', 'abandon a_8']);
    expect(mockGone.mock.calls).toEqual([[7, 'deleted'], [8, 'removed']]);
  });
});

describe('서비스데이 경계', () => {
  const rollover = { sync_event: 'service_day_rollover', journey_ids: '1,2', appointment_ids: '7' };

  it('포그라운드는 켜 둔 알람만 러너로 시작한다', async () => {
    await handlePushEvent(rollover, true);

    expect(mockRunner.start.mock.calls.map(([t]: any) => t.journeyId ?? `a${t.appointmentId}`).sort()).toEqual([1, 'a7']);
    expect(mockRunner.start).toHaveBeenCalledWith(expect.objectContaining({ journeyId: 1, alarmType: 'personal', definitionId: 5, repeatDays: 3 }));
    expect(mockTask.startGpsPolling).not.toHaveBeenCalled();
  });

  it('포그라운드에서 이미 실행 중인 알람은 다시 조회하지 않는다', async () => {
    mockRunner.isRunning.mockReturnValue(true);

    await handlePushEvent(rollover, true);

    expect(mockXhr).not.toHaveBeenCalled();
    expect(mockRunner.start).not.toHaveBeenCalled();
  });

  it('백그라운드는 nav info와 추적 목록을 채우고 폴링을 한 번 켠다', async () => {
    await handlePushEvent(rollover, false);

    expect(mockRunner.start).not.toHaveBeenCalled();
    expect(mockTask.saveAlarmNavInfo.mock.calls.map(([key]) => key).sort()).toEqual(['a_7', 'j_1']);
    expect(mockTask.addActiveId.mock.calls).toEqual(expect.arrayContaining([[1, undefined], [undefined, 7]]));
    expect(mockTask.addActiveId).toHaveBeenCalledTimes(2);
    expect(mockTask.startGpsPolling).toHaveBeenCalledTimes(1);
  });

  it('백그라운드는 조회에 실패해도 추적 목록에는 넣는다', async () => {
    mockXhr.mockRejectedValueOnce(new Error('network'));

    await handlePushEvent({ journey_ids: '1' }, false);

    expect(mockTask.saveAlarmNavInfo).not.toHaveBeenCalled();
    expect(mockTask.addActiveId).toHaveBeenCalledWith(1, undefined);
  });
});

describe('출발 시각 도달', () => {
  const departing = { sync_event: 'departing_transition', journey_ids: '1' };

  it('포그라운드는 지금 위치로 다시 확인한다', async () => {
    await handlePushEvent(departing, true);

    expect(mockRunner.pollNow).toHaveBeenCalledWith(1, undefined, 'departing_transition');
    expect(mockEnterDeparting).not.toHaveBeenCalled();
  });

  it('백그라운드는 READY 앵커로 DEPARTING 지오펜스를 건다', async () => {
    mockAnchor.mockResolvedValueOnce({ latitude: 37.1, longitude: 127.1 });

    await handlePushEvent(departing, false);

    expect(mockEnterDeparting).toHaveBeenCalledWith('j_1', 37.1, 127.1, 37.5, 127, expect.any(Function));
  });

  it('백그라운드에 앵커가 없으면 폴링이 이어받는다', async () => {
    await handlePushEvent(departing, false);

    expect(mockEnterDeparting).not.toHaveBeenCalled();
    expect(mockTask.addActiveId).toHaveBeenCalledWith(1, undefined, expect.any(Function));
    expect(mockTask.startGpsPolling).toHaveBeenCalled();
  });
});
