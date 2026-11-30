// 목적지 경계의 판정이 OS와 서버 사이에 갈려도 지오펜스 등록이 반복되지 않는지 검증한다.
import { ACTIVE_APPOINTMENTS_KEY, ACTIVE_JOURNEYS_KEY, BACKGROUND_LOCATION_TASK, SESSION_READY_KEY, pollOnceNow } from '@/src/tasks/backgroundLocationTask';
import { DEPARTING_GEOFENCE_TASK, enterDepartingGeofenceMode } from '@/src/tasks/departingGeofenceTask';
import { MOVING_GEOFENCE_TASK, enterMovingGeofenceMode } from '@/src/tasks/movingGeofenceTask';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockPosition = jest.fn();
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
  sendArrivalCheckAlarm: jest.fn(async () => {}),
  cancelArrivalCheckAlarm: jest.fn(async () => {}),
  cancelOrphanArrivalCheckAlarms: jest.fn(async () => {}),
  sendDebugNotification: jest.fn(async () => {}),
  sendErrorAlarm: jest.fn(async () => {}),
}));
jest.mock('@/src/services/alarmEvents', () => ({ emitAlarmLocationUpdate: jest.fn(), forgetAlarmState: jest.fn() }));
jest.mock('@/src/store/routeCandidatesStore', () => ({ useRouteCandidatesStore: { getState: () => ({ setCandidates: jest.fn() }) } }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/gpsFix', () => ({ getAccurateCurrentPosition: () => mockPosition() }));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: jest.fn(), isRunning: () => false } }));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));

const KEY = 'j_7';
const GROUP_KEY = 'a_3';
const REGIONS_KEY = 'gonow_departing_geofence_regions';
const DEST = { latitude: 37.5665, longitude: 126.978 };
const ANCHOR = { latitude: 37.4941, longitude: 126.9632 };
const NEAR = { latitude: DEST.latitude + 0.00108, longitude: DEST.longitude }; // 약 120m
const FAR = { latitude: 37.52, longitude: 126.9632 };
const ENTER = 1;
const EXIT = 2;
const OS_REFIRE_LIMIT = 10;
const notStale = () => false;

type Handler = (event: { data: unknown; error: null }) => Promise<void>;
const handlers: Record<string, Handler> = jest.requireMock('expo-task-manager').handlers;

// OS가 목적지 안이라고 믿으면 등록할 때마다 ENTER를 다시 보낸다(INITIAL_TRIGGER_ENTER).
let osBelievesInside = false;
let pendingEnter: string | null = null;

async function stored<T>(storageKey: string, fallback: string): Promise<T> {
  return JSON.parse((await AsyncStorage.getItem(storageKey)) ?? fallback);
}

const regions = () => stored<Record<string, { anchor: typeof ANCHOR; registeredAt: number }>>(REGIONS_KEY, '{}');
const activeJourneys = () => stored<number[]>(ACTIVE_JOURNEYS_KEY, '[]');
const departingRegistrations = () => mockStartGeofencing.mock.calls.filter(([name]) => name === DEPARTING_GEOFENCE_TASK).length;

function respond(status: string) {
  mockRequest.mockResolvedValue({ data: { journey_status: status, participant_status: status, preparation_time: 10, departure_alarm_time: null } });
}

async function register(key = KEY) {
  await enterDepartingGeofenceMode(key, ANCHOR.latitude, ANCHOR.longitude, DEST.latitude, DEST.longitude, notStale);
  mockStartGeofencing.mockClear();
}

async function ageRegistration(key = KEY) {
  const all = await regions();
  all[key].registeredAt = Date.now() - 2 * 60 * 1000;
  await AsyncStorage.setItem(REGIONS_KEY, JSON.stringify(all));
}

const fire = (identifier: string, eventType: number) =>
  handlers[DEPARTING_GEOFENCE_TASK]({ data: { eventType, region: { identifier } }, error: null });

async function fireWithOsRefire(identifier: string, eventType: number) {
  await fire(identifier, eventType);
  for (let i = 0; pendingEnter && i < OS_REFIRE_LIMIT; i++) {
    const next = pendingEnter;
    pendingEnter = null;
    await fire(next, ENTER);
  }
}

const tick = (coords: typeof ANCHOR) =>
  handlers[BACKGROUND_LOCATION_TASK]({ data: { locations: [{ coords }] }, error: null });

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(SESSION_READY_KEY, '1');
  const nav = { destLat: DEST.latitude, destLng: DEST.longitude, destination: '회사' };
  await AsyncStorage.setItem('gonow_alarm_nav_info', JSON.stringify({ [KEY]: nav, [GROUP_KEY]: nav }));
  osBelievesInside = false;
  pendingEnter = null;
  mockPosition.mockReset().mockResolvedValue(FAR);
  mockRequest.mockReset();
  mockStartGeofencing.mockReset().mockImplementation(async (name, registered) => {
    if (name !== DEPARTING_GEOFENCE_TASK || !osBelievesInside) return;
    pendingEnter = (registered as { identifier: string }[]).find((r) => r.identifier.endsWith('_dest'))?.identifier ?? null;
  });
});

describe('DEPARTING 지오펜스 이벤트 뒤에도 DEPARTING일 때', () => {
  it('목적지 경계 근처면 한 번만 확인하고 폴링으로 넘긴다', async () => {
    await register();
    await ageRegistration();
    osBelievesInside = true;
    mockPosition.mockResolvedValue(NEAR);
    respond('DEPARTING');

    await fireWithOsRefire(`${KEY}_dest`, ENTER);

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(departingRegistrations()).toBe(0);
    expect(await regions()).toEqual({});
    expect(await activeJourneys()).toEqual([7]);
  });

  it('앵커 이탈이어도 목적지 경계 근처면 다시 걸지 않는다', async () => {
    await register();
    await ageRegistration();
    mockPosition.mockResolvedValue(NEAR);
    respond('DEPARTING');

    await fire(`${KEY}_anchor`, EXIT);

    expect(departingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);
  });

  it('OS 오차가 커서 다시 건 직후 또 울리면 폴링으로 넘긴다', async () => {
    await register();
    await ageRegistration();
    osBelievesInside = true;
    respond('DEPARTING');

    await fireWithOsRefire(`${KEY}_dest`, ENTER);

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(departingRegistrations()).toBe(1);
    expect(await regions()).toEqual({});
    expect(await activeJourneys()).toEqual([7]);
  });

  it('목적지에서 멀고 등록한 지 1분이 지났으면 지금 위치를 앵커로 다시 건다', async () => {
    await register();
    await ageRegistration();
    respond('DEPARTING');

    await fire(`${KEY}_anchor`, EXIT);

    expect((await regions())[KEY].anchor).toEqual(FAR);
    expect(await activeJourneys()).toEqual([]);
  });

  it('그룹도 목적지 경계 근처면 폴링으로 넘긴다', async () => {
    await register(GROUP_KEY);
    await ageRegistration(GROUP_KEY);
    osBelievesInside = true;
    mockPosition.mockResolvedValue(NEAR);
    respond('DEPARTING');

    await fireWithOsRefire(`${GROUP_KEY}_dest`, ENTER);

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(await regions()).toEqual({});
    expect(await stored(ACTIVE_APPOINTMENTS_KEY, '[]')).toEqual([3]);
  });

  it('폴링으로 넘긴 뒤에는 지오펜스 없이 도착까지 확인한다', async () => {
    await register();
    osBelievesInside = true;
    mockPosition.mockResolvedValue(NEAR);
    respond('DEPARTING');
    await fireWithOsRefire(`${KEY}_dest`, ENTER);

    await tick(NEAR);

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(departingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);

    await AsyncStorage.removeItem('gonow_last_call_times');
    respond('ARRIVED');
    await tick(NEAR);

    expect(await activeJourneys()).toEqual([]);
  });
});

describe('폴링이 DEPARTING 응답을 받을 때', () => {
  beforeEach(() => respond('DEPARTING'));

  it('목적지 경계 근처면 지오펜스를 걸지 않고 폴링을 유지한다', async () => {
    mockPosition.mockResolvedValue(NEAR);

    await pollOnceNow(KEY, 'test');

    expect(departingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);
  });

  it('목적지 좌표를 모르면 폴링을 유지한다', async () => {
    await AsyncStorage.setItem('gonow_alarm_nav_info', JSON.stringify({ [KEY]: { destination: '회사' } }));

    await pollOnceNow(KEY, 'test');

    expect(departingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);
  });

  it('목적지에서 멀면 지오펜스로 넘긴다', async () => {
    await pollOnceNow(KEY, 'test');

    expect(departingRegistrations()).toBe(1);
    expect(await activeJourneys()).toEqual([]);
  });
});

describe('MOVING도 같은 판정을 쓴다', () => {
  const movingRegistrations = () => mockStartGeofencing.mock.calls.filter(([name]) => name === MOVING_GEOFENCE_TASK).length;

  async function enterAfterRegistered(ageMs: number) {
    await enterMovingGeofenceMode(KEY, DEST.latitude, DEST.longitude, notStale);
    const all = await stored<Record<string, { registeredAt: number }>>('gonow_moving_geofence_regions', '{}');
    all[KEY].registeredAt = Date.now() - ageMs;
    await AsyncStorage.setItem('gonow_moving_geofence_regions', JSON.stringify(all));
    mockStartGeofencing.mockClear();
    await handlers[MOVING_GEOFENCE_TASK]({ data: { eventType: ENTER, region: { identifier: KEY } }, error: null });
  }

  beforeEach(() => respond('MOVING'));

  it('목적지에서 멀고 등록한 지 1분이 지났으면 다시 건다', async () => {
    await enterAfterRegistered(2 * 60 * 1000);

    expect(movingRegistrations()).toBe(1);
    expect(await activeJourneys()).toEqual([]);
  });

  it('목적지 경계 근처면 폴링으로 넘긴다', async () => {
    mockPosition.mockResolvedValue(NEAR);

    await enterAfterRegistered(2 * 60 * 1000);

    expect(movingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);
  });

  it('폴링 응답이 목적지에서 멀면 지오펜스로 넘기고, 가까우면 폴링을 유지한다', async () => {
    await pollOnceNow(KEY, 'test');

    expect(movingRegistrations()).toBe(1);
    expect(await activeJourneys()).toEqual([]);

    mockStartGeofencing.mockClear();
    await AsyncStorage.removeItem('gonow_moving_geofence_regions');
    mockPosition.mockResolvedValue(NEAR);
    await pollOnceNow(KEY, 'test');

    expect(movingRegistrations()).toBe(0);
    expect(await activeJourneys()).toEqual([7]);
  });
});
