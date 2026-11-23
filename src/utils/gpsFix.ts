import * as Location from 'expo-location';
import { dlog } from '@/src/utils/deviceLogger';
import { acquireBestFix, WATCH_INTERVAL_MS, type Fix } from '@/src/utils/gpsFixCore';

function toFix(location: Location.LocationObject): Fix {
  const { latitude, longitude, accuracy } = location.coords;
  return { latitude, longitude, accuracy, timestamp: location.timestamp };
}

// 위치 측정(2초 주기 업데이트를 최대 3회·20초까지 받아 accuracy 50m 이하가 나오면 즉시 확정, 아니면 가장 정확한 값).
// /location 전송과 지오펜스 앵커가 같은 좌표를 쓰도록 호출부는 이 반환값 하나만 사용한다.
export function getAccurateCurrentPosition(label: string): Promise<Fix> {
  return acquireBestFix<Fix>({
    watch: (onFix, onError) =>
      Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: WATCH_INTERVAL_MS, distanceInterval: 0 },
        (location) => onFix(toFix(location)),
        onError,
      ),
    setTimer: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
    now: Date.now,
    log: (message) => dlog('GPS', message),
  }, label);
}
