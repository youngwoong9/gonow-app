// 지오펜스 등록이 실패해도 추적이 끊기지 않고, 폴링이 평소 간격으로 이어받는지 검증한다.
import {
  ACTIVE_JOURNEYS_KEY, BACKGROUND_LOCATION_TASK, SESSION_READY_KEY, getFailureStartedAt,
} from '@/src/tasks/backgroundLocationTask';
import { enterDepartingGeofenceMode, exitDepartingGeofenceMode, reregisterDepartingGeofences } from '@/src/tasks/departingGeofenceTask';
import { enterMovingGeofenceMode, exitMovingGeofenceMode, reregisterMovingGeofences } from '@/src/tasks/movingGeofenceTask';
import { READY_GEOFENCE_TASK, enterReadyGeofenceMode, exitReadyGeofenceMode, reregisterReadyGeofences } from '@/src/tasks/readyGeofenceTask';
import { getAccurateCurrentPosition } from '@/src/utils/gpsFix';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockRequest = jest.fn();
const mockStartGeofencing = jest.fn<Promise<void>, [string, unknown]>();

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-task-manager', () => {
  const handlers: Record<string, unknown> = {};
  return { defineTask: (name: string, handler: unknown) => { handlers[name] = handler; }, handlers };
});
jest.mock('expo-location', () => ({
  Accuracy: {},
  LocationGeofencingEventType: { Enter: 1, Exit: 2 },
  startGeofencingAsync: (name: string, regions: unknown) => mockStartGeofencing(name, regions),
  stopGeofencingAsync: jest.fn(async () => {}),
  hasStartedGeofencingAsync: jest.fn(async () => false),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
}));
jest.mock('@/src/store/authStore', () => ({ SessionExpiredError: class extends Error {} }));
jest.mock('@/src/api/client', () => ({ callWithAuth: (fn: (token: string) => unknown) => fn('token'), xhrJson: (...args: unknown[]) => mockRequest(...args) }));
jest.mock('@/src/utils/notifications', () => ({
  syncStagedAlarms: jest.fn(async () => {}),
  cancelStagedAlarms: jest.fn(async () => {}),
  sendDebugNotification: jest.fn(async () => {}),
  sendErrorAlarm: jest.fn(async () => {}),
}));
jest.mock('@/src/services/alarmEvents', () => ({ emitAlarmLocationUpdate: jest.fn(), forgetAlarmState: jest.fn() }));
jest.mock('@/src/store/routeCandidatesStore', () => ({ useRouteCandidatesStore: { getState: () => ({ setCandidates: jest.fn() }) } }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/gpsFix', () => ({ getAccurateCurrentPosition: jest.fn() }));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: jest.fn(), isRunning: () => false } }));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));

const ANCHOR = { latitude: 37.4941, longitude: 126.9632 };
const DEST = { latitude: 37.5665, longitude: 126.978 };
const notStale = () => false;

type Handler = (event: { data: unknown; error: null }) => Promise<void>;
const handlers: Record<string, Handler> = jest.requireMock('expo-task-manager').handlers;

async function polledJourneys(): Promise<number[]> {
  return JSON.parse((await AsyncStorage.getItem(ACTIVE_JOURNEYS_KEY)) ?? '[]');
}

const cases = [
  {
    name: 'READY', regionsKey: 'gonow_ready_geofence_regions',
    register: (key: string) => enterReadyGeofenceMode(key, ANCHOR.latitude, ANCHOR.longitude, notStale),
    exit: exitReadyGeofenceMode, reregister: reregisterReadyGeofences,
  },
  {
    name: 'DEPARTING', regionsKey: 'gonow_departing_geofence_regions',
    register: (key: string) => enterDepartingGeofenceMode(key, ANCHOR.latitude, ANCHOR.longitude, DEST.latitude, DEST.longitude, notStale),
    exit: exitDepartingGeofenceMode, reregister: reregisterDepartingGeofences,
  },
  {
    name: 'MOVING', regionsKey: 'gonow_moving_geofence_regions',
    register: (key: string) => enterMovingGeofenceMode(key, DEST.latitude, DEST.longitude, notStale),
    exit: exitMovingGeofenceMode, reregister: reregisterMovingGeofences,
  },
];

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(SESSION_READY_KEY, '1');
  mockRequest.mockReset();
  mockStartGeofencing.mockReset().mockResolvedValue(undefined);
});

describe.each(cases)('$name 지오펜스 재등록 실패', (c) => {
  it('해제 중 남은 알람을 다시 못 걸면 폴링으로 넘기고 해제는 성공으로 끝난다', async () => {
    await c.register('j_7');
    await c.register('j_8');
    mockStartGeofencing.mockRejectedValue(new Error('geofence unavailable'));

    await expect(c.exit('j_7')).resolves.toBeUndefined();

    expect(await polledJourneys()).toEqual([8]);
    expect(await AsyncStorage.getItem(c.regionsKey)).toBe('{}');
  });

  it('연달아 해제하는 중에 실패해도 해제한 알람은 되살리지 않는다', async () => {
    await c.register('j_7');
    await c.register('j_8');
    await c.register('j_9');
    mockStartGeofencing.mockRejectedValue(new Error('geofence unavailable'));

    await Promise.all([c.exit('j_7'), c.exit('j_8')]);

    expect(await polledJourneys()).toEqual([9]);
  });

  it('다시 거는 중에 해제한 알람은 저장 기록에 되살아나지 않는다', async () => {
    await c.register('j_7');
    await c.register('j_8');

    await Promise.all([c.reregister(), c.exit('j_7')]);

    expect(Object.keys(JSON.parse((await AsyncStorage.getItem(c.regionsKey))!))).toEqual(['j_8']);
  });

  it('비우기를 기다리는 사이 등록된 알람도 폴링으로 넘긴다', async () => {
    await c.register('j_7');
    mockStartGeofencing.mockRejectedValueOnce(new Error('geofence unavailable'));

    await Promise.all([c.reregister(), c.register('j_8')]);

    expect((await polledJourneys()).sort()).toEqual([7, 8]);
    expect(await AsyncStorage.getItem(c.regionsKey)).toBe('{}');
  });

  it('재부팅 뒤 다시 못 걸면 저장 기록을 비우고 폴링으로 넘긴다', async () => {
    await c.register('j_7');
    mockStartGeofencing.mockRejectedValue(new Error('geofence unavailable'));

    await c.reregister();

    expect(await polledJourneys()).toEqual([7]);
    expect(await AsyncStorage.getItem(c.regionsKey)).toBe('{}');
  });
});

describe('지오펜스 등록 실패 뒤의 폴링 간격', () => {
  let now = Date.parse('2026-12-01T00:00:00Z');
  let clock: jest.SpyInstance;

  beforeEach(async () => {
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    mockRequest.mockResolvedValue({ data: { journey_status: 'READY', departure_alarm_time: null } });
    await enterReadyGeofenceMode('j_7', ANCHOR.latitude, ANCHOR.longitude, notStale);
  });
  afterEach(() => clock.mockRestore());

  const osReportsFailure = () => handlers[READY_GEOFENCE_TASK]({ data: { eventType: -1, region: { error: 'unavailable' } }, error: null });
  const tickAfter = async (seconds: number) => {
    now += seconds * 1000;
    await handlers[BACKGROUND_LOCATION_TASK]({ data: { locations: [{ coords: ANCHOR }] }, error: null });
  };

  it('OS가 실패를 늦게 알리는 일이 반복돼도 평소 간격으로만 부른다', async () => {
    await osReportsFailure();
    await tickAfter(30);
    expect(mockRequest).toHaveBeenCalledTimes(1);

    await osReportsFailure();
    await tickAfter(10);
    expect(mockRequest).toHaveBeenCalledTimes(1);

    await tickAfter(20);
    expect(mockRequest).toHaveBeenCalledTimes(2);
  });

  it('지오펜스 이벤트를 처리하다 등록에 실패하면 빠른 재시도를 켜지 않는다', async () => {
    mockStartGeofencing.mockRejectedValue(new Error('geofence unavailable'));
    jest.mocked(getAccurateCurrentPosition).mockResolvedValue({ latitude: DEST.latitude, longitude: DEST.longitude, accuracy: 10 });

    await handlers[READY_GEOFENCE_TASK]({ data: { eventType: 2, region: { identifier: 'j_7' } }, error: null });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(await polledJourneys()).toEqual([7]);
    expect(await getFailureStartedAt('j_7')).toBeNull();
  });
});
