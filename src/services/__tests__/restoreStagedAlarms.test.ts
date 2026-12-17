// 알람 복원 때, 앱 밖에서 사라진 알람의 예약 알림과 추적 상태만 정리하는지 검증한다.
import { alarmService, restoreReadyAlarms } from '@/src/services/alarmService';
import { registerGeofenceModes, hasAlarmNavInfo, saveAlarmNavInfo } from '@/src/tasks/backgroundLocationTask';
import { exitReadyGeofenceMode } from '@/src/tasks/readyGeofenceTask';
import { cancelStagedAlarms, getStagedAlarmKeys } from '@/src/utils/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockGetAlarmsByType = jest.fn();
const mockSyncList = jest.fn();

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
jest.mock('@/src/api/alarms', () => ({ createAlarmsApi: () => ({ getAlarmsByType: (type: string) => mockGetAlarmsByType(type) }) }));
jest.mock('@/src/api/client', () => ({}));
jest.mock('@/src/store/authStore', () => ({ SessionExpiredError: class extends Error {} }));
jest.mock('@/src/store/locationPermissionStore', () => ({}));
jest.mock('@/src/store/routeCandidatesStore', () => ({
  useRouteCandidatesStore: { getState: () => ({ getCandidates: () => ({}), hydrateTried: {} }) },
}));
jest.mock('@/src/store/calendarStore', () => ({}));
jest.mock('@/src/services/alarmEvents', () => ({
  emitAlarmLocationUpdate: jest.fn(),
  forgetAlarmState: jest.fn(),
  syncAlarmListWithServer: (alarms: unknown[]) => mockSyncList(alarms),
}));
jest.mock('@/src/utils/permissions', () => ({ getLocationAlwaysStatus: jest.fn(async () => 'granted') }));
jest.mock('@/src/utils/notifications', () => ({
  cancelStagedAlarms: jest.fn(async () => {}),
  getStagedAlarmKeys: jest.fn(async () => []),
}));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/utils/kakaoMapDeeplink', () => ({ toTransportMode: () => 'CAR' }));
jest.mock('@/src/utils/gpsFix', () => ({}));
jest.mock('@/modules/foreground-service', () => ({ __esModule: true, default: { start: jest.fn(), stop: jest.fn(), isRunning: () => false } }));
jest.mock('@/src/tasks/departingGeofenceTask', () => ({ reconcileDepartingGeofences: jest.fn(async () => {}), exitDepartingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/movingGeofenceTask', () => ({ reconcileMovingGeofences: jest.fn(async () => {}), exitMovingGeofenceMode: jest.fn(async () => {}) }));
jest.mock('@/src/tasks/readyGeofenceTask', () => ({ reconcileReadyGeofences: jest.fn(async () => {}), exitReadyGeofenceMode: jest.fn(async () => {}) }));

registerGeofenceModes({
  ...jest.requireMock('@/src/tasks/readyGeofenceTask'),
  ...jest.requireMock('@/src/tasks/departingGeofenceTask'),
  ...jest.requireMock('@/src/tasks/movingGeofenceTask'),
});

const journey = (journeyId: number, status: string, isActive = true) => ({
  alarm_type: 'PERSONAL', journey_id: journeyId, definition_id: journeyId, my_status: status, is_active: isActive,
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockGetAlarmsByType.mockResolvedValue({ data: [] });
  // 남는 알람은 이미 실행 중으로 두어 러너를 새로 만들지 않는다
  jest.spyOn(alarmService, 'isRunning').mockReturnValue(true);
});

it('서버 목록에 없거나 추적 대상이 아닌 알람의 예약만 취소한다', async () => {
  jest.mocked(getStagedAlarmKeys).mockResolvedValue(['j_1', 'j_2', 'j_3', 'j_4', 'a_9']);
  mockGetAlarmsByType.mockImplementation(async (type: string) => ({
    data: type === 'PERSONAL' ? [journey(2, 'ARRIVED'), journey(3, 'READY', false), journey(4, 'DEPARTING')] : [],
  }));

  await restoreReadyAlarms();

  expect(jest.mocked(cancelStagedAlarms).mock.calls.map(([key]) => key)).toEqual(['j_1', 'j_2', 'j_3', 'a_9']);
});

it('목록 조회에 실패하면 아무 예약도 취소하지 않는다', async () => {
  jest.mocked(getStagedAlarmKeys).mockResolvedValue(['j_1']);
  mockGetAlarmsByType.mockRejectedValue(new Error('network'));

  await restoreReadyAlarms();

  expect(cancelStagedAlarms).not.toHaveBeenCalled();
  expect(mockSyncList).not.toHaveBeenCalled();
});

it('조회한 전체 목록을 화면 갱신 판단에 넘긴다', async () => {
  mockGetAlarmsByType.mockImplementation(async (type: string) => ({
    data: type === 'PERSONAL' ? [journey(2, 'ARRIVED')] : [],
  }));

  await restoreReadyAlarms();

  expect(mockSyncList).toHaveBeenCalledWith([journey(2, 'ARRIVED')]);
});

it('예약은 서버 조회보다 먼저 읽는다', async () => {
  const order: string[] = [];
  jest.mocked(getStagedAlarmKeys).mockImplementation(async () => { order.push('staged'); return []; });
  mockGetAlarmsByType.mockImplementation(async () => { order.push('server'); return { data: [] }; });

  await restoreReadyAlarms();

  expect(order[0]).toBe('staged');
});

it('규칙이나 약속이 사라진 알람만 추적을 끝낸다', async () => {
  await saveAlarmNavInfo('j_1', { definitionId: 1 });
  await saveAlarmNavInfo('j_2', { definitionId: 4 }); // 남아 있는 규칙의 지난 회차
  await saveAlarmNavInfo('d_4', { definitionId: 4 });
  await saveAlarmNavInfo('a_9', {});
  const forget = jest.spyOn(alarmService, 'forgetIfExists').mockImplementation(() => {});
  mockGetAlarmsByType.mockImplementation(async (type: string) => ({
    data: type === 'PERSONAL' ? [journey(4, 'DEPARTING')] : [],
  }));

  await restoreReadyAlarms();

  expect(forget.mock.calls).toEqual([[1, undefined], [undefined, 9]]);
  expect(jest.mocked(exitReadyGeofenceMode).mock.calls.map(([key]) => key)).toEqual(['j_1', 'a_9']);
  expect(await hasAlarmNavInfo('j_1')).toBe(false);
  expect(await hasAlarmNavInfo('a_9')).toBe(false);
  expect(await hasAlarmNavInfo('j_2')).toBe(true);
});

it('조회하는 사이 새로 시작한 알람은 지우지 않는다', async () => {
  mockGetAlarmsByType.mockImplementation(async (type: string) => {
    if (type === 'PERSONAL') await saveAlarmNavInfo('j_5', { definitionId: 5 });
    return { data: [] };
  });
  const forget = jest.spyOn(alarmService, 'forgetIfExists').mockImplementation(() => {});

  await restoreReadyAlarms();

  expect(forget).not.toHaveBeenCalled();
});
