import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createMembersApi, type MyProfile, type TransitPriorityType, type DrivingPriorityType, type TransitType } from '@/src/api/members';

// 회원 전역 설정(MemberSetting.transitType/transitPriorityType/drivingPriorityType)과
// 등록된 귀가지(Member.home)의 클라이언트 캐시(2026-09-11, 귀가지 필드는 2026-09-16 추가,
// drivingPriorityType은 2026-09-23 추가) — 원래는 이 값들이 필요한 화면(RouteCandidatesView,
// 막차/개인 알람 생성 시트 등)마다 매번 getMyProfile()을 직접 호출했는데, 그 네트워크 응답을
// 기다리는 동안 잘못된 기본값으로 먼저 그렸다가 실제 값으로 다시 그리는 깜빡임이 실기기에서
// 발견됐다. 로그인 시점에 한 번만 받아서 여기 저장해두고, 이후 화면들은 저장소 값을 그대로
// (네트워크 대기 없이) 읽는다 — 설정 화면에서 값을 바꾸면 setLocal()/setHomeLocal()로 이
// 저장소도 같이 갱신한다("파박" 보여주기 + 변경 시 교체).
const STORAGE_KEY = 'gonow_member_setting';

interface MemberSettingState {
  transitType: TransitType | null;
  transitPriorityType: TransitPriorityType | null;
  drivingPriorityType: DrivingPriorityType | null;
  homeName: string | null;
  homeAddress: string | null;
  homeLat: number | null;
  homeLng: number | null;
  // 로그인 성공 직후 등에서 1회 호출 — 서버에서 최신값을 가져와 저장(+영속화)한다.
  refresh: () => Promise<void>;
  // LoginScreen처럼 다른 목적으로 이미 getMyProfile()을 호출해둔 곳에서, 같은 응답을
  // 그대로 넘겨 재사용할 때 쓴다(중복 API 호출 방지) — refresh()의 내부 로직과 동일.
  hydrateFromProfile: (profile: MyProfile) => void;
  // AlarmSettingsSheet가 저장 성공 직후 호출 — 서버 재조회 없이 바로 반영.
  setLocal: (transitType: TransitType, transitPriorityType: TransitPriorityType, drivingPriorityType: DrivingPriorityType) => void;
  // HomeAddressSetupScreen이 귀가지 저장 성공 직후 호출 — 서버 재조회 없이 바로 반영.
  setHomeLocal: (homeName: string, homeAddress: string, homeLat: number, homeLng: number) => void;
  // 로그아웃 시 호출 — 다음 계정이 이전 계정의 설정을 잠깐이라도 보지 않도록.
  clear: () => void;
}

type PersistedState = {
  transitType: TransitType | null;
  transitPriorityType: TransitPriorityType | null;
  drivingPriorityType: DrivingPriorityType | null;
  homeName: string | null;
  homeAddress: string | null;
  homeLat: number | null;
  homeLng: number | null;
};

async function persist(state: PersistedState): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

export const useMemberSettingStore = create<MemberSettingState>((set, get) => {
  // 콜드 스타트 복원 — routeCandidatesStore와 동일 패턴(모듈 로드 시 1회 AsyncStorage에서 hydrate).
  AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      set({
        transitType: parsed.transitType ?? null,
        transitPriorityType: parsed.transitPriorityType ?? null,
        drivingPriorityType: parsed.drivingPriorityType ?? null,
        homeName: parsed.homeName ?? null,
        homeAddress: parsed.homeAddress ?? null,
        homeLat: parsed.homeLat ?? null,
        homeLng: parsed.homeLng ?? null,
      });
    })
    .catch(() => {});

  return {
    transitType: null,
    transitPriorityType: null,
    drivingPriorityType: null,
    homeName: null,
    homeAddress: null,
    homeLat: null,
    homeLng: null,
    refresh: async () => {
      try {
        const res = await createMembersApi().getMyProfile();
        if (res.data) get().hydrateFromProfile(res.data);
      } catch {}
    },
    hydrateFromProfile: (profile) => {
      const next = {
        transitType: profile.transit_type,
        transitPriorityType: profile.transit_priority_type,
        drivingPriorityType: profile.driving_priority_type,
        homeName: profile.home_name,
        homeAddress: profile.home_address,
        homeLat: profile.home_lat,
        homeLng: profile.home_lng,
      };
      set(next);
      persist(next).catch(() => {});
    },
    setLocal: (transitType, transitPriorityType, drivingPriorityType) => {
      set({ transitType, transitPriorityType, drivingPriorityType });
      const { homeName, homeAddress, homeLat, homeLng } = get();
      persist({ transitType, transitPriorityType, drivingPriorityType, homeName, homeAddress, homeLat, homeLng }).catch(() => {});
    },
    setHomeLocal: (homeName, homeAddress, homeLat, homeLng) => {
      set({ homeName, homeAddress, homeLat, homeLng });
      const { transitType, transitPriorityType, drivingPriorityType } = get();
      persist({ transitType, transitPriorityType, drivingPriorityType, homeName, homeAddress, homeLat, homeLng }).catch(() => {});
    },
    clear: () => {
      set({ transitType: null, transitPriorityType: null, drivingPriorityType: null, homeName: null, homeAddress: null, homeLat: null, homeLng: null });
      AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
    },
  };
});
