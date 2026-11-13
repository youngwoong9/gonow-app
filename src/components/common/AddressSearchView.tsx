import { useThemeColors } from '@/src/hooks/useThemeColors';
import { AddressResult, PlaceResult, searchAll } from '@/src/api/kakao';
import { Feather } from '@expo/vector-icons';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { PanGestureHandler, PanGestureHandlerGestureEvent, State } from 'react-native-gesture-handler';

export interface SearchResult {
  id: string;
  name: string;
  address: string;
  lat?: number;
  lng?: number;
  serverPlaceId?: number;
  isCurrent?: boolean;
  isHome?: boolean;
}

// 등록된 귀가지 칩의 고정 id(addressSearchHelpers.ts의 withRegisteredHome/buildCurrentSelection
// 참고) — 이 칩은 즐겨찾기(Place)가 아니라 Member.home에서 온 값이라 serverPlaceId가 없고,
// 스와이프 삭제 대상도 아니다.
export const REGISTERED_HOME_ID = 'registered_home';

interface Props {
  initialResults?: SearchResult[];
  selectedId?: string;
  onSelect: (item: SearchResult) => void;
  onDeleteServerPlace?: (serverPlaceId: number) => void;
  placeholder?: string;
  selectedIsHome?: boolean;
}

const DELETE_WIDTH = 70;
const THRESHOLD = -50;
const DEBOUNCE_MS = 300; // 타이핑이 멈추고 이 시간이 지나야 검색 요청을 보냄

const SwipeableResultItem = memo(function SwipeableResultItem({
  item,
  isSelected,
  selectedIsHome,
  onSelect,
  onDelete,
  canDelete,
}: {
  item: SearchResult;
  isSelected: boolean;
  selectedIsHome: boolean;
  onSelect: () => void;
  onDelete: () => void;
  canDelete: boolean;
}) {
  const translateX = useRef(new Animated.Value(0)).current;
  const isOpen = useRef(false);
  const dragX = useRef(0);

  const onGestureEvent = ({ nativeEvent }: PanGestureHandlerGestureEvent) => {
    if (!canDelete) return;
    const x = isOpen.current
      ? Math.min(0, Math.max(-DELETE_WIDTH, -DELETE_WIDTH + nativeEvent.translationX))
      : Math.min(0, Math.max(-DELETE_WIDTH, nativeEvent.translationX));
    dragX.current = x;
    translateX.setValue(x);
  };

  const onHandlerStateChange = ({ nativeEvent }: PanGestureHandlerGestureEvent) => {
    if (!canDelete) return;
    if (nativeEvent.state === State.END) {
      const shouldOpen = dragX.current < THRESHOLD || nativeEvent.velocityX < -800;
      if (shouldOpen) {
        Animated.spring(translateX, { toValue: -DELETE_WIDTH, useNativeDriver: true, overshootClamping: true }).start();
        isOpen.current = true;
      } else {
        Animated.spring(translateX, { toValue: 0, useNativeDriver: true, overshootClamping: true }).start();
        isOpen.current = false;
      }
    }
  };

  const handleDelete = () => {
    Animated.timing(translateX, { toValue: -300, duration: 200, useNativeDriver: true }).start(() => {
      onDelete();
    });
  };

  return (
    <View className="relative">
      {canDelete && (
        <Animated.View
          className="absolute right-3 top-[50%] mt-[-24px] w-12 h-12 justify-center items-center"
          style={{
            opacity: translateX.interpolate({
              inputRange: [-DELETE_WIDTH, 0],
              outputRange: [1, 0],
              extrapolate: 'clamp',
            }),
          }}
        >
          <TouchableOpacity className="w-12 h-12 rounded-full bg-destructive justify-center items-center" onPress={handleDelete} activeOpacity={0.8}>
            <Feather name="trash" size={18} className="text-inverseText" />
          </TouchableOpacity>
        </Animated.View>
      )}
      <PanGestureHandler
        onGestureEvent={onGestureEvent}
        onHandlerStateChange={onHandlerStateChange}
        activeOffsetX={[-8, 8]}
        failOffsetY={[-12, 12]}
        enabled={canDelete}
      >
        <Animated.View style={{ transform: [{ translateX }] }}>
          <TouchableOpacity
            className={`flex-row items-center px-4 py-3.5 ${item.isHome ? 'bg-input' : 'bg-card'}`}
            onPress={onSelect}
          >
            <View className={`w-8 h-8 rounded-full items-center justify-center mr-3 ${isSelected ? 'bg-inverseSurface' : 'bg-border'}`}>
              <Feather
                name={isSelected && selectedIsHome ? 'home' : (item.isHome ? 'home' : 'map-pin')}
                size={16}
                className={isSelected ? 'text-inverseText' : 'text-mutedForeground'}
              />
            </View>
            <View className="flex-1">
              <View className="flex-row items-center gap-1.5 mb-0.5">
                <Text className="text-[15px] font-semibold text-foreground shrink" numberOfLines={1}>{item.name}</Text>
                {item.isHome && (
                  <View className="bg-inverseSurface rounded px-1.5 py-0.5">
                    <Text className="text-[10px] text-inverseText font-medium">등록된 귀가지</Text>
                  </View>
                )}
                {/* 귀가지 배지와 같이 떠도(현재 선택된 주소 == 등록된 귀가지, 막차 알람은
                    기본값이라 흔한 경우) 문제없다 — name이 numberOfLines=1 + flexShrink:1이라
                    배지가 늘어난 만큼 이름만 더 짧게 말줄임(…) 처리될 뿐, 줄바꿈이나 잘림
                    사고는 안 난다. */}
                {item.isCurrent && (
                  <View className="bg-homeTint rounded px-1.5 py-0.5">
                    <Text className="text-[10px] text-success font-medium">현재 설정된 주소</Text>
                  </View>
                )}
              </View>
              <Text className="text-xs text-mutedForeground" numberOfLines={1}>{item.address}</Text>
            </View>
            {isSelected && <Feather name="check" size={18} className="text-foreground" />}
          </TouchableOpacity>
        </Animated.View>
      </PanGestureHandler>
    </View>
  );
});

export default function AddressSearchView({
  initialResults = [],
  selectedId,
  onSelect,
  onDeleteServerPlace,
  placeholder = '지번, 도로명, 건물명으로 검색',
  selectedIsHome = false,
}: Props) {
  const colors = useThemeColors();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>(initialResults);
  const [loading, setLoading] = useState(false);
  const isSearching = query.trim().length > 0;

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 가장 최근에 입력된 검색어 — 응답이 늦게 도착했을 때 이미 지난 검색어의 결과인지 판별용
  // (빠르게 두 번 검색하면 먼저 보낸 요청이 나중에 응답할 수 있어, 최신 검색어와 다르면 그 결과는 버린다)
  const latestQueryRef = useRef('');

  useEffect(() => {
    if (!isSearching) {
      setResults(initialResults);
    }
  }, [initialResults, isSearching]);

  useEffect(() => {
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, []);

  const runSearch = useCallback(async (text: string) => {
    setLoading(true);
    try {
      const { places, addresses } = await searchAll(text);
      if (latestQueryRef.current !== text) return; // 그새 검색어가 바뀜 — 이 결과는 폐기
      const combined: SearchResult[] = [
        ...places.map((p: PlaceResult) => ({
          id: `place_${p.id}`,
          name: p.place_name,
          address: p.road_address_name || p.address_name,
          lat: parseFloat(p.y),
          lng: parseFloat(p.x),
        })),
        ...addresses.map((a: AddressResult, i: number) => ({
          id: `addr_${i}`,
          name: a.road_address?.building_name || a.address_name,
          address: a.road_address?.address_name || a.address?.address_name || a.address_name,
          lat: parseFloat(a.y),
          lng: parseFloat(a.x),
        })),
      ].filter((r) => r.name);
      setResults(combined.length > 0 ? combined : []);
    } catch (e) {
      if (latestQueryRef.current !== text) return;
      console.error('검색 오류:', e);
      setResults([]);
    } finally {
      if (latestQueryRef.current === text) setLoading(false);
    }
  }, []);

  // 검색어를 비우는 동작(✕ 버튼 클릭 포함) 공용 처리 — 대기 중인 디바운스 타이머와
  // latestQueryRef도 같이 정리해야, 이미 취소된 옛 검색어의 응답이 나중에 도착해도 무시된다
  const clearSearch = useCallback(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    latestQueryRef.current = '';
    setQuery('');
    setResults(initialResults);
    setLoading(false);
  }, [initialResults]);

  const handleSearch = useCallback((text: string) => {
    if (text.trim() === '') {
      clearSearch();
      return;
    }

    setQuery(text);
    latestQueryRef.current = text;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);

    // 타이핑이 멈추고 DEBOUNCE_MS가 지나야 실제 검색 요청을 보낸다 — 매 키 입력마다 호출하면
    // 카카오 API 쿼터를 불필요하게 많이 소모하고 화면도 자주 깜빡인다
    debounceTimer.current = setTimeout(() => {
      runSearch(text);
    }, DEBOUNCE_MS);
  }, [clearSearch, runSearch]);

  const handleDelete = (id: string) => {
    const item = results.find((r) => r.id === id);
    if (item?.serverPlaceId) onDeleteServerPlace?.(item.serverPlaceId);
    setResults((prev) => prev.filter((r) => r.id !== id));
  };

  return (
    <View className="flex-1">
      <View className="flex-row items-center mx-4 mb-3 bg-input rounded-[10px] px-3 h-[42px]">
        <Feather name="search" size={15} className="text-mutedForeground" style={{ marginRight: 8 }} />
        <TextInput
          className="flex-1 text-sm text-foreground"
          placeholder={placeholder}
          placeholderTextColor={colors.mutedForeground}
          value={query}
          onChangeText={handleSearch}
          autoCorrect={false}
        />
        {loading && <ActivityIndicator size="small" color={colors.mutedForeground} style={{ marginRight: 4 }} />}
        {query.length > 0 && !loading && (
          <TouchableOpacity onPress={clearSearch}>
            <Feather name="x-circle" size={15} className="text-mutedForeground" />
          </TouchableOpacity>
        )}
      </View>

      <FlatList
        data={results}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={() => (
          <View className="pt-8 items-center">
            <Text className="text-sm text-mutedForeground">검색 결과가 없습니다.</Text>
          </View>
        )}
        ItemSeparatorComponent={() => <View className="bg-border mx-4" style={{ height: StyleSheet.hairlineWidth }} />}
        renderItem={({ item }) => (
          <SwipeableResultItem
            item={item}
            isSelected={selectedId === item.id}
            selectedIsHome={selectedIsHome}
            onSelect={() => onSelect(item)}
            onDelete={() => handleDelete(item.id)}
            // 등록된 귀가지 칩(REGISTERED_HOME_ID)은 스와이프로 지울 수 있는 대상이 아니다 —
            // Member.home에서 온 값이라 여기서 지운다고 실제로 삭제되지도 않고, 그냥 목록에서만
            // 사라지는 건 혼란스럽다(addressSearchHelpers.ts 참고).
            canDelete={!isSearching && item.id !== REGISTERED_HOME_ID}
          />
        )}
      />
    </View>
  );
}
