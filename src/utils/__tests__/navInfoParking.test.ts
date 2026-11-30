import {
  isRepeatingJourney,
  isWaitingForNextOccurrence,
  parkDefinitionEntry,
  parkedDefinitionKey,
  parkOrRemoveNavEntry,
  pruneOrphanDefinitionEntries,
  removeParkedDefinitionEntry,
  saveNavEntry,
} from '../navInfoParking';

type Entry = { repeatDays?: number; definitionId?: number; destination?: string };

describe('isRepeatingJourney', () => {
  it('요일 비트가 있으면 반복이다', () => {
    expect(isRepeatingJourney(127)).toBe(true);
    expect(isRepeatingJourney(0)).toBe(false);
    expect(isRepeatingJourney(undefined)).toBe(false);
    expect(isRepeatingJourney(null)).toBe(false);
  });
});

describe('isWaitingForNextOccurrence', () => {
  const base = { my_status: 'ARRIVED', is_active: true, definition_id: 3, repeat_days: 21 };

  it('오늘 회차가 끝났거나(ARRIVED) 아직 회차가 없는(SCHEDULED) 활성 반복 규칙이면 다음 회차 대기다', () => {
    expect(isWaitingForNextOccurrence(base)).toBe(true);
    expect(isWaitingForNextOccurrence({ ...base, my_status: 'SCHEDULED' })).toBe(true);
  });

  it('진행 중인 회차는 대기가 아니다', () => {
    expect(isWaitingForNextOccurrence({ ...base, my_status: 'READY' })).toBe(false);
    expect(isWaitingForNextOccurrence({ ...base, my_status: 'MOVING' })).toBe(false);
  });

  it('비활성·비반복·그룹(definition_id 없음)은 대기가 아니다', () => {
    expect(isWaitingForNextOccurrence({ ...base, is_active: false })).toBe(false);
    expect(isWaitingForNextOccurrence({ ...base, repeat_days: 0 })).toBe(false);
    expect(isWaitingForNextOccurrence({ ...base, my_status: 'SCHEDULED', definition_id: null })).toBe(false);
  });
});

describe('parkOrRemoveNavEntry', () => {
  it('반복 + 규칙 ID가 있으면 회차 엔트리를 규칙 마커로 옮긴다', () => {
    const map: Record<string, Entry> = { j_10: { repeatDays: 127, definitionId: 3, destination: '사당' } };
    const { map: next, parked } = parkOrRemoveNavEntry(map, 'j_10');
    expect(parked).toBe(true);
    expect(next).toEqual({ d_3: { repeatDays: 127, definitionId: 3, destination: '사당' } });
  });

  it('반복이 아니면 엔트리를 지운다', () => {
    const map: Record<string, Entry> = { j_10: { repeatDays: 0, definitionId: 3 }, j_11: { repeatDays: 1 } };
    const { map: next, parked } = parkOrRemoveNavEntry(map, 'j_10');
    expect(parked).toBe(false);
    expect(next).toEqual({ j_11: { repeatDays: 1 } });
  });

  it('규칙 ID가 없는 구버전 반복 엔트리는 제자리에 남긴다', () => {
    const map: Record<string, Entry> = { j_10: { repeatDays: 5 } };
    const { map: next, parked } = parkOrRemoveNavEntry(map, 'j_10');
    expect(parked).toBe(true);
    expect(next).toEqual(map);
  });

  it('없는 키는 반복이 아닌 것으로 보고 아무것도 지우지 않는다', () => {
    const map: Record<string, Entry> = { j_1: { repeatDays: 1, definitionId: 1 } };
    const { map: next, parked } = parkOrRemoveNavEntry(map, 'j_99');
    expect(parked).toBe(false);
    expect(next).toEqual(map);
  });

  it('입력 맵을 변경하지 않는다', () => {
    const map: Record<string, Entry> = { j_10: { repeatDays: 127, definitionId: 3 } };
    parkOrRemoveNavEntry(map, 'j_10');
    expect(map).toEqual({ j_10: { repeatDays: 127, definitionId: 3 } });
  });
});

describe('saveNavEntry', () => {
  it('새 회차를 저장하면 같은 규칙의 파킹 마커를 지운다', () => {
    const map: Record<string, Entry> = { d_3: { repeatDays: 127, definitionId: 3 } };
    const next = saveNavEntry(map, 'j_11', { repeatDays: 127, definitionId: 3 });
    expect(next).toEqual({ j_11: { repeatDays: 127, definitionId: 3 } });
  });

  it('다른 규칙의 마커는 건드리지 않는다', () => {
    const map: Record<string, Entry> = { d_4: { repeatDays: 1, definitionId: 4 } };
    const next = saveNavEntry(map, 'j_11', { repeatDays: 127, definitionId: 3 });
    expect(Object.keys(next).sort()).toEqual(['d_4', 'j_11']);
  });

  it('규칙 ID가 없는 저장(그룹 등)은 마커에 영향이 없다', () => {
    const map: Record<string, Entry> = { d_3: { repeatDays: 127, definitionId: 3 } };
    const next = saveNavEntry(map, 'a_1', {});
    expect(Object.keys(next).sort()).toEqual(['a_1', 'd_3']);
  });
});

describe('고아 엔트리 정리', () => {
  it('서버 목록에 없는 규칙의 엔트리만 지우고 그룹·규칙 없는 엔트리는 남긴다', () => {
    const map: Record<string, Entry> = {
      j_1: { definitionId: 4 },
      [parkedDefinitionKey(4)]: { definitionId: 4 },
      j_2: { definitionId: 5 },
      a_3: { destination: '그룹' },
    };
    expect(pruneOrphanDefinitionEntries(map, new Set([5]))).toEqual({ j_2: { definitionId: 5 }, a_3: { destination: '그룹' } });
  });
});

describe('마커 직접 조작', () => {
  it('parkDefinitionEntry는 규칙 키로 저장하고 removeParkedDefinitionEntry로 지운다', () => {
    const parked = parkDefinitionEntry<Entry>({}, 7, { repeatDays: 3, definitionId: 7 });
    expect(parked).toEqual({ [parkedDefinitionKey(7)]: { repeatDays: 3, definitionId: 7 } });
    expect(removeParkedDefinitionEntry(parked, 7)).toEqual({});
  });

  it('removeParkedDefinitionEntry는 같은 규칙의 회차 엔트리도 지우고 다른 규칙은 남긴다', () => {
    const map: Record<string, Entry> = {
      j_1: { repeatDays: 127, definitionId: 7 },
      [parkedDefinitionKey(7)]: { repeatDays: 127, definitionId: 7 },
      j_2: { repeatDays: 127, definitionId: 8 },
      a_3: { destination: '그룹' },
    };
    expect(removeParkedDefinitionEntry(map, 7)).toEqual({ j_2: { repeatDays: 127, definitionId: 8 }, a_3: { destination: '그룹' } });
  });
});
