import { createJourneysApi, timeOfDayToAmpmHourMinute, trackingActionAfterSave } from '../journeys';
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';

const mockRequest = jest.fn();

jest.mock('../client', () => ({
  createApiClient: () => ({ request: (...args: unknown[]) => mockRequest(...args) }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));

describe('trackingActionAfterSave', () => {
  it('오늘 회차가 READY면 그 회차 추적을 시작한다', () => {
    expect(trackingActionAfterSave({ journey_id: 7, journey_status: 'READY' }))
      .toEqual({ type: 'start', journeyId: 7 });
  });

  it('수정 후 SCHEDULED면 수정 전에 추적하던 회차를 정지한다', () => {
    expect(trackingActionAfterSave({ journey_id: 7, journey_status: 'SCHEDULED' }, 7))
      .toEqual({ type: 'stop', journeyId: 7 });
  });

  it('수정 후 오늘 회차가 없으면 수정 전에 추적하던 회차를 정지한다', () => {
    expect(trackingActionAfterSave(null, 7)).toEqual({ type: 'stop', journeyId: 7 });
  });

  it('생성 직후 SCHEDULED이거나 회차가 없으면 아무 것도 하지 않는다', () => {
    expect(trackingActionAfterSave({ journey_id: 7, journey_status: 'SCHEDULED' })).toEqual({ type: 'none' });
    expect(trackingActionAfterSave(null)).toEqual({ type: 'none' });
  });

  it('수정했어도 이동 중인 상태(MOVING 등)는 건드리지 않는다', () => {
    expect(trackingActionAfterSave({ journey_id: 7, journey_status: 'MOVING' }, 7)).toEqual({ type: 'none' });
  });
});

describe('timeOfDayToAmpmHourMinute', () => {
  it.each([
    ['19:00:00', { ampm: '오후', hour: '7', minute: '00' }],
    ['07:05:00', { ampm: '오전', hour: '7', minute: '05' }],
    ['00:30:00', { ampm: '오전', hour: '12', minute: '30' }],
    ['12:00:00', { ampm: '오후', hour: '12', minute: '00' }],
    ['23:55:00', { ampm: '오후', hour: '11', minute: '55' }],
  ])('%s를 휠 값으로 바꾼다', (input, expected) => {
    expect(timeOfDayToAmpmHourMinute(input)).toEqual(expected);
  });

  it('null이면 자리표시자를 돌려준다', () => {
    expect(timeOfDayToAmpmHourMinute(null)).toEqual({ ampm: '오전', hour: '12', minute: '00' });
  });
});

describe('규칙 기반 관리 API', () => {
  const clear = jest.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    mockRequest.mockReset();
    clear.mockClear();
    jest.spyOn(useRouteCandidatesStore, 'getState').mockReturnValue({ clear } as never);
  });

  afterEach(() => jest.restoreAllMocks());

  const saved = (journeyId: number) => ({ data: { definition_id: 5, today: { journey_id: journeyId, journey_status: 'READY' } } });

  it('개인 생성은 규칙 API로 POST한다', async () => {
    mockRequest.mockResolvedValue(saved(9));
    await createJourneysApi().createPersonal({} as never);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/personal', expect.objectContaining({ method: 'POST' }));
  });

  it('개인 수정은 규칙 ID로 PUT하고 응답의 오늘 회차 후보 캐시를 비운다', async () => {
    mockRequest.mockResolvedValue(saved(9));
    await createJourneysApi().updatePersonal(5, {} as never);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/personal/5', expect.objectContaining({ method: 'PUT' }));
    expect(clear).toHaveBeenCalledWith('j_9');
  });

  it('오늘 회차가 없으면 후보 캐시를 비우지 않는다', async () => {
    mockRequest.mockResolvedValue({ data: { definition_id: 5, today: null } });
    await createJourneysApi().updateLastTransit(5, {} as never);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/last-transit/5', expect.objectContaining({ method: 'PUT' }));
    expect(clear).not.toHaveBeenCalled();
  });

  it('스위치는 규칙 ID로 PATCH한다', async () => {
    mockRequest.mockResolvedValue({ data: null });
    await createJourneysApi().toggleActive(7, false);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/7/active', {
      method: 'PATCH',
      body: JSON.stringify({ is_active: false }),
    });
  });

  it('삭제는 규칙 ID로 DELETE하고 추적 회차 ID가 있으면 그 후보 캐시를 비운다', async () => {
    mockRequest.mockResolvedValue({ data: null });
    await createJourneysApi().deleteDefinition(3, 11);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/3', { method: 'DELETE' });
    expect(clear).toHaveBeenCalledWith('j_11');
  });

  it('추적 회차 ID가 없으면 삭제해도 후보 캐시를 건드리지 않는다', async () => {
    mockRequest.mockResolvedValue({ data: null });
    await createJourneysApi().deleteDefinition(3);
    expect(clear).not.toHaveBeenCalled();
  });

  it('수정 화면 조회는 규칙 상세 API를 쓴다', async () => {
    mockRequest.mockResolvedValue({ data: {} });
    await createJourneysApi().getDefinition(4);
    expect(mockRequest).toHaveBeenCalledWith('/api/journey-definitions/4', { method: 'GET' });
  });

  it('회차 상세 조회는 기존 여정 API를 그대로 쓴다', async () => {
    mockRequest.mockResolvedValue({ data: {} });
    await createJourneysApi().getJourney(8);
    expect(mockRequest).toHaveBeenCalledWith('/api/journeys/8', { method: 'GET' });
  });
});
