// 도착 확인·2차 알람 버튼은 앱 상태와 무관하게 같은 함수로 처리한다.
import { handleArrivalAnswer } from '@/src/services/arrivalAnswer';
import { acknowledgeSecondAlarm, PREVIEW_ALARM_KEY } from '@/src/utils/notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import notifee from '@notifee/react-native';
import DepartureAlarmNative from '@/modules/departure-alarm-native';

const mockArrive = jest.fn();
const mockArriveParticipant = jest.fn();
const mockCompleteArrival = jest.fn(async (_key: string) => {});

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@notifee/react-native', () => {
  const enumProxy = new Proxy({}, { get: (_t, name) => String(name) });
  return {
    __esModule: true,
    default: {
      onBackgroundEvent: jest.fn(),
      cancelNotification: jest.fn(async () => {}),
      cancelTriggerNotification: jest.fn(async () => {}),
      getTriggerNotificationIds: jest.fn(async () => []),
      getDisplayedNotifications: jest.fn(async () => []),
    },
    AndroidCategory: enumProxy,
    AndroidImportance: enumProxy,
    AndroidNotificationSetting: enumProxy,
    AndroidStyle: enumProxy,
    AndroidVisibility: enumProxy,
    AuthorizationStatus: enumProxy,
    EventType: enumProxy,
    TriggerType: enumProxy,
  };
});
jest.mock('@/modules/departure-alarm-native', () => ({
  __esModule: true,
  default: { stopAlarmSound: jest.fn(), clearPendingAlarm: jest.fn() },
}));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));
jest.mock('@/src/api/journeys', () => ({ createJourneysApi: () => ({ arrive: mockArrive }) }));
jest.mock('@/src/api/appointments', () => ({ createAppointmentsApi: () => ({ arriveParticipant: mockArriveParticipant }) }));
jest.mock('@/src/tasks/backgroundLocationTask', () => ({
  completeArrival: (key: string) => mockCompleteArrival(key),
  isPermanentLocationFailure: (e: { status?: number }) => e?.status === 400,
}));

const cancelNotification = notifee.cancelNotification as jest.Mock;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockArrive.mockReset().mockResolvedValue({});
  mockArriveParticipant.mockReset().mockResolvedValue({});
  mockCompleteArrival.mockClear();
  cancelNotification.mockClear();
  (DepartureAlarmNative.stopAlarmSound as jest.Mock).mockClear();
});

describe('도착 확인 버튼', () => {
  it('서버가 받으면 알림을 지우고 도착 정리를 한다', async () => {
    await handleArrivalAnswer('arrival-yes', 'n1', { journeyId: '7' });

    expect(mockArrive).toHaveBeenCalledWith(7);
    expect(cancelNotification).toHaveBeenCalledWith('n1');
    expect(mockCompleteArrival).toHaveBeenCalledWith('j_7');
  });

  it('그룹은 참가자 도착으로 보낸다', async () => {
    await handleArrivalAnswer('arrival-yes', 'n1', { appointmentId: '3' });

    expect(mockArriveParticipant).toHaveBeenCalledWith(3);
    expect(mockCompleteArrival).toHaveBeenCalledWith('a_3');
  });

  it('통신에 실패하면 알림을 남기고 추적을 유지한다', async () => {
    mockArrive.mockRejectedValue(new Error('offline'));

    await handleArrivalAnswer('arrival-yes', 'n1', { journeyId: '7' });

    expect(cancelNotification).not.toHaveBeenCalled();
    expect(mockCompleteArrival).not.toHaveBeenCalled();
  });

  it('서버가 거절하면 알림만 지우고 추적은 유지한다', async () => {
    mockArrive.mockRejectedValue(Object.assign(new Error('NEARDEST 아님'), { status: 400 }));

    await handleArrivalAnswer('arrival-yes', 'n1', { journeyId: '7' });

    expect(cancelNotification).toHaveBeenCalledWith('n1');
    expect(mockCompleteArrival).not.toHaveBeenCalled();
  });

  it('아니오는 알림만 지운다', async () => {
    await handleArrivalAnswer('arrival-no', 'n1', { journeyId: '7' });

    expect(cancelNotification).toHaveBeenCalledWith('n1');
    expect(mockArrive).not.toHaveBeenCalled();
    expect(mockCompleteArrival).not.toHaveBeenCalled();
  });
});

describe('2차 알람 확인 처리', () => {
  it('소리를 멈추고 같은 시각의 재등록을 막는 기록을 남긴다', async () => {
    await AsyncStorage.setItem('gonow_trigger_ids:j_7', JSON.stringify(['n1']));

    await acknowledgeSecondAlarm('j_7');

    expect(DepartureAlarmNative.stopAlarmSound).toHaveBeenCalledWith('j_7', true);
    expect(await AsyncStorage.getItem('gonow_trigger_ids:j_7')).toBeNull();
  });

  it('미리듣기 알람은 소리만 멈춘다', async () => {
    await acknowledgeSecondAlarm(PREVIEW_ALARM_KEY);

    expect(DepartureAlarmNative.stopAlarmSound).toHaveBeenCalledWith(PREVIEW_ALARM_KEY, true);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
});
