import { alarmService } from '@/src/services/alarmService';

const mockGetDefinition = jest.fn();
const mockPark = jest.fn(async () => {});
const mockRemoveParked = jest.fn(async () => false);
const mockStartForegroundService = jest.fn(async () => {});
const mockToggleActive = jest.fn();

jest.mock('@/src/api/journeys', () => ({ createJourneysApi: () => ({ getDefinition: mockGetDefinition, toggleActive: (...args: unknown[]) => mockToggleActive(...args) }) }));
jest.mock('@/src/api/appointments', () => ({}));
jest.mock('@/src/api/alarms', () => ({}));
jest.mock('@/src/store/locationPermissionStore', () => ({}));
jest.mock('@/src/store/routeCandidatesStore', () => ({}));
jest.mock('@/src/store/calendarStore', () => ({ useCalendarStore: { getState: () => ({ bumpAlarmVersion: jest.fn() }) } }));
jest.mock('@/src/utils/permissions', () => ({}));
jest.mock('@/src/utils/notifications', () => ({}));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/kakaoMapDeeplink', () => ({ toTransportMode: (isDriving: boolean) => (isDriving ? 'CAR' : 'PUBLICTRANSIT') }));
jest.mock('@/src/tasks/backgroundLocationTask', () => ({
  setAlarmRunnerBridge: jest.fn(),
  findTrackedJourneyIds: jest.fn(async () => []),
  removeParkedDefinition: (...args: unknown[]) => (mockRemoveParked as jest.Mock)(...args),
  parkAlarmDefinition: (...args: unknown[]) => (mockPark as jest.Mock)(...args),
  isRepeatingJourney: jest.requireActual('@/src/utils/navInfoParking').isRepeatingJourney,
  hasAnyTrackedAlarm: jest.fn(async () => true),
  startAlarmForegroundService: () => mockStartForegroundService(),
  stopGpsPolling: jest.fn(async () => {}),
  stopBackgroundLocationUpdates: jest.fn(async () => {}),
}));
jest.mock('@/src/tasks/nearDestGeofenceTask', () => ({}));
jest.mock('@/src/tasks/departingGeofenceTask', () => ({}));
jest.mock('@/src/tasks/movingGeofenceTask', () => ({}));
jest.mock('@/src/tasks/readyGeofenceTask', () => ({}));

function definition(today: { journey_id: number; journey_status: string } | null, isActive = true, repeatDays = 127) {
  return {
    data: {
      definition_id: 5, journey_type: 'PERSONAL', dest_name: '회사', dest_lat: 37.5, dest_lng: 127,
      transport_type: 'DRIVING', repeat_days: repeatDays, is_active: isActive, today,
    },
  };
}

describe('알람 스위치를 켤 때의 추적 시작', () => {
  let start: jest.SpyInstance;

  beforeEach(() => {
    mockGetDefinition.mockReset();
    start = jest.spyOn(alarmService, 'start').mockResolvedValue();
  });

  afterEach(() => start.mockRestore());

  it('카드가 아니라 서버의 오늘 회차로 시작한다', async () => {
    mockGetDefinition.mockResolvedValue(definition({ journey_id: 11, journey_status: 'READY' }));

    await alarmService.resumeDefinition(5, Promise.resolve());

    expect(start).toHaveBeenCalledWith(expect.objectContaining({ alarmType: 'personal', journeyId: 11, definitionId: 5, repeatDays: 127 }));
  });

  it('저장이 끝난 뒤에 회차를 읽는다', async () => {
    let finishSave: () => void = () => {};
    mockGetDefinition.mockResolvedValue(definition({ journey_id: 11, journey_status: 'READY' }));

    const resumed = alarmService.resumeDefinition(5, new Promise<void>((resolve) => { finishSave = resolve; }));
    expect(mockGetDefinition).not.toHaveBeenCalled();
    finishSave();
    await resumed;

    expect(start).toHaveBeenCalledTimes(1);
  });

  it('저장에 실패하면 시작하지 않는다', async () => {
    await alarmService.resumeDefinition(5, Promise.reject(new Error('offline')));

    expect(mockGetDefinition).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('기다리는 동안 다시 끄면 시작하지 않는다', async () => {
    mockGetDefinition.mockResolvedValue(definition({ journey_id: 11, journey_status: 'READY' }));

    const resumed = alarmService.resumeDefinition(5, Promise.resolve());
    alarmService.stopDefinition(5);
    await resumed;

    expect(start).not.toHaveBeenCalled();
  });

  it('켜고 끄고 다시 켜면 마지막 요청으로 한 번만 시작한다', async () => {
    mockGetDefinition.mockResolvedValue(definition({ journey_id: 11, journey_status: 'READY' }));

    const first = alarmService.resumeDefinition(5, Promise.resolve());
    alarmService.stopDefinition(5);
    const second = alarmService.resumeDefinition(5, Promise.resolve());
    await Promise.all([first, second]);

    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['오늘 회차가 없을 때', definition(null)],
    ['이미 도착했을 때', definition({ journey_id: 11, journey_status: 'ARRIVED' })],
    ['서버에서 꺼져 있을 때', definition({ journey_id: 11, journey_status: 'READY' }, false)],
  ])('%s는 시작하지 않는다', async (_, response) => {
    mockGetDefinition.mockResolvedValue(response);

    await alarmService.resumeDefinition(5, Promise.resolve());

    expect(start).not.toHaveBeenCalled();
  });
});

describe('알람 스위치 저장', () => {
  let start: jest.SpyInstance;
  let stopDefinition: jest.SpyInstance;

  beforeEach(() => {
    mockToggleActive.mockReset().mockResolvedValue({});
    mockGetDefinition.mockReset().mockResolvedValue(definition({ journey_id: 11, journey_status: 'READY' }));
    start = jest.spyOn(alarmService, 'start').mockResolvedValue();
    stopDefinition = jest.spyOn(alarmService, 'stopDefinition').mockImplementation(() => {});
  });

  afterEach(() => {
    start.mockRestore();
    stopDefinition.mockRestore();
  });

  it('켜면 저장하고 추적을 시작한다', async () => {
    await expect(alarmService.toggleDefinition(5, 11, true)).resolves.toBe(true);

    expect(mockToggleActive).toHaveBeenCalledWith(5, true);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('끄면 추적을 멈춘다', async () => {
    await expect(alarmService.toggleDefinition(5, 11, false)).resolves.toBe(true);

    expect(stopDefinition).toHaveBeenCalledWith(5, 11);
    expect(start).not.toHaveBeenCalled();
  });

  it('켜기 저장에 실패하면 시작하지 않고 실패를 알린다', async () => {
    mockToggleActive.mockRejectedValue(new Error('offline'));

    await expect(alarmService.toggleDefinition(5, 11, true)).resolves.toBe(false);

    expect(start).not.toHaveBeenCalled();
  });

  it('끄기 저장에 실패하면 멈춘 추적을 되살린다', async () => {
    mockToggleActive.mockRejectedValue(new Error('offline'));

    await expect(alarmService.toggleDefinition(5, 11, false)).resolves.toBe(false);

    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('다음 회차를 기다리는 반복 알람의 표시', () => {
  beforeEach(() => {
    mockGetDefinition.mockReset();
    mockPark.mockClear();
    mockRemoveParked.mockClear();
    mockStartForegroundService.mockClear();
  });

  it.each([
    ['오늘 회차가 없으면', definition(null)],
    ['오늘 회차가 끝났으면', definition({ journey_id: 11, journey_status: 'ARRIVED' })],
  ])('%s 표시를 남기고 포그라운드 서비스를 켠다', async (_, response) => {
    mockGetDefinition.mockResolvedValue(response);

    await alarmService.syncParkedDefinition(5);

    expect(mockPark).toHaveBeenCalledWith(5, expect.objectContaining({ destination: '회사', repeatDays: 127, isLastMode: false }));
    expect(mockStartForegroundService).toHaveBeenCalled();
  });

  it('스위치를 켰는데 오늘 회차가 없어도 표시를 남긴다', async () => {
    mockGetDefinition.mockResolvedValue(definition(null));

    await alarmService.resumeDefinition(5, Promise.resolve());

    expect(mockPark).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['꺼진 알람이면', definition(null, false)],
    ['반복이 아니면', definition(null, true, 0)],
  ])('%s 표시를 지운다', async (_, response) => {
    mockGetDefinition.mockResolvedValue(response);

    await alarmService.syncParkedDefinition(5);

    expect(mockRemoveParked).toHaveBeenCalledWith(5);
    expect(mockPark).not.toHaveBeenCalled();
  });

  it('진행 중인 회차가 있으면 건드리지 않는다', async () => {
    mockGetDefinition.mockResolvedValue(definition({ journey_id: 11, journey_status: 'MOVING' }));

    await alarmService.syncParkedDefinition(5);

    expect(mockPark).not.toHaveBeenCalled();
    expect(mockRemoveParked).not.toHaveBeenCalled();
  });

  it('조회하는 동안 끄면 표시를 남기지 않는다', async () => {
    mockGetDefinition.mockResolvedValue(definition(null));

    const synced = alarmService.syncParkedDefinition(5);
    alarmService.stopDefinition(5);
    await synced;

    expect(mockPark).not.toHaveBeenCalled();
  });
});
