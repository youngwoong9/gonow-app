import { createPlacesApi, SavedPlace } from '@/src/api/places';
import { SearchResult } from '@/src/components/common/AddressSearchView';
import { useCallback, useState } from 'react';

const placesApi = createPlacesApi();

function toSearchResult(p: SavedPlace): SearchResult {
  return {
    id: `server_${p.place_id}`,
    name: p.name,
    address: p.address,
    lat: p.lat,
    lng: p.lng,
    serverPlaceId: p.place_id,
  };
}

function parseKakaoId(searchResultId: string): number {
  return searchResultId.startsWith('place_')
    ? parseInt(searchResultId.replace('place_', ''), 10)
    : 0;
}

// 개인/그룹/막차 알람이 전부 공유하는 즐겨찾기 목록(2026-09-16, place_type 구분 폐기).
export function usePlaces() {
  const [places, setPlaces] = useState<SearchResult[]>([]);
  const [searchKey, setSearchKey] = useState(0);

  const loadPlaces = useCallback(async () => {
    try {
      const res = await placesApi.getPlaces();
      setPlaces(res.data.map(toSearchResult));
    } catch {}
  }, []);

  const savePlace = useCallback(async (item: SearchResult): Promise<void> => {
    if (item.serverPlaceId || !item.lat || !item.lng) return;
    try {
      const res = await placesApi.savePlace({
        place_id: parseKakaoId(item.id),
        name: item.name,
        address: item.address,
        lat: item.lat,
        lng: item.lng,
      });
      setPlaces((prev) => [
        ...prev,
        { ...toSearchResult({ place_id: res.data.place_id, name: item.name, address: item.address, lat: item.lat!, lng: item.lng! }) },
      ]);
    } catch {}
  }, []);

  const deletePlace = useCallback((serverPlaceId: number) => {
    placesApi.deletePlace(serverPlaceId).catch(() => {});
    setPlaces((prev) => prev.filter((p) => p.serverPlaceId !== serverPlaceId));
  }, []);

  const resetSearch = useCallback(() => {
    setSearchKey((k) => k + 1);
  }, []);

  return { places, searchKey, loadPlaces, savePlace, deletePlace, resetSearch };
}
