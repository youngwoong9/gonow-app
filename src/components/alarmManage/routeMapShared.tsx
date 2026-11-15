import { type ThemeColors } from '@/src/hooks/useThemeColors';
import { NaverMapMarkerOverlay, type NaverMapViewRef } from '@mj-studio/react-native-naver-map';
import * as Location from 'expo-location';
import { MaterialIcons } from '@expo/vector-icons';
import { memo, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';

// RouteDrivingMapScreen.tsx/RouteMapDetailScreen.tsx(동선 보기 상세 화면)가 공유하는 지도
// 관련 유틸/컴포넌트.

const CAMERA_MARGIN_RATIO = 0.25; // 경로 bounding box 폭/높이의 25%만큼 상하좌우 여백 확보
const MIN_CAMERA_PAD_DEG = 0.004; // 아주 짧은 경로(bounding box가 거의 0)에서도 최소 여백 보장(약 400m)
// 나침반 EMA 스무딩 강도/보간 시간 — 렌더와 무관한 순수 상수라 컴포넌트 본문이 아니라
// 모듈 스코프에 둔다(매 렌더 재선언될 이유가 없는 값).
const HEADING_EMA_ALPHA = 0.8;
const HEADING_INTERP_MS = 200;
const ENDPOINT_PIN_WIDTH = 35.4;
const ENDPOINT_PIN_HEIGHT = 28.3; // 비트맵 비율(160:212) 그대로면 폭 대비 너무 길쭉해 보여 명시적으로 낮춤

// 출발/도착 마커 — SDK 기본 제공 심볼(symbol:'green'/'red')을 그대로 쓴다(직접 그린
// 물방울 핀이 못생겨서 폐기). 캡션은 핀 머리 위쪽에 별도 라벨로 띄운다
// (align:'Top' + offset) — 이전엔 align:'Center'로 핀 머리 안에 얹었는데, 이 프리셋들의
// 핀 머리 중앙엔 흰 역삼각형이 비트맵으로 구워져 있어(AAR 안 navermap_default_marker_icon_*.png
// 실측 확인) 텍스트와 계속 겹쳐 보였다. anchor 기본값이 이미 {x:0.5, y:1}(핀 바닥 끝이
// 좌표를 가리킴)이라 별도 지정 불필요. zIndex 기본값이 0이라 경로선(zIndex 최대 10, 포커스
// 시 patternImage로 화살표까지 얹음)보다 낮으면 화살표가 마커 위를 덮어버린다(출발점이
// 경로 시작점과 같아서 패턴의 첫 화살표가 핀과 겹침) — 경로보다
// 항상 위에 그려지도록 여유 있게 높인다.
const ENDPOINT_PIN_Z_INDEX = 50;

export const RouteEndpointMarker = memo(function RouteEndpointMarker({ latitude, longitude, label, symbol, colors }: { latitude: number; longitude: number; label: string; symbol: 'green' | 'red'; colors: ThemeColors }) {
  return (
    <NaverMapMarkerOverlay
      latitude={latitude}
      longitude={longitude}
      width={ENDPOINT_PIN_WIDTH}
      height={ENDPOINT_PIN_HEIGHT}
      zIndex={ENDPOINT_PIN_Z_INDEX}
      image={{ symbol }}
      caption={{
        text: label,
        align: 'Top',
        offset: 4,
        color: colors.shadow,
        haloColor: colors.inverseText,
        textSize: 10,
      }}
    />
  );
});

const STATION_PILL_Z_INDEX = 40; // 경로선(10)보다 위, 출발/도착 핀(50)보다는 아래
const STATION_PILL_HEIGHT = 20;

// 승차역/환승역 알약(pill) 마커 — 네이버지도 네이티브 앱의 "지하철 로고+역이름을 하나의
// 도형 안에 묶은" 스타일을 재현한다. 라이브러리가
// 기본 제공하는 image+caption 조합(아이콘과 텍스트가 분리됨)으로는 이 모양이 안 나와서,
// NaverMapMarkerOverlay의 5번째 image 타입(Custom React View)을 쓴다 — 공식 문서가 "많이
// 생성되면 성능에 영향"이라 경고하지만, 경로 하나당 역은 보통 1~4개뿐이라 괜찮다고 판단.
export const StationMarker = memo(function StationMarker({
  latitude, longitude, name, color, mode, colors,
}: { latitude: number; longitude: number; name: string; color: string; mode: 'SUBWAY' | 'BUS'; colors: ThemeColors }) {
  // 역/정류장 이름 길이에 따라 알약 너비를 대략 맞춘다(동적 텍스트 측정 API가 없어
  // 추정치 사용). 상한을 두지 않는다 — numberOfLines={1}과 맞물려 긴 이름이 "..."으로
  // 생략되느니 이름 전체가 다 보이는 쪽이 낫다는 판단.
  const width = Math.max(48, 20 + name.length * 10);
  return (
    <NaverMapMarkerOverlay
      latitude={latitude}
      longitude={longitude}
      width={width}
      height={STATION_PILL_HEIGHT}
      anchor={{ x: 0.5, y: 0.5 }}
      zIndex={STATION_PILL_Z_INDEX}
    >
      <View
        key={`${name}/${color}/${width}`}
        collapsable={false}
        className="flex-row items-center justify-center gap-[3px] bg-card rounded-[10px] border-[1.2px] px-1.5"
        style={{
          width, height: STATION_PILL_HEIGHT, borderColor: color,
          shadowColor: colors.shadow, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.2, shadowRadius: 2, elevation: 2,
        }}
      >
        <MaterialIcons name={mode === 'BUS' ? 'directions-bus' : 'directions-subway'} size={11} color={color} />
        <Text className="text-[9px] font-bold text-foreground shrink" numberOfLines={1}>{name}</Text>
      </View>
    </NaverMapMarkerOverlay>
  );
});

// 현재 위치 + 방향 화살표 오버레이 — RouteDrivingMapScreen과 RouteMapDetailScreen이
// 공용으로 쓴다. 위치(GPS)와 방향(나침반)은 완전히 다른 센서라 따로
// 구독한다. watchPositionAsync의 heading은 "GPS 이동 방향"이라 실제로 움직여야만 값이
// 나오고 제자리에 서서 폰만 돌리면 안 바뀐다 — 정지 상태에서도 반응하려면
// 자기장 센서 기반인 watchHeadingAsync(나침반)를 써야 한다.
//
// expo-location의 watchHeadingAsync(안드로이드)는 TYPE_ACCELEROMETER+TYPE_MAGNETIC_FIELD를
// SENSOR_DELAY_NORMAL(대략 200ms 간격)로 묶어서 계산한다(자이로 없음, expo-location
// 네이티브 소스로 직접 확인) — 원시 이벤트 자체가 드문드문 오고 노이즈도 있다.
// 2단계로 처리한다: ① 원시값을 지수평활(EMA, 각도 wraparound 보정)로 먼저 눌러서 "노이즈
// 없는 목표값"을 만들고, ② 그 목표값으로 "직전 표시값→새 목표값"을 시간 기준 선형 보간해서
// 화면 갱신 자체도 매끄럽게 잇는다. alpha는 0.8까지 올려 원시값을 거의 그대로 따라가게 하되(최소한의 노이즈 방어만 남김),
// 보간 시간은 원시 이벤트 간격(~200ms)과 1:1로 맞춰서 다음 값이 도착하는 순간 직전에
// 보간이 끝나도록 했다 — 정지 구간도, 지연도 둘 다 최소화하는 조합.
export function useMyLocationOverlay() {
  const [myPosition, setMyPosition] = useState<{ latitude: number; longitude: number } | null>(null);
  const [myBearing, setMyBearing] = useState(0);
  const emaBearingRef = useRef(0);
  const bearingFromRef = useRef(0);
  const bearingToRef = useRef(0);
  const bearingStartRef = useRef(Date.now());
  useEffect(() => {
    // cancelled 가드 — await 도중(특히 첫 await인 권한 확인)에 컴포넌트가 빨리
    // 언마운트되면(지도 화면을 빠르게 열었다 닫는 등) cleanup 함수가 구독이 생기기도 전에
    // 먼저 실행되고, 뒤늦게 await가 풀리며 구독이 시작되면 그걸 정리할 방법이 없어 GPS/나침반
    // 센서가 화면이 닫힌 뒤에도 계속 돌아가는 누수가 생긴다 — 각
    // await 지점마다 취소 여부를 다시 확인해서 이미 취소됐으면 그 자리에서 바로 구독을 해제한다.
    let cancelled = false;
    let positionSub: Location.LocationSubscription | undefined;
    let headingSub: Location.LocationSubscription | undefined;
    let flushTimer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (cancelled || status !== 'granted') return; // GPS 폴링이 이미 전제하는 권한이라 요청 없이 상태만 확인
      const posSub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 2000, distanceInterval: 5 },
        (loc) => setMyPosition({ latitude: loc.coords.latitude, longitude: loc.coords.longitude })
      );
      if (cancelled) { posSub.remove(); return; }
      positionSub = posSub;
      const headSub = await Location.watchHeadingAsync((h) => {
        // trueHeading이 -1이면 보정 전(자기장 센서 워밍업 중) — 그 경우 갱신 무시.
        if (h.trueHeading < 0) return;
        // ① EMA로 원시값 자체를 먼저 눌러서 노이즈 없는 목표값을 만든다.
        const emaDiff = ((h.trueHeading - emaBearingRef.current + 540) % 360) - 180;
        emaBearingRef.current = (emaBearingRef.current + emaDiff * HEADING_EMA_ALPHA + 360) % 360;
        // ② 지금 보간 중이던 지점(중간값)을 새 시작점으로 이어받아야 각도가 끊기지 않는다 —
        // 항상 이전 목표값에서 시작하면, 보간이 끝나기 전에 다음 목표값이 도착했을 때 되돌아갔다
        // 다시 가는 것처럼 보일 수 있다.
        const elapsed = Math.min(1, (Date.now() - bearingStartRef.current) / HEADING_INTERP_MS);
        const prevDiff = ((bearingToRef.current - bearingFromRef.current + 540) % 360) - 180;
        bearingFromRef.current = (bearingFromRef.current + prevDiff * elapsed + 360) % 360;
        bearingToRef.current = emaBearingRef.current;
        bearingStartRef.current = Date.now();
      });
      if (cancelled) { headSub.remove(); return; }
      headingSub = headSub;
      flushTimer = setInterval(() => {
        const t = Math.min(1, (Date.now() - bearingStartRef.current) / HEADING_INTERP_MS);
        const diff = ((bearingToRef.current - bearingFromRef.current + 540) % 360) - 180;
        setMyBearing((bearingFromRef.current + diff * t + 360) % 360);
      }, 33); // 약 30fps — 100ms 대비 스텝이 훨씬 촘촘해 눈에 띄는 끊김이 사라진다
    })().catch(() => {});
    return () => {
      cancelled = true;
      positionSub?.remove();
      headingSub?.remove();
      if (flushTimer) clearInterval(flushTimer);
    };
  }, []);

  const locationOverlay = myPosition
    ? {
        isVisible: true as const,
        position: myPosition,
        bearing: myBearing,
        image: require('../../../assets/images/location_dot.png'),
        imageWidth: 32,
        imageHeight: 32,
        subImage: require('../../../assets/images/location_arrow.png'),
        subImageWidth: 18,
        subImageHeight: 16,
        subAnchor: { x: 0.5, y: 1 },
      }
    : { isVisible: false as const };

  return { myPosition, locationOverlay };
}

// 좌표 배열의 bounding box에 맞춰 카메라를 이동 — RouteDrivingMapScreen/RouteMapDetailScreen
// 공용. animateCameraWithTwoCoords엔 padding 옵션이 없어서, 경로
// bounding box 자체를 살짝 부풀려서 넘긴다 — 안 그러면 경로가 화면 가장자리에 딱 붙어
// 답답해 보인다. MIN_CAMERA_PAD_DEG는 아주 짧은 경로(bounding box가 거의
// 0)에서도 최소 여백을 보장.
export function fitCameraToCoords(
  mapRef: React.RefObject<NaverMapViewRef | null>,
  coords: { lat: number; lng: number }[] | null | undefined,
  pivot: { x: number; y: number } = { x: 0.5, y: 0.38 },
) {
  if (!coords || coords.length < 2) return;
  const lats = coords.map((c) => c.lat);
  const lngs = coords.map((c) => c.lng);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const latPad = Math.max((maxLat - minLat) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
  const lngPad = Math.max((maxLng - minLng) * CAMERA_MARGIN_RATIO, MIN_CAMERA_PAD_DEG);
  mapRef.current?.animateCameraWithTwoCoords({
    coord1: { latitude: minLat - latPad, longitude: minLng - lngPad },
    coord2: { latitude: maxLat + latPad, longitude: maxLng + lngPad },
    pivot,
  });
}
