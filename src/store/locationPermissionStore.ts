import { create } from 'zustand';
import type { LocationAlwaysStatus } from '@/src/utils/permissions';

// 알람 존재 여부와 무관하게, 위치 권한(항상 허용)이 안 돼있으면 항상 LocationPermissionWarningIcon이
// 보여준다(버그23) — alarmService.ts의 AlarmManager.onAppForeground()(포그라운드 복귀 시점)이 유일하게 갱신.
interface LocationPermissionState {
  status: LocationAlwaysStatus | null; // null: 아직 확인 전
  setStatus: (status: LocationAlwaysStatus) => void;
}

export const useLocationPermissionStore = create<LocationPermissionState>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));
