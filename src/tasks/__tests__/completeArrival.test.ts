// 도착 정리는 메모리 러너가 없는 상황(콜드부팅 알림 탭, 헤드리스 FCM)에서도 흔적을 모두 지워야 한다.
import { ACTIVE_APPOINTMENTS_KEY, ACTIVE_JOURNEYS_KEY, abandonTracking, completeArrival, completeArrivalsFromPush, releaseTracking } from '@/src/tasks/backgroundLocationTask';
import { enterMovingGeofenceMode } from '@/src/tasks/movingGeofenceTask';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockEmit = jest.fn();
const mockCancelStagedAlarms = jest.fn(async (_key: string) => {});
const mockStopService = jest.fn();
const mockCancelArrivalCheck = jest.fn(async (_key: string) => {});

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-location', () => ({
  Accuracy: {},
  LocationGeofencingEventType: { Enter: 1, Exit: 2 },
  startGeofencingAsync: jest.fn(async () => {}),
  stopGeofencingAsync: jest.fn(async () => {}),
  hasStartedGeofencingAsync: jest.fn(async () => false),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
}));
jest.mock('@/src/store/authStore', () => ({ SessionExpiredError: class extends Error {} }));
jest.mock('@/src/api/client', () => ({}));
jest.mock('@/src/utils/notifications', () => ({
  cancelStagedAlarms: (key: string) => mockCancelStagedAlarms(key),
  cancelArrivalCheckAlarm: (key: string) => mockCancelArrivalCheck(key),
  sendDebugNotification: jest.fn(async () => {}),
}));
jest.mock('@/src/services/alarmEvents', () => ({ emitAlarmLocationUpdate: (update: unknown) => mockEmit(update), forgetAlarmState: jest.fn() }));
jest.mock('@/src/store/routeCandidatesStore', () => ({ useRouteCandidatesStore: { getState: () => ({ setCandidates: jest.fn() }) } }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/gpsFix', () => ({}));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: () => mockStopService(), isRunning: () => true } }));
jest.mock('@/src/utils/permissions', () => ({}));

const NAV_KEY = 'gonow_alarm_nav_info';
const MOVING_REGIONS_KEY = 'gonow_moving_geofence_regions';
const nav = { destLat: 37.5, destLng: 127, destination: '회사' };

async function stored(storageKey: string, fallback: string): Promise<any> {
  return JSON.parse((await AsyncStorage.getItem(storageKey)) ?? fallback);
}

async function track(journeyId: number, extra: Record<string, unknown> = {}) {
  const map = await stored(NAV_KEY, '{}');
  await AsyncStorage.setItem(NAV_KEY, JSON.stringify({ ...map, [`j_${journeyId}`]: { ...nav, ...extra } }));
  const ids = await stored(ACTIVE_JOURNEYS_KEY, '[]');
  await AsyncStorage.setItem(ACTIVE_JOURNEYS_KEY, JSON.stringify([...ids, journeyId]));
  await enterMovingGeofenceMode(`j_${journeyId}`, nav.destLat, nav.destLng, () => false);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockEmit.mockClear();
  mockCancelStagedAlarms.mockClear();
  mockStopService.mockClear();
  mockCancelArrivalCheck.mockClear();
});

describe('도착 정리', () => {
  it('러너가 없어도 예약 알람·추적 목록·지오펜스를 지우고 포그라운드 서비스를 끈다', async () => {
    await track(7);

    await completeArrival('j_7');

    expect(mockCancelStagedAlarms).toHaveBeenCalledWith('j_7');
    // 지오펜스가 이미 풀렸어도 도착 확인 알림은 지운다
    expect(mockCancelArrivalCheck).toHaveBeenCalledWith('j_7');
    expect(await stored(NAV_KEY, '{}')).toEqual({});
    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
    expect(await stored(MOVING_REGIONS_KEY, '{}')).toEqual({});
    expect(mockEmit).toHaveBeenCalledWith({ journeyId: 7, appointmentId: undefined, status: 'ARRIVED', departureAlarmTime: null });
    expect(mockStopService).toHaveBeenCalled();
  });

  it('반복 알람은 규칙 표시를 남기고 포그라운드 서비스를 유지한다', async () => {
    await track(7, { definitionId: 5, repeatDays: 127 });

    await completeArrival('j_7');

    expect(Object.keys(await stored(NAV_KEY, '{}'))).toEqual(['d_5']);
    expect(mockStopService).not.toHaveBeenCalled();
  });

  it('다른 알람의 추적은 건드리지 않는다', async () => {
    await track(7);
    await track(8);

    await completeArrival('j_7');

    expect(Object.keys(await stored(NAV_KEY, '{}'))).toEqual(['j_8']);
    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([8]);
    expect(Object.keys(await stored(MOVING_REGIONS_KEY, '{}'))).toEqual(['j_8']);
    expect(mockStopService).not.toHaveBeenCalled();
  });

  it('FCM의 콤마 목록을 개인·그룹 모두 정리한다', async () => {
    await track(7);
    await track(8);
    await AsyncStorage.setItem(ACTIVE_APPOINTMENTS_KEY, JSON.stringify([3]));

    await completeArrivalsFromPush({ journey_ids: '7,8', appointment_ids: '3' });

    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
    expect(await stored(ACTIVE_APPOINTMENTS_KEY, '[]')).toEqual([]);
    expect(mockEmit).toHaveBeenCalledTimes(3);
  });
});

describe('도착이 아닌 정리', () => {
  it('버리면 반복 알람이어도 흔적을 남기지 않고 도착 이벤트를 내지 않는다', async () => {
    await track(7, { definitionId: 5, repeatDays: 127 });

    await abandonTracking('j_7');

    expect(await stored(NAV_KEY, '{}')).toEqual({});
    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
    expect(await stored(MOVING_REGIONS_KEY, '{}')).toEqual({});
    expect(mockEmit).not.toHaveBeenCalled();
    expect(mockStopService).toHaveBeenCalled();
  });

  it('다시 시작하려고 풀 때는 nav info와 포그라운드 서비스를 남긴다', async () => {
    await track(7);

    await releaseTracking('j_7');

    expect(Object.keys(await stored(NAV_KEY, '{}'))).toEqual(['j_7']);
    expect(await stored(ACTIVE_JOURNEYS_KEY, '[]')).toEqual([]);
    expect(await stored(MOVING_REGIONS_KEY, '{}')).toEqual({});
    expect(mockCancelStagedAlarms).toHaveBeenCalledWith('j_7');
    expect(mockStopService).not.toHaveBeenCalled();
  });
});
