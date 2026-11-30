// 지오펜스 이벤트를 처리하는 도중 알람을 끄면, 늦게 도착한 응답이 아무것도 되살리지 않는지 검증한다.
import { ACTIVE_JOURNEYS_KEY, SESSION_READY_KEY, invalidatePollSession } from '@/src/tasks/backgroundLocationTask';
import { DEPARTING_GEOFENCE_TASK, enterDepartingGeofenceMode, exitDepartingGeofenceMode } from '@/src/tasks/departingGeofenceTask';
import { MOVING_GEOFENCE_TASK, enterMovingGeofenceMode, exitMovingGeofenceMode } from '@/src/tasks/movingGeofenceTask';
import { NEARDEST_GEOFENCE_TASK, enterNearDestGeofenceMode, exitNearDestGeofenceMode } from '@/src/tasks/nearDestGeofenceTask';
import { READY_GEOFENCE_TASK, enterReadyGeofenceMode, exitReadyGeofenceMode } from '@/src/tasks/readyGeofenceTask';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockPosition = jest.fn();
const mockRequest = jest.fn();
const mockStartGeofencing = jest.fn<Promise<void>, [string, unknown]>();
const mockSyncStagedAlarms = jest.fn<Promise<void>, unknown[]>();
const mockCancelArrivalCheck = jest.fn(async (_key: string) => {});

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
  syncStagedAlarms: (...args: unknown[]) => mockSyncStagedAlarms(...args),
  cancelStagedAlarms: jest.fn(async () => {}),
  sendArrivalCheckAlarm: jest.fn(async () => {}),
  cancelArrivalCheckAlarm: (key: string) => mockCancelArrivalCheck(key),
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
const ANCHOR = { latitude: 37.4941, longitude: 126.9632 };
const DEST = { latitude: 37.5665, longitude: 126.978 };
const AWAY = { latitude: 37.52, longitude: 126.9632 };
const ENTER = 1;
const EXIT = 2;
const notStale = () => false;

type Handler = (event: { data: unknown; error: null }) => Promise<void>;
const handlers: Record<string, Handler> = jest.requireMock('expo-task-manager').handlers;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function stored(storageKey: string, fallback: string): Promise<unknown> {
  return JSON.parse((await AsyncStorage.getItem(storageKey)) ?? fallback);
}

const response = (status: string) => ({ data: { journey_status: status, preparation_time: 10, departure_alarm_time: '2026-11-30T09:00:00' } });

const cases = [
  {
    name: 'READY', task: READY_GEOFENCE_TASK, identifier: `${KEY}_anchor`, eventType: EXIT, status: 'DEPARTING',
    register: () => enterReadyGeofenceMode(KEY, ANCHOR.latitude, ANCHOR.longitude, DEST.latitude, DEST.longitude, true, notStale),
    exit: () => exitReadyGeofenceMode(KEY),
  },
  {
    name: 'DEPARTING', task: DEPARTING_GEOFENCE_TASK, identifier: `${KEY}_anchor`, eventType: EXIT, status: 'MOVING',
    register: () => enterDepartingGeofenceMode(KEY, ANCHOR.latitude, ANCHOR.longitude, DEST.latitude, DEST.longitude, notStale),
    exit: () => exitDepartingGeofenceMode(KEY),
  },
  {
    name: 'MOVING', task: MOVING_GEOFENCE_TASK, identifier: KEY, eventType: ENTER, status: 'MOVING',
    // 방금 등록한 지오펜스의 재발화는 재등록하지 않으므로 폴링 전환이 일어난다
    register: () => enterMovingGeofenceMode(KEY, DEST.latitude, DEST.longitude, notStale),
    exit: () => exitMovingGeofenceMode(KEY),
  },
  {
    name: 'NEARDEST', task: NEARDEST_GEOFENCE_TASK, identifier: KEY, eventType: EXIT, status: 'READY',
    register: () => enterNearDestGeofenceMode(KEY, DEST.latitude, DEST.longitude, '회사', notStale),
    exit: () => exitNearDestGeofenceMode(KEY),
  },
];

const fire = (c: (typeof cases)[number]) =>
  handlers[c.task]({ data: { eventType: c.eventType, region: { identifier: c.identifier } }, error: null });

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(SESSION_READY_KEY, '1');
  await AsyncStorage.setItem('gonow_alarm_nav_info', JSON.stringify({ [KEY]: { destLat: DEST.latitude, destLng: DEST.longitude, destination: '회사' } }));
  mockPosition.mockReset().mockResolvedValue(AWAY);
  mockRequest.mockReset();
  mockStartGeofencing.mockReset().mockResolvedValue(undefined);
  mockSyncStagedAlarms.mockReset().mockResolvedValue(undefined);
  mockCancelArrivalCheck.mockClear();
});

describe.each(cases)('$name 지오펜스 처리 중 알람 중지', (c) => {
  async function fireAndWaitForRequest() {
    await c.register();
    mockStartGeofencing.mockClear();
    const sent = deferred<void>();
    const reply = deferred<ReturnType<typeof response>>();
    mockRequest.mockImplementation(() => { sent.resolve(); return reply.promise; });
    const handled = fire(c);
    await sent.promise;
    return { handled, reply };
  }

  async function stop() {
    invalidatePollSession(KEY);
    await c.exit();
  }

  it('끄지 않으면 다음 감시를 등록한다', async () => {
    const { handled, reply } = await fireAndWaitForRequest();
    reply.resolve(response(c.status));
    await handled;

    const polling = (await stored(ACTIVE_JOURNEYS_KEY, '[]')) as number[];
    expect(mockStartGeofencing.mock.calls.length + polling.length).toBeGreaterThan(0);
  });

  it('응답을 기다리는 동안 끄면 등록하지 않는다', async () => {
    const { handled, reply } = await fireAndWaitForRequest();
    await stop();
    reply.resolve(response(c.status));
    await handled;

    expect(mockStartGeofencing).not.toHaveBeenCalled();
    expect(mockSyncStagedAlarms).not.toHaveBeenCalled();
    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
  });

  it('호출이 실패해도 꺼진 알람은 폴링으로 되살리지 않는다', async () => {
    const { handled, reply } = await fireAndWaitForRequest();
    await stop();
    reply.reject(new Error('offline'));
    await handled;

    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
  });

  it('위치를 재는 동안 끄면 서버를 부르지 않는다', async () => {
    await c.register();
    const position = deferred<typeof AWAY>();
    const measuring = deferred<void>();
    mockPosition.mockImplementation(() => { measuring.resolve(); return position.promise; });

    const handled = fire(c);
    await measuring.promise;
    await stop();
    position.resolve(AWAY);
    await handled;

    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('등록 도중의 알람 중지', () => {
  const ready = cases[0];

  it('출발 알람을 등록하는 동안 끄면 지오펜스를 걸지 않는다', async () => {
    await ready.register();
    mockStartGeofencing.mockClear();
    mockRequest.mockResolvedValue(response('DEPARTING'));
    mockSyncStagedAlarms.mockImplementation(async () => { invalidatePollSession(KEY); });

    await fire(ready);

    expect(mockStartGeofencing).not.toHaveBeenCalled();
  });

  it('지오펜스를 등록하는 동안 끄면 뒤이은 해제가 지운다', async () => {
    await ready.register();
    mockRequest.mockResolvedValue(response('DEPARTING'));
    let stopping: Promise<void> | undefined;
    mockStartGeofencing.mockImplementation(async (name) => {
      if (name !== DEPARTING_GEOFENCE_TASK) return;
      invalidatePollSession(KEY);
      stopping = exitDepartingGeofenceMode(KEY);
    });

    await fire(ready);
    await stopping;

    expect(stopping).toBeDefined();
    expect(await stored('gonow_departing_geofence_regions', '{}')).toEqual({});
  });
});

describe('도착 확인 알림 정리', () => {
  const nearDest = cases[3];

  async function exitWith(status: string) {
    await nearDest.register();
    mockRequest.mockResolvedValue(response(status));
    await fire(nearDest);
  }

  it('벗어나도 서버가 NEARDEST면 답할 수 있게 남기고, 이후 정리에서 지운다', async () => {
    await exitWith('NEARDEST');

    expect(mockCancelArrivalCheck).not.toHaveBeenCalled();

    await nearDest.exit();

    expect(mockCancelArrivalCheck).toHaveBeenCalledWith(KEY);
  });

  it.each(['READY', 'ARRIVED'])('서버가 %s면 지운다', async (status) => {
    await exitWith(status);

    expect(mockCancelArrivalCheck).toHaveBeenCalledWith(KEY);
  });

  it('통신에 실패하면 남긴다', async () => {
    await nearDest.register();
    mockRequest.mockRejectedValue(new Error('offline'));
    // 폴백 폴링도 실패해 상태를 알 수 없는 경우
    await fire(nearDest);

    expect(mockCancelArrivalCheck).not.toHaveBeenCalled();
  });
});
