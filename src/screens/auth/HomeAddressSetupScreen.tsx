import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { createMembersApi } from '@/src/api/members';
import { usePlaces } from '@/src/hooks/usePlaces';
import { useSignUpStore } from '@/src/store/signUpStore';
import { useAppNavigation } from '@/src/navigation';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';
import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const membersApi = createMembersApi();

interface Props {
  isOnboarding?: boolean;
}

// 온보딩 중 뒤로 갔다 다시 들어와도 이전에 고른 주소가 선택된 채로 보이게 store에서 복원
function storedOnboardingHome(): SearchResult | null {
  const { home_name, home_address, home_lat, home_lng } = useSignUpStore.getState();
  if (!home_lat || !home_lng) return null;
  return { id: 'onboarding-home', name: home_name, address: home_address, lat: home_lat, lng: home_lng, isHome: true };
}

export default function HomeAddressSetupScreen({ isOnboarding = false }: Props) {
  const colors = useThemeColors();
  const router = useRouter();
  const { goToLeaveTimeSetup } = useAppNavigation();
  const setHomeInfo = useSignUpStore((s) => s.setHomeInfo);

  const { places, searchKey, loadPlaces, savePlace, deletePlace, resetSearch } = usePlaces();

  const [onboardingHome] = useState(() => (isOnboarding ? storedOnboardingHome() : null));
  const [currentHome, setCurrentHome] = useState<SearchResult | null>(null);
  const [selected, setSelected] = useState<SearchResult | null>(onboardingHome);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    const [profile] = await Promise.all([
      membersApi.getMyProfile(),
      loadPlaces(),
    ]);
    const home: SearchResult = {
      id: 'current',
      name: profile.data.home_name,
      address: profile.data.home_address,
      lat: profile.data.home_lat,
      lng: profile.data.home_lng,
      isCurrent: true,
      isHome: true,
    };
    setCurrentHome(home);
    setSelected(home);
  }, [loadPlaces]);

  useFocusEffect(
    useCallback(() => {
      if (isOnboarding) return;
      loadAll().catch(() => {});
    }, [isOnboarding, loadAll]),
  );

  // 현재 귀가지는 목록 위 고정 카드로 따로 보여주고, 목록에는 나머지 저장된 장소만 둔다
  const combinedPlaces = isOnboarding
    ? (onboardingHome ? [onboardingHome] : [])
    : currentHome
      ? places.filter((p) => p.name !== currentHome.name)
      : places;
  const isCurrentSelected = !!currentHome && !!selected
    && selected.name === currentHome.name && selected.address === currentHome.address;

  const handleComplete = async () => {
    if (!selected) return;

    if (isOnboarding) {
      if (!selected.lat || !selected.lng) {
        Alert.alert('주소 오류', '검색을 통해 주소를 선택해주세요.');
        return;
      }
      setHomeInfo({
        home_name: selected.name,
        home_address: selected.address,
        home_lat: selected.lat,
        home_lng: selected.lng,
      });
      goToLeaveTimeSetup();
    } else {
      if (!selected.lat || !selected.lng) {
        Alert.alert('주소 오류', '검색을 통해 주소를 선택해주세요.');
        return;
      }
      setLoading(true);
      try {
        await membersApi.updateHome({
          name: selected.name,
          address: selected.address,
          lat: String(selected.lat),
          lng: String(selected.lng),
        });
        useMemberSettingStore.getState().setHomeLocal(selected.name, selected.address, selected.lat, selected.lng);
        await savePlace(selected);
        await loadAll();
        resetSearch();
      } catch (e: any) {
        Alert.alert('저장 실패', e?.message ?? '다시 시도해주세요.');
      } finally {
        setLoading(false);
      }
    }
  };

  const isDisabled = !selected || loading || (!isOnboarding && isCurrentSelected);

  return (
    <SafeAreaView className="flex-1 bg-card">
      {/* 헤더 */}
      <View className="flex-row items-center justify-between py-4 px-4 border-b border-input">
        <TouchableOpacity className="p-1" onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="뒤로">
          <Feather name="chevron-left" size={26} className="text-foreground" />
        </TouchableOpacity>
        <Text className="text-[17px] font-semibold text-foreground">귀가지 설정</Text>
        <View className="w-[34px]" />
      </View>

      {!isOnboarding && currentHome && (
        <View className="px-4 pt-4 pb-3">
          <Text className="text-[13px] font-medium text-mutedForeground mb-2 pl-1">현재 귀가지</Text>
          <View className="flex-row items-center bg-input rounded-xl px-4 py-3.5">
            <View className="w-8 h-8 rounded-full items-center justify-center mr-3 bg-homeTint">
              <Feather name="home" size={16} className="text-success" />
            </View>
            <View className="flex-1">
              <Text className="text-[15px] font-semibold text-foreground mb-0.5" numberOfLines={1}>{currentHome.name}</Text>
              <Text className="text-xs text-mutedForeground" numberOfLines={1}>{currentHome.address}</Text>
            </View>
          </View>
        </View>
      )}

      {/* 주소 검색 공통 컴포넌트 */}
      <AddressSearchView
        key={searchKey}
        initialResults={combinedPlaces}
        selectedId={selected?.id}
        onSelect={setSelected}
        onDeleteServerPlace={deletePlace}
      />

      {/* 완료 버튼 */}
      <View className="absolute bottom-10 left-0 right-0 items-center">
        <TouchableOpacity
          className={`rounded-3xl py-3.5 px-12 min-w-[140px] items-center ${
            isDisabled ? 'bg-muted' : 'bg-primary'
          }`}
          onPress={handleComplete}
          disabled={isDisabled}
        >
          {loading
            ? <ActivityIndicator color={colors.inverseText} />
            : <Text className={`text-base font-bold ${isDisabled ? 'text-foreground' : 'text-primaryForeground'}`}>{isOnboarding ? '다음' : '완료'}</Text>
          }
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
