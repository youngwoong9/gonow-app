// FCM Data의 journey_ids/appointment_ids는 콤마로 이은 문자열이다
export function parseIdList(value: unknown): number[] {
  if (value == null || value === '') return [];
  return String(value).split(',').map(Number).filter((id) => !Number.isNaN(id));
}
