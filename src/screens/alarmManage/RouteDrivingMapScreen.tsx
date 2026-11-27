import { useRouteCandidateSelection } from '@/src/hooks/useRouteCandidateSelection';
import { type RouteCandidate } from '@/src/api/journeys';
import {
  CandidateCard,
  RouteCandidatesHeader,
  NoCandidatesView,
  isDeadlinePassed,
} from '@/src/components/alarmManage/routeCandidateShared';
import { useMyLocationOverlay, fitCameraToCoords, RouteEndpointMarker } from '@/src/components/alarmManage/routeMapShared';
import { useThemeColors, useIsDarkMode } from '@/src/hooks/useThemeColors';
import { Feather } from '@expo/vector-icons';
import {
  NaverMapPathOverlay,
  NaverMapView,
  type NaverMapViewRef,
} from '@mj-studio/react-native-naver-map';
import { FlatList } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Dimensions, StyleSheet, TouchableOpacity, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

const CAROUSEL_CARD_WIDTH = Dimensions.get('window').width - 40;
const CAROUSEL_CARD_GAP = 12;

// 자가용 후보 화면 — 네이버/카카오맵처럼 지도가 메인이고, 후보 카드들을 하단에 가로로
// 깔아 스와이프하면 지도 위 강조 경로가 같이 바뀐다. 호출부(각 알람 카드 탭 핸들러)가
// 자가용 알람이면 대중교통 목록 화면을 거치지 않고 바로 이 화면으로 push한다.
export default function RouteDrivingMapScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const isDarkMode = useIsDarkMode();
  const params = useLocalSearchParams<{ journeyId?: string; appointmentId?: string; destination: string; myStatus?: string; displayDate?: string; destLat?: string; destLng?: string }>();
  const journeyId = params.journeyId ? Number(params.journeyId) : undefined;
  const appointmentId = params.appointmentId ? Number(params.appointmentId) : undefined;
  const destination = params.destination;
  const myStatus = params.myStatus;
  const destLat = params.destLat ? Number(params.destLat) : null;
  const destLng = params.destLng ? Number(params.destLng) : null;

  const { data, isReadOnly, nowTick, selectingIndex, isCandidateCurrent, handleSelect } = useRouteCandidateSelection({ journeyId, appointmentId, myStatus });
  const candidates = (data?.candidates ?? []).map((candidate, index) => ({ candidate, index }));

  const DRIVING_ACTIVE_PATH_COLOR = colors.driving; // segmentColor()의 DRIVING 색과 통일
  const DRIVING_INACTIVE_PATH_COLOR = colors.muted;
  const mapRef = useRef<NaverMapViewRef>(null);
  const mapReadyRef = useRef(false);
  const { myPosition, locationOverlay } = useMyLocationOverlay();

  // 처음엔 대표("현재 알림") 후보에 포커스 — 못 찾으면(극단적 상황) 0번째.
  const [focusedListIndex, setFocusedListIndex] = useState(() =>
    Math.max(0, candidates.findIndex(({ candidate }) => isCandidateCurrent(candidate)))
  );
  // 병합 로직으로 폴링마다 카드 수가 줄 수 있어(1~3장 유동) 범위를 벗어나면 클램프.
  const safeFocusedListIndex = Math.min(focusedListIndex, candidates.length - 1);

  const focusCamera = (listIndex: number) => {
    if (!mapReadyRef.current) return;
    fitCameraToCoords(mapRef, candidates[listIndex]?.candidate.coords);
  };

  // focusedCoords도 의존성에 넣어서, 포커스된 카드가 그대로여도(500m 이탈마다 재계산되는
  // 후보가 같은 옵션 그룹으로 유지된 경우) 경로 모양이 바뀌면 카메라도 같이 재조정된다
  // (인덱스만 의존하면 "같은 카드인데 경로가 바뀐" 케이스를 놓쳤음). candidates는
  // 매 렌더마다 새 배열이라 그대로 의존성에 넣으면 안 되고, 실제 좌표 배열 참조만 본다 —
  // 폴링으로 실제 데이터가 바뀔 때만 이 참조가 바뀐다(routeCandidatesStore가 불변 갱신).
  const focusedCoords = candidates[safeFocusedListIndex]?.candidate.coords;
  useEffect(() => {
    focusCamera(safeFocusedListIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeFocusedListIndex, focusedCoords]);

  const handleScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const newIndex = Math.round(e.nativeEvent.contentOffset.x / (CAROUSEL_CARD_WIDTH + CAROUSEL_CARD_GAP));
    if (newIndex >= 0 && newIndex < candidates.length && newIndex !== safeFocusedListIndex) {
      setFocusedListIndex(newIndex);
    }
  };

  // 출발/도착 좌표는 옵션(추천/최단시간/무료우선)과 무관하게 항상 동일 지점이라 후보 하나만
  // 있으면 된다 — 다만 무조건 candidates[0]만 보면, 그 후보의 coords가 비어있는 극단적
  // 케이스(경로선 렌더링 쪽에 이미 coords.length < 2 방어가 있다는 게 이 케이스가 실제로
  // 나올 수 있다는 방증)에서 출발/도착 핀이 겹치거나 아예 안 뜬다 — 좌표가 온전한 첫 후보를
  // 찾아 쓴다.
  const anchorCoords = candidates.find(({ candidate }) => (candidate.coords?.length ?? 0) >= 2)?.candidate.coords;
  const origin = anchorCoords?.[0];
  const destinationPoint = anchorCoords?.[anchorCoords.length - 1];

  // 자가용 알람 카드는 대중교통 목록 화면(RouteCandidatesListScreen)을 거치지 않고 바로 이
  // 화면으로 오므로, "아직 후보가 안 왔음/후보가 아예 없음" 상태를 이 화면이 직접 보여줘야
  // 한다. 이 조건은 이 함수의 모든 Hook 호출 뒤에 있어야 Rules of Hooks를 어기지 않는다
  // (RouteMapDetailScreen.tsx의 검문소/알맹이 분리와 같은 이유 — 다만 여기는 화면 자체가
  // 이미 가벼워서 별도 컴포넌트로 쪼갤 필요 없이 조건부 return 하나로 충분하다).
  if (candidates.length === 0) {
    return (
      <SafeAreaView className="flex-1 bg-background" edges={['top', 'bottom']}>
        <RouteCandidatesHeader onBack={() => router.back()} destination={destination} />
        <NoCandidatesView data={data} isDriving destLat={destLat} destLng={destLng} myStatus={myStatus} displayDate={params.displayDate} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'bottom']}>
      <RouteCandidatesHeader onBack={() => router.back()} destination={destination} />
      <View className="flex-1">
        <NaverMapView
          ref={mapRef}
          style={{ flex: 1 }}
          isShowZoomControls={false}
          isNightModeEnabled={isDarkMode}
          // 현위치 오버레이 — useMyLocationOverlay() 훅이 원(주 아이콘)+방향 화살표(보조
          // 아이콘) 조합을 만들어준다(정의부 주석 참고). locationTrackingMode(SDK 자동 추적)는
          // 안 쓰고(기본값 'None') position만 수동으로 넣는다 — 'Follow'/'Face' 트래킹모드는
          // 카메라까지 움직이려 해서 우리가 짠 경로 bounding box 카메라 로직과 충돌한다.
          locationOverlay={locationOverlay}
          onInitialized={() => {
            mapReadyRef.current = true;
            focusCamera(safeFocusedListIndex);
          }}
        >
          {candidates.map(({ candidate }, i) => {
            const coords = (candidate.coords ?? []).map((c) => ({ latitude: c.lat, longitude: c.lng }));
            if (coords.length < 2) return null;
            const isFocused = i === safeFocusedListIndex;
            return (
              <NaverMapPathOverlay
                key={candidate.route_id ?? i}
                coords={coords}
                color={isFocused ? DRIVING_ACTIVE_PATH_COLOR : DRIVING_INACTIVE_PATH_COLOR}
                width={isFocused ? 6 : 4}
                zIndex={isFocused ? 10 : 1}
                // 진행 방향 화살표 — 포커스된 경로에만 표시(비활성 회색 경로까지 화살표를 넣으면
                // 지저분해짐). patternImage가 경로 방향에 맞춰 자동 회전한다.
                {...(isFocused && {
                  patternImage: require('../../../assets/images/route_arrow.png'),
                  patternInterval: 60,
                })}
              />
            );
          })}
          {/* 네이버지도 자체 색상 관례(출발=초록/도착=빨강)와 통일. */}
          {origin && (
            <RouteEndpointMarker
              latitude={origin.lat}
              longitude={origin.lng}
              label="출발"
              symbol="green"
              colors={colors}
            />
          )}
          {destinationPoint && (
            <RouteEndpointMarker
              latitude={destinationPoint.lat}
              longitude={destinationPoint.lng}
              label="도착"
              symbol="red"
              colors={colors}
            />
          )}
        </NaverMapView>

        {/* 지도 컨트롤 버튼 — 캐러셀(하단)과 안 겹치게 지도 영역 우측 상단에 배치. */}
        <View className="absolute top-4 right-4 gap-2.5">
          <TouchableOpacity
            className="w-10 h-10 rounded-full items-center justify-center bg-card"
            style={{ shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3 }}
            disabled={!myPosition}
            onPress={() => {
              if (!myPosition) return;
              mapRef.current?.animateCameraTo({ latitude: myPosition.latitude, longitude: myPosition.longitude, zoom: 17 });
            }}
          >
            <Feather name="crosshair" size={18} className={myPosition ? 'text-foreground' : 'text-muted'} />
          </TouchableOpacity>
          <TouchableOpacity className="w-10 h-10 rounded-full items-center justify-center bg-card" style={{ shadowColor: colors.shadow, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 4, elevation: 3 }} onPress={() => focusCamera(safeFocusedListIndex)}>
            <Feather name="maximize" size={18} className="text-foreground" />
          </TouchableOpacity>
        </View>

        {/* @gorhom/bottom-sheet의 BottomSheetFlatList/ScrollView는 "시트가 언제 드래그 우선권을
            가져갈지"를 콘텐츠의 Y축 스크롤 오프셋만 보고 판단한다(useScrollEventsHandlersDefault
            내부 로직 확인) — 가로 FlatList는 Y오프셋이 항상 0으로 고정돼 있어
            "콘텐츠가 항상 맨 위"로 오인되고 계속 시트가 드래그를 가로챈다. 이 화면엔 더 이상
            바텀시트가 없어 이 문제 자체가 해당 없지만(RN Modal 안에 있을 때의 제약이었음),
            되돌릴 이유가 없어 react-native-gesture-handler의 FlatList를 그대로 유지한다. */}
        <FlatList
          data={candidates}
          keyExtractor={({ index }) => String(index)}
          horizontal
          showsHorizontalScrollIndicator={false}
          snapToInterval={CAROUSEL_CARD_WIDTH + CAROUSEL_CARD_GAP}
          decelerationRate="fast"
          className="absolute left-0 right-0 bottom-5"
          contentContainerStyle={styles.carouselContent}
          onMomentumScrollEnd={handleScrollEnd}
          renderItem={({ item: { candidate, index } }: { item: { candidate: RouteCandidate; index: number } }) => (
            <View style={{ width: CAROUSEL_CARD_WIDTH, marginRight: CAROUSEL_CARD_GAP }}>
              <CandidateCard
                candidate={candidate}
                isCurrent={isCandidateCurrent(candidate)}
                selecting={selectingIndex === index}
                disabled={isReadOnly || isDeadlinePassed(candidate, nowTick)}
                onPress={() => handleSelect(index, candidate)}
              />
            </View>
          )}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  carouselContent: { paddingHorizontal: 20 },
});
