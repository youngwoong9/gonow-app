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

// 방금 재센터링된 앵커 근처에서 뒤늦게 도착한 앵커 EXIT 이벤트인지 판정한다.
export function isStaleAnchorExit(anchor: LatLng, current: LatLng): { stale: boolean; distanceM: number } {
  const distanceM = haversineMeters(anchor, current);
  return { stale: distanceM < STALE_ANCHOR_EXIT_THRESHOLD_M, distanceM };
}
