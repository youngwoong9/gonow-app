import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { createMembersApi } from '@/src/api/members';
import { usePlaces } from '@/src/hooks/usePlaces';
import { useSignUpStore } from '@/src/store/signUpStore';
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

export default function HomeAddressSetupScreen({ isOnboarding = false }: Props) {
  const colors = useThemeColors();
  const router = useRouter();
  const setHomeInfo = useSignUpStore((s) => s.setHomeInfo);

  const { places, searchKey, loadPlaces, savePlace, deletePlace, resetSearch } = usePlaces();

  const [currentHome, setCurrentHome] = useState<SearchResult | null>(null);
  const [selected, setSelected] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);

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
      setSaved(false);
      loadAll().catch(() => {});
    }, [isOnboarding, loadAll]),
  );

  // 현재 귀가지 + 저장된 HOME 장소 (중복 제거)
  const combinedPlaces = currentHome
    ? [currentHome, ...places.filter((p) => p.name !== currentHome.name)]
    : places;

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
      router.push('/(auth)/leave-time-setup');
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
        setSaved(true);
      } catch (e: any) {
        Alert.alert('저장 실패', e?.message ?? '다시 시도해주세요.');
      } finally {
        setLoading(false);
      }
    }
  };

  const isDisabled = !selected || loading;

  return (
    <SafeAreaView className="flex-1 bg-card">
      {/* 헤더 */}
      <View className="flex-row items-center justify-between py-4 px-4 border-b border-input">
        {/* space-between인 header에서 title이 항상 정중앙에 오려면 양쪽에 항상 같은 폭의
            요소가 있어야 한다 — onboarding 모드에서 뒤로가기 버튼을 아예 안 그리면 자리만
            빈 View로라도 채워서 3칸 구조(왼쪽/제목/오른쪽)를 유지한다. */}
        {!isOnboarding ? (
          <TouchableOpacity className="p-1" onPress={() => router.back()}>
            <Feather name="chevron-left" size={26} className="text-foreground" />
          </TouchableOpacity>
        ) : (
          <View className="w-[34px]" />
        )}
        <Text className="text-[17px] font-semibold text-foreground">귀가지 설정</Text>
        <View className="w-[34px]" />
      </View>

      {/* 주소 검색 공통 컴포넌트 */}
      <AddressSearchView
        key={searchKey}
        initialResults={combinedPlaces}
        selectedId={selected?.id}
        onSelect={(item) => { setSelected(item); setSaved(false); }}
        onDeleteServerPlace={deletePlace}
        selectedIsHome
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
            : saved
              ? <Feather name="check" size={20} className="text-inverseText" />
              : <Text className={`text-base font-bold ${isDisabled ? 'text-foreground' : 'text-primaryForeground'}`}>{isOnboarding ? '다음' : '완료'}</Text>
          }
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
