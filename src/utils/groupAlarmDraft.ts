type EditableFields = {
  date: string;
  ampm: string;
  hour: string;
  minute: string;
  destName: string;
  destAddress: string;
  destLat?: number;
  destLng?: number;
  transport: string;
};

// 한 묶음은 통째로 사용자 값이거나 서버 값이다 — 시각이나 목적지의 일부만 섞이면 안 된다
const FIELD_GROUPS: (keyof EditableFields)[][] = [
  ['date'],
  ['ampm', 'hour', 'minute'],
  ['destName', 'destAddress', 'destLat', 'destLng'],
  ['transport'],
];

// 서버에서 다시 읽은 값에, 직전 서버 값과 달라진(저장 전) 사용자 입력을 얹는다.
export function mergeServerAlarm<T extends EditableFields>(draft: T, previous: T, latest: T): T {
  const merged = { ...latest };
  for (const keys of FIELD_GROUPS) {
    if (!keys.some((key) => draft[key] !== previous[key])) continue;
    for (const key of keys) Object.assign(merged, { [key]: draft[key] });
  }
  return merged;
}
