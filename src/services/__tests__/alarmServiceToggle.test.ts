import { alarmService } from '@/src/services/alarmService';

const mockSaveNavInfo = jest.fn<Promise<void>, []>();
const mockPollOnceNow = jest.fn<Promise<void>, [string, string, () => boolean]>();

jest.mock('@/src/api/journeys', () => ({}));
jest.mock('@/src/api/appointments', () => ({}));
jest.mock('@/src/api/alarms', () => ({}));
jest.mock('@/src/store/locationPermissionStore', () => ({}));
jest.mock('@/src/store/routeCandidatesStore', () => ({}));
jest.mock('@/src/store/calendarStore', () => ({ useCalendarStore: { getState: () => ({ bumpAlarmVersion: jest.fn() }) } }));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));
jest.mock('@/src/utils/notifications', () => ({ cancelStagedAlarms: jest.fn(async () => {}) }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/kakaoMapDeeplink', () => ({}));
jest.mock('@/src/tasks/backgroundLocationTask', () => ({
  setAlarmRunnerBridge: jest.fn(),
  saveAlarmNavInfo: () => mockSaveNavInfo(),
  pollOnceNow: (key: string, reason: string, isCancelled: () => boolean) => mockPollOnceNow(key, reason, isCancelled),
  removeAlarmNavInfo: jest.fn(async () => {}),
  resetPollingState: jest.fn(async () => {}),
  invalidatePollSession: jest.fn(),
  addActiveId: jest.fn(async () => {}),
  removeActiveId: jest.fn(async () => {}),
  hasAnyTrackedAlarm: jest.fn(async () => false),
  maybeSyncGpsPolling: jest.fn(async () => {}),
  startAlarmForegroundService: jest.fn(async () => {}),
  stopBackgroundLocationUpdates: jest.fn(async () => {}),
}));
jest.mock('@/src/tasks/nearDestGeofenceTask', () => ({ exitNearDestGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/departingGeofenceTask', () => ({ exitDepartingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/movingGeofenceTask', () => ({ exitMovingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/readyGeofenceTask', () => ({ exitReadyGeofenceMode: jest.fn(async () => {}) }));

const target = { alarmType: 'personal' as const, destination: '회사', journeyId: 11, definitionId: 5 };
const flush = () => jest.advanceTimersByTimeAsync(0);

describe('알람 스위치를 빠르게 조작할 때', () => {
  beforeEach(() => {
    // stop()이 거는 15초 타이머가 테스트 뒤에 남지 않게 한다
    jest.useFakeTimers();
    mockSaveNavInfo.mockReset().mockResolvedValue(undefined);
    mockPollOnceNow.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    alarmService.stop(11);
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('첫 호출 전에 끄면 위치를 보내지 않는다', async () => {
    let finishSave: () => void = () => {};
    mockSaveNavInfo.mockReturnValue(new Promise<void>((resolve) => { finishSave = resolve; }));

    const started = alarmService.start(target);
    alarmService.stop(11);
    finishSave();
    await started;

    expect(mockPollOnceNow).not.toHaveBeenCalled();
  });

  it('첫 위치를 재는 중에 끄면 그 호출에 중지가 전달된다', async () => {
    let finishPoll: () => void = () => {};
    mockPollOnceNow.mockReturnValue(new Promise<void>((resolve) => { finishPoll = resolve; }));

    const started = alarmService.start(target);
    await flush();
    const isCancelled = mockPollOnceNow.mock.calls[0][2];
    expect(isCancelled()).toBe(false);
    alarmService.stop(11);

    expect(isCancelled()).toBe(true);
    finishPoll();
    await started;
  });

  it('첫 시작이 끝나기 전에 껐다 켜면 다시 시작한다', async () => {
    const finishes: (() => void)[] = [];
    mockPollOnceNow.mockImplementation(() => new Promise<void>((resolve) => { finishes.push(resolve); }));

    const first = alarmService.start(target);
    await flush();
    alarmService.stop(11);
    const second = alarmService.start(target);
    await flush();

    expect(mockPollOnceNow).toHaveBeenCalledTimes(2);
    expect(mockPollOnceNow.mock.calls[1][2]()).toBe(false);

    // 옛 시작이 늦게 끝나도 새 시작의 중복 방지는 유지된다
    finishes[0]();
    await first;
    await alarmService.start(target);
    expect(mockPollOnceNow).toHaveBeenCalledTimes(2);

    finishes[1]();
    await second;
  });
});
