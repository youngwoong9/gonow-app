import { flipAlarmSwitch } from '../alarmSwitch';

const mockToggleDefinition = jest.fn<Promise<boolean>, [number, number | undefined, boolean]>();
const mockToggleParticipant = jest.fn<Promise<unknown>, [number, boolean]>();

jest.mock('@/src/services/alarmService', () => ({
  alarmService: { toggleDefinition: (d: number, j: number | undefined, e: boolean) => mockToggleDefinition(d, j, e) },
}));
jest.mock('@/src/api/appointments', () => ({
  createAppointmentsApi: () => ({ toggleParticipantAlarm: (id: number, e: boolean) => mockToggleParticipant(id, e) }),
}));
jest.mock('@/src/utils/deviceLogger', () => ({ dlog: jest.fn() }));

type Card = { id: string; enabled: boolean; definitionId?: number; journeyId?: number; appointmentId?: number };

function listOf(...cards: Card[]) {
  let list = cards;
  const set = (next: Card[] | ((prev: Card[]) => Card[])) => { list = typeof next === 'function' ? next(list) : next; };
  return { set, enabled: () => list.map((c) => c.enabled) };
}

describe('flipAlarmSwitch', () => {
  beforeEach(() => {
    mockToggleDefinition.mockReset().mockResolvedValue(true);
    mockToggleParticipant.mockReset().mockResolvedValue({});
  });

  it('개인·막차는 규칙 스위치를 저장하고 화면을 바로 바꾼다', async () => {
    const card = { id: 'a', enabled: true, definitionId: 5, journeyId: 11 };
    const list = listOf(card, { id: 'b', enabled: true, definitionId: 6 });

    const done = flipAlarmSwitch(list.set, card);

    expect(list.enabled()).toEqual([false, true]);
    await done;
    expect(mockToggleDefinition).toHaveBeenCalledWith(5, 11, false);
    expect(mockToggleParticipant).not.toHaveBeenCalled();
  });

  it('개인·막차 저장에 실패하면 되돌린다', async () => {
    mockToggleDefinition.mockResolvedValue(false);
    const card = { id: 'a', enabled: false, definitionId: 5 };
    const list = listOf(card);

    await flipAlarmSwitch(list.set, card);

    expect(list.enabled()).toEqual([false]);
  });

  it('그룹은 서버의 수신 여부만 저장한다', async () => {
    const card = { id: 'g', enabled: true, appointmentId: 7 };
    const list = listOf(card);

    await flipAlarmSwitch(list.set, card);

    expect(mockToggleParticipant).toHaveBeenCalledWith(7, false);
    expect(mockToggleDefinition).not.toHaveBeenCalled();
    expect(list.enabled()).toEqual([false]);
  });

  it('그룹 저장에 실패하면 되돌린다', async () => {
    mockToggleParticipant.mockRejectedValue(new Error('network'));
    const card = { id: 'g', enabled: true, appointmentId: 7 };
    const list = listOf(card);

    await flipAlarmSwitch(list.set, card);

    expect(list.enabled()).toEqual([true]);
  });

  it('저장할 대상이 없는 카드는 바꾸지 않는다', async () => {
    const card = { id: 'x', enabled: true };
    const list = listOf(card);

    await flipAlarmSwitch(list.set, card);

    expect(list.enabled()).toEqual([true]);
  });
});
