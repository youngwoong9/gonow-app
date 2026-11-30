import {
  canRearmDestGeofence,
  DEST_HANDOFF_MIN_DISTANCE_M,
  haversineMeters,
  isFarEnoughForDestGeofence,
  isStaleAnchorExit,
  STALE_ANCHOR_EXIT_THRESHOLD_M,
} from '../geoDistance';

const anchor = { latitude: 37.4979, longitude: 127.0276 };

describe('haversineMeters', () => {
  it('같은 좌표는 0m다', () => {
    expect(haversineMeters(anchor, anchor)).toBe(0);
  });

  it('위도 0.001도는 약 111m다', () => {
    const moved = { latitude: anchor.latitude + 0.001, longitude: anchor.longitude };
    expect(haversineMeters(anchor, moved)).toBeGreaterThan(110);
    expect(haversineMeters(anchor, moved)).toBeLessThan(112);
  });
});

describe('목적지 지오펜스를 걸 수 있는 거리', () => {
  const north = (meters: number) => ({ latitude: anchor.latitude + meters / 111_195, longitude: anchor.longitude });
  const longAgo = () => Date.now() - 2 * 60 * 1000;

  it('150m 바로 안쪽은 걸지 않고, 바깥쪽은 건다', () => {
    expect(isFarEnoughForDestGeofence(north(DEST_HANDOFF_MIN_DISTANCE_M - 5), anchor)).toBe(false);
    expect(isFarEnoughForDestGeofence(north(DEST_HANDOFF_MIN_DISTANCE_M + 5), anchor)).toBe(true);
  });

  it('멀어도 등록한 지 1분이 안 됐으면 다시 걸지 않는다', () => {
    expect(canRearmDestGeofence(north(1000), anchor, Date.now() - 30 * 1000)).toBe(false);
    expect(canRearmDestGeofence(north(1000), anchor, longAgo())).toBe(true);
  });

  it('1분이 지났어도 가까우면 다시 걸지 않는다', () => {
    expect(canRearmDestGeofence(north(100), anchor, longAgo())).toBe(false);
  });
});

describe('isStaleAnchorExit', () => {
  it('재센터링된 앵커와 같은 위치면 낡은 이벤트다', () => {
    expect(isStaleAnchorExit(anchor, anchor).stale).toBe(true);
  });

  it('로그의 낡은 이벤트(소수점 6자리 차이)도 낡은 이벤트다', () => {
    const current = { latitude: 37.497901, longitude: 127.0276 };
    expect(isStaleAnchorExit(anchor, current).stale).toBe(true);
  });

  it('500m 이탈은 진짜 이탈이다', () => {
    const moved = { latitude: anchor.latitude + 0.0045, longitude: anchor.longitude };
    const result = isStaleAnchorExit(anchor, moved);
    expect(result.stale).toBe(false);
    expect(result.distanceM).toBeGreaterThan(490);
  });

  it('임계값 바로 안쪽은 낡은 이벤트, 바깥쪽은 진짜 이탈이다', () => {
    const degPerMeter = 1 / 111_195;
    const inside = { latitude: anchor.latitude + (STALE_ANCHOR_EXIT_THRESHOLD_M - 5) * degPerMeter, longitude: anchor.longitude };
    const outside = { latitude: anchor.latitude + (STALE_ANCHOR_EXIT_THRESHOLD_M + 5) * degPerMeter, longitude: anchor.longitude };
    expect(isStaleAnchorExit(anchor, inside).stale).toBe(true);
    expect(isStaleAnchorExit(anchor, outside).stale).toBe(false);
  });
});
