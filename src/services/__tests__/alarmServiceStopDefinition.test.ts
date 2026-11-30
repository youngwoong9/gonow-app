import { alarmService } from '@/src/services/alarmService';
import { hasAlarmNavInfo, saveAlarmNavInfo } from '@/src/tasks/backgroundLocationTask';
import { exitReadyGeofenceMode } from '@/src/tasks/readyGeofenceTask';
import { cancelStagedAlarms } from '@/src/utils/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-location', () => ({
  Accuracy: {},
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
}));
jest.mock('@/src/api/journeys', () => ({}));
jest.mock('@/src/api/appointments', () => ({}));
jest.mock('@/src/api/alarms', () => ({}));
jest.mock('@/src/api/client', () => ({}));
jest.mock('@/src/store/authStore', () => ({ SessionExpiredError: class extends Error {} }));
jest.mock('@/src/store/locationPermissionStore', () => ({}));
jest.mock('@/src/store/routeCandidatesStore', () => ({}));
jest.mock('@/src/store/calendarStore', () => ({}));
jest.mock('@/src/services/alarmEvents', () => ({ emitAlarmLocationUpdate: jest.fn(), forgetAlarmState: jest.fn() }));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));
jest.mock('@/src/utils/notifications', () => ({ cancelStagedAlarms: jest.fn(async () => {}) }));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/kakaoMapDeeplink', () => ({}));
jest.mock('@/src/utils/gpsFix', () => ({}));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: jest.fn(), isRunning: () => false } }));
jest.mock('@/src/tasks/nearDestGeofenceTask', () => ({ exitNearDestGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/departingGeofenceTask', () => ({ exitDepartingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/movingGeofenceTask', () => ({ exitMovingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/readyGeofenceTask', () => ({ exitReadyGeofenceMode: jest.fn(async () => {}) }));

const flush = () => jest.advanceTimersByTimeAsync(0);

describe('백그라운드에서만 시작된 회차가 있는 규칙을 멈출 때', () => {
  beforeEach(async () => {
    // stop()이 거는 15초 타이머가 테스트 뒤에 남지 않게 한다
    jest.useFakeTimers();
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('옛 회차 번호로 멈춰도 새 회차의 예약 알람과 지오펜스를 정리한다', async () => {
    await saveAlarmNavInfo('j_38', { destination: '집', definitionId: 5 });

    alarmService.stopDefinition(5, 37);
    await flush();

    expect(cancelStagedAlarms).toHaveBeenCalledWith('j_38');
    expect(exitReadyGeofenceMode).toHaveBeenCalledWith('j_38');
    expect(await hasAlarmNavInfo('j_38')).toBe(false);
  });

  it('다른 규칙의 회차는 건드리지 않는다', async () => {
    await saveAlarmNavInfo('j_40', { destination: '회사', definitionId: 6 });

    alarmService.stopDefinition(5);
    await flush();

    expect(cancelStagedAlarms).not.toHaveBeenCalled();
    expect(await hasAlarmNavInfo('j_40')).toBe(true);
  });
});
