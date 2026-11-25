type NavEntry = { repeatDays?: number; definitionId?: number };

export function isRepeatingJourney(repeatDays?: number | null): boolean {
  return !!repeatDays;
}

// 파킹 마커 키. 회차 키(j_)와 달리 규칙 ID로 잡아야 회차 ID가 매일 바뀌어도 같은 마커가 유지된다.
export function parkedDefinitionKey(definitionId: number): string {
  return `d_${definitionId}`;
}

export function saveNavEntry<T extends NavEntry>(map: Record<string, T>, key: string, info: T): Record<string, T> {
  const next = { ...map, [key]: info };
  if (info.definitionId != null) delete next[parkedDefinitionKey(info.definitionId)];
  return next;
}

// 반복 여정 + definitionId가 있으면 회차 엔트리를 규칙 마커로 바꾼다(true). definitionId가 없는 구버전 엔트리는
// 제자리 파킹(기존 동작)을 유지한다. 반복이 아니면 엔트리를 지운다(false).
export function parkOrRemoveNavEntry<T extends NavEntry>(
  map: Record<string, T>,
  key: string,
): { map: Record<string, T>; parked: boolean } {
  const entry = map[key];
  if (!isRepeatingJourney(entry?.repeatDays)) {
    const { [key]: _removed, ...rest } = map;
    return { map: rest as Record<string, T>, parked: false };
  }
  if (entry.definitionId == null) return { map, parked: true };
  const { [key]: _removed, ...rest } = map;
  return { map: { ...rest, [parkedDefinitionKey(entry.definitionId)]: entry } as Record<string, T>, parked: true };
}

export function parkDefinitionEntry<T extends NavEntry>(map: Record<string, T>, definitionId: number, info: T): Record<string, T> {
  return { ...map, [parkedDefinitionKey(definitionId)]: info };
}

// 파킹 마커뿐 아니라 같은 규칙의 회차 엔트리(j_)도 지운다 — 규칙이 사라졌는데 회차 엔트리만 남으면 추적 대상으로 오인된다.
export function removeParkedDefinitionEntry<T extends NavEntry>(map: Record<string, T>, definitionId: number): Record<string, T> {
  const markerKey = parkedDefinitionKey(definitionId);
  return Object.fromEntries(
    Object.entries(map).filter(([key, entry]) => key !== markerKey && entry?.definitionId !== definitionId),
  ) as Record<string, T>;
}
