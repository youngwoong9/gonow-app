import ForegroundService from '@/modules/foreground-service';
import { registerGeofenceModes, ACTIVE_JOURNEYS_KEY, hasAnyTrackedAlarm, invalidatePollSession, pollOnceNow, removeAlarmNavInfo, restoreForegroundServiceOnGeofenceWake, saveAlarmNavInfo, setAlarmRunnerBridge } from '@/src/tasks/backgroundLocationTask';
import { syncStagedAlarms } from '@/src/utils/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';

const mockPosition = jest.fn();
const mockRequest = jest.fn();
const mockEnterReady = jest.fn(async () => {});

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-location', () => ({
  Accuracy: {},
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
jest.mock('@/src/tasks/departingGeofenceTask', () => ({ exitDepartingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/movingGeofenceTask', () => ({ exitMovingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/readyGeofenceTask', () => ({
  enterReadyGeofenceMode: (...args: unknown[]) => (mockEnterReady as jest.Mock)(...args),
  exitReadyGeofenceMode: jest.fn(async () => {}),
}));

registerGeofenceModes({
  ...jest.requireMock('@/src/tasks/readyGeofenceTask'),
  ...jest.requireMock('@/src/tasks/departingGeofenceTask'),
  ...jest.requireMock('@/src/tasks/movingGeofenceTask'),
});
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/gpsFix', () => ({ getAccurateCurrentPosition: () => mockPosition() }));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: jest.fn(), isRunning: () => false } }));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));

const HERE = { latitude: 37.4941, longitude: 126.9632 };
const READY = { data: { journey_status: 'READY', preparation_time: 10, departure_alarm_time: null } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function activeJourneys(): Promise<number[]> {
  return JSON.parse((await AsyncStorage.getItem(ACTIVE_JOURNEYS_KEY)) ?? '[]');
}

describe('추적 알람 여부 확인', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('방금 요청한 삭제가 반영된 뒤에 답한다', async () => {
    await saveAlarmNavInfo('j_7', { destination: '회사' });

    const removing = removeAlarmNavInfo('j_7');

    expect(await hasAnyTrackedAlarm()).toBe(false);
    await removing;
  });

  it('지오펜스가 깨우면 남은 알람이 있을 때 FGS를 켠다', async () => {
    jest.mocked(ForegroundService.start).mockClear();
    await saveAlarmNavInfo('j_7', { destination: '회사' });

    await restoreForegroundServiceOnGeofenceWake();

    expect(ForegroundService.start).toHaveBeenCalledTimes(1);
  });

  it('끈 알람의 지오펜스가 늦게 발화하면 FGS를 켜지 않는다', async () => {
    jest.mocked(ForegroundService.start).mockClear();
    await saveAlarmNavInfo('j_7', { destination: '회사' });

    const removing = removeAlarmNavInfo('j_7');
    await restoreForegroundServiceOnGeofenceWake();
    await removing;

    expect(ForegroundService.start).not.toHaveBeenCalled();
  });
});

describe('즉시 폴링 도중의 알람 중지', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    mockPosition.mockReset().mockResolvedValue(HERE);
    mockRequest.mockReset().mockResolvedValue(READY);
    mockEnterReady.mockClear();
  });

  it('중지하지 않으면 응답을 적용한다', async () => {
    await pollOnceNow('j_7', 'start');

    expect(mockEnterReady).toHaveBeenCalledTimes(1);
  });

  it('위치를 재는 동안 중지하면 서버를 부르지 않는다', async () => {
    const position = deferred<typeof HERE>();
    mockPosition.mockReturnValue(position.promise);
    let stopped = false;

    const polling = pollOnceNow('j_7', 'start', () => stopped);
    stopped = true;
    position.resolve(HERE);
    await polling;

    expect(mockRequest).not.toHaveBeenCalled();
    expect(await activeJourneys()).toEqual([]);
  });

  it('위치 측정이 실패해도 중지된 알람은 폴링 대상에 넣지 않는다', async () => {
    const position = deferred<typeof HERE>();
    mockPosition.mockReturnValue(position.promise);
    let stopped = false;

    const polling = pollOnceNow('j_7', 'start', () => stopped);
    stopped = true;
    position.reject(new Error('timeout'));
    await polling;

    expect(await activeJourneys()).toEqual([]);
  });

  it('서버 응답을 기다리는 동안 중지하면 적용하지도 되살리지도 않는다', async () => {
    const response = deferred<typeof READY>();
    const sent = deferred<void>();
    mockRequest.mockImplementation(() => { sent.resolve(); return response.promise; });
    let stopped = false;

    const polling = pollOnceNow('j_7', 'start', () => stopped);
    await sent.promise;
    stopped = true;
    invalidatePollSession('j_7');
    response.resolve(READY);
    await polling;

    expect(mockEnterReady).not.toHaveBeenCalled();
    expect(await activeJourneys()).toEqual([]);
  });

  it('출발 알람을 등록하는 동안 중지하면 지오펜스를 걸지 않는다', async () => {
    let stopped = false;
    jest.mocked(syncStagedAlarms).mockImplementationOnce(async () => {
      stopped = true;
      invalidatePollSession('j_7');
    });

    await pollOnceNow('j_7', 'start', () => stopped);

    expect(mockEnterReady).not.toHaveBeenCalled();
    expect(await activeJourneys()).toEqual([]);
  });

  it('도착 응답으로 러너가 지워져도 GPS 구독을 정리한다', async () => {
    let stopped = false;
    setAlarmRunnerBridge({ onLocationResponse: () => {}, forget: () => { stopped = true; } });
    mockRequest.mockResolvedValue({ data: { journey_status: 'ARRIVED' } });
    jest.mocked(Location.hasStartedLocationUpdatesAsync).mockResolvedValueOnce(true);

    await pollOnceNow('j_7', 'start', () => stopped);

    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalled();
  });
});
