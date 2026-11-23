// 여러 알람이 출발 알람 저장소(예약 ID·등록 기록)를 동시에 써도 서로의 기록을 지우지 않는지 검증한다.
// notifee·네이티브 모듈은 가짜로 바꾸고, AsyncStorage는 라이브러리 공식 메모리 mock을 쓴다.
/* eslint-disable @typescript-eslint/no-require-imports -- jest.resetModules() 뒤 새 모듈 인스턴스를 받으려면 require가 필요 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@notifee/react-native', () => {
  // 예약은 됐지만 아직 취소되지 않은 알림 ID — getTriggerNotificationIds()가 돌려준다
  const scheduled = new Set<string>();
  let nextId = 0;
  const create = jest.fn(async () => {
    const id = `n${++nextId}`;
    scheduled.add(id);
    return id;
  });
  const remove = jest.fn(async (id: string) => {
    scheduled.delete(id);
  });
  const enumProxy = new Proxy({}, { get: (_t, name) => String(name) });
  const notifee = {
    createChannel: jest.fn(async () => {}),
    createChannelGroup: jest.fn(async () => {}),
    deleteChannel: jest.fn(async () => {}),
    displayNotification: create,
    createTriggerNotification: create,
    cancelTriggerNotification: remove,
    cancelNotification: remove,
    getTriggerNotificationIds: jest.fn(async () => [...scheduled]),
    getDisplayedNotifications: jest.fn(async () => []),
    onBackgroundEvent: jest.fn(),
    __scheduled: scheduled,
  };
  return {
    __esModule: true,
    default: notifee,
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
  default: { stopAlarmSound: jest.fn(), stopAllAlarmSounds: jest.fn(), startAlarmSound: jest.fn(), setPendingAlarm: jest.fn(), clearPendingAlarm: jest.fn() },
}));

jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));

type NotificationsModule = typeof import('../notifications');

let notifications: NotificationsModule;
let storage: typeof import('@react-native-async-storage/async-storage').default;
let notifee: any;

// 1시간 뒤 — 이미 지난 시각이면 syncStagedAlarms가 1.5초 대기하므로 미래 시각을 쓴다
const futureTime = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

function sync(journeyId: number, departureAlarmTime: string, whichStation: string | null = '강남역') {
  return notifications.syncStagedAlarms(
    `j_${journeyId}`, 'personal', '목적지', journeyId, undefined, 10, whichStation, departureAlarmTime,
  );
}

async function storedIds(key: string): Promise<string[]> {
  const raw = await storage.getItem(`gonow_trigger_ids:${key}`);
  return raw ? JSON.parse(raw) : [];
}

beforeEach(() => {
  // 모듈 안의 메모리 캐시·잠금·가짜 저장소를 테스트마다 새로 시작한다
  jest.resetModules();
  // 공식 mock은 CommonJS라 default 없이 객체 자체를 내보낸다
  const asyncStorageModule = require('@react-native-async-storage/async-storage');
  storage = asyncStorageModule.default ?? asyncStorageModule;
  notifee = require('@notifee/react-native').default;
  notifications = require('../notifications');
});

test('두 알람이 동시에 예약해도 각자의 예약 ID가 모두 남는다', async () => {
  const morning = futureTime();
  const evening = futureTime();

  await Promise.all([sync(1, morning), sync(2, evening)]);

  // 알람마다 1차(즉시) + 2차(예약) 2개
  expect(await storedIds('j_1')).toHaveLength(2);
  expect(await storedIds('j_2')).toHaveLength(2);
  expect(await storage.getItem('gonow_staging_fingerprint:j_1')).not.toBeNull();
  expect(await storage.getItem('gonow_staging_fingerprint:j_2')).not.toBeNull();
});

test('한 알람을 취소해도 다른 알람의 예약과 등록 기록은 그대로다', async () => {
  await Promise.all([sync(1, futureTime()), sync(2, futureTime())]);
  const morningIds = await storedIds('j_1');
  const eveningIds = await storedIds('j_2');

  await notifications.cancelStagedAlarms('j_1');

  expect(await storedIds('j_1')).toEqual([]);
  expect(await storage.getItem('gonow_staging_fingerprint:j_1')).toBeNull();
  morningIds.forEach(id => expect(notifee.__scheduled.has(id)).toBe(false));

  expect(await storedIds('j_2')).toEqual(eveningIds);
  eveningIds.forEach(id => expect(notifee.__scheduled.has(id)).toBe(true));
  expect(await storage.getItem('gonow_staging_fingerprint:j_2')).not.toBeNull();
});

test('같은 값으로 다시 동기화하면 재등록하지 않고, 값이 바뀌면 옛 예약을 취소하고 새로 등록한다', async () => {
  const first = futureTime();
  await sync(1, first);
  const firstIds = await storedIds('j_1');

  await sync(1, first);
  expect(await storedIds('j_1')).toEqual(firstIds);

  const changed = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  await sync(1, changed);
  const changedIds = await storedIds('j_1');
  expect(changedIds).toHaveLength(2);
  expect(changedIds).not.toEqual(firstIds);
  firstIds.forEach(id => expect(notifee.__scheduled.has(id)).toBe(false));
});

test('같은 알람에 동시에 두 번 동기화해도 한 번만 등록된다', async () => {
  const time = futureTime();

  await Promise.all([sync(1, time), sync(1, time)]);

  expect(await storedIds('j_1')).toHaveLength(2);
  expect(notifee.createTriggerNotification).toHaveBeenCalledTimes(2); // 1차 1번 + 2차 1번
});

test('로그아웃 전체 정리는 모든 알람의 예약·등록 기록과 옛 저장 항목을 지운다', async () => {
  const time = futureTime();
  await Promise.all([sync(1, time), sync(2, futureTime())]);
  await storage.setItem('gonow_trigger_ids', '{}');
  await storage.setItem('gonow_staging_fingerprint', '{}');

  await notifications.cancelAllStagedAlarms();

  const remaining = (await storage.getAllKeys()).filter(k => k.startsWith('gonow_trigger_ids') || k.startsWith('gonow_staging_fingerprint'));
  expect(remaining).toEqual([]);
  expect(notifee.__scheduled.size).toBe(0);

  // 메모리 캐시도 비워져서, 재로그인 후 같은 값이 와도 "이미 등록됨"으로 건너뛰지 않는다
  await sync(1, time);
  expect(await storedIds('j_1')).toHaveLength(2);
});
