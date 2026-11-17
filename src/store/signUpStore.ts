import { create } from 'zustand';

// 온보딩(닉네임 → 집 주소 → 여유시간) 입력값의 단일 저장소 — 각 화면은 여기서 초기값을 읽어
// 뒤로가기로 돌아가도 입력이 유지된다.
// reset 시점: 가입 성공 / 재로그인 결과 기존 회원 / 닉네임 화면에서 로그인 화면으로 뒤로가기.
// 가입 토큰 만료로 로그인 화면에 보낼 때는 signupToken만 지워 재로그인 후 입력값이 채워진 채로 이어간다.
interface SignUpState {
  signupToken: string | null;
  nickname: string;
  home_name: string;
  home_address: string;
  home_lat: number;
  home_lng: number;
  preparationTime: number;

  setSignupToken: (signupToken: string | null) => void;
  setNickname: (nickname: string) => void;
  setHomeInfo: (info: { home_name: string; home_address: string; home_lat: number; home_lng: number }) => void;
  setPreparationTime: (preparationTime: number) => void;
  reset: () => void;
}

const initialState = {
  signupToken: null as string | null,
  nickname: '',
  home_name: '',
  home_address: '',
  home_lat: 0,
  home_lng: 0,
  preparationTime: 10,
};

export const useSignUpStore = create<SignUpState>((set) => ({
  ...initialState,

  setSignupToken: (signupToken) => set({ signupToken }),
  setNickname: (nickname) => set({ nickname }),
  setHomeInfo: (info) => set(info),
  setPreparationTime: (preparationTime) => set({ preparationTime }),
  reset: () => set(initialState),
}));
