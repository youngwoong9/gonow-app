export type LatLng = { latitude: number; longitude: number };

// READY 앵커 반경(500m)의 절반. 진짜 이탈은 약 500m 거리에서 발화하므로 GPS 오차와 지연을 감안해도 통과한다.
export const STALE_ANCHOR_EXIT_THRESHOLD_M = 250;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * sinLng * sinLng;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// 목적지 경계 근처에선 OS(대략 위치)는 "안", 새 GPS는 "밖"으로 갈려, 지오펜스를 걸자마자 ENTER가 다시
// 오는(INITIAL_TRIGGER_ENTER) 핑퐁이 생긴다. 그래서 이 거리 안에서는 걸지 않고 폴링으로 확인한다.
export const DEST_HANDOFF_MIN_DISTANCE_M = 150;
// OS 오차가 위 거리보다 커서 등록 직후 또 울리는 드문 경우의 무한 반복 방지용.
const RAPID_REFIRE_WINDOW_MS = 60 * 1000;

export function isFarEnoughForDestGeofence(current: LatLng, dest: LatLng): boolean {
  return haversineMeters(current, dest) > DEST_HANDOFF_MIN_DISTANCE_M;
}

// 지오펜스 이벤트를 처리했는데 상태가 그대로일 때, 목적지 지오펜스를 다시 걸어도 되는지.
export function canRearmDestGeofence(current: LatLng, dest: LatLng, registeredAt: number): boolean {
  return isFarEnoughForDestGeofence(current, dest) && Date.now() - registeredAt >= RAPID_REFIRE_WINDOW_MS;
}

// 방금 재센터링된 앵커 근처에서 뒤늦게 도착한 앵커 EXIT 이벤트인지 판정한다.
export function isStaleAnchorExit(anchor: LatLng, current: LatLng): { stale: boolean; distanceM: number } {
  const distanceM = haversineMeters(anchor, current);
  return { stale: distanceM < STALE_ANCHOR_EXIT_THRESHOLD_M, distanceM };
}
