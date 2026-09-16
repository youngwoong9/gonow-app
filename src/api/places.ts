import { getToken } from '@/src/store/authStore';
import { createApiClient } from './client';

export type SavedPlace = {
  place_id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
};

export type SavePlacePayload = {
  place_id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
};

type PlacesApiResponse<T> = {
  success: boolean;
  message: string;
  data: T;
};

export function createPlacesApi() {
  const { request } = createApiClient({ getToken });

  return {
    // 개인/그룹/막차 알람이 전부 공유하는 즐겨찾기 목록(2026-09-16, place_type 구분 폐기 —
    // 등록된 귀가지는 Member.home으로 별도 관리되고, 나머지 즐겨찾기는 어느 알람을 만들다
    // 검색했든 같은 목록으로 보여주는 게 사용자 기대에 맞다고 판단해 통합함).
    getPlaces: () =>
      request<PlacesApiResponse<SavedPlace[]>>('/api/places'),

    savePlace: (body: SavePlacePayload) =>
      request<PlacesApiResponse<{ place_id: number }>>('/api/places', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    deletePlace: (placeId: number) =>
      request<PlacesApiResponse<null>>(`/api/places/${placeId}`, {
        method: 'DELETE',
      }),
  };
}
