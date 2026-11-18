import type { ApiClientOptions } from './client';
import { createApiClient } from './client';

// 로그인(기존 회원)·가입 완료 응답 공용 — 세 값을 반드시 함께 저장해야 재발급이 동작한다
export type LoginTokens = {
  member_id: number;
  access_token: string;
  refresh_token: string;
};

// 신규 회원이면 토큰 없이 signup_token만, 기존 회원이면 토큰만 내려온다.
// 다른 기기에 로그인 세션이 있으면 토큰 없이 확인 요청만 온다 — 동의하면 confirmDeviceSwitch로 다시 요청.
export type KakaoLoginResult =
  | ({ is_new_member: false } & LoginTokens)
  | { is_new_member: false; requires_device_switch_confirm: true }
  | { is_new_member: true; signup_token: string };

export type SignUpPayload = {
  signup_token: string;
  nickname: string;
  home_name: string;
  home_address: string;
  home_lat: number;
  home_lng: number;
  preparation_time: number;
};

export type ExistsResponse = {
  message: string;
  data: { exists: boolean };
};

// 가입 토큰(30분) 만료 — 로그인 화면으로 돌려보내는 분기용 서버 ErrorCode
export const SIGNUP_TOKEN_EXPIRED = 'SIGNUP_TOKEN_EXPIRED';

export function createAuthApi(clientOptions?: ApiClientOptions) {
  const { request } = createApiClient(clientOptions);

  return {
    kakaoLogin: (idToken: string, confirmDeviceSwitch = false) =>
      request<{ message: string; data: KakaoLoginResult }>('/api/auth/kakao', {
        method: 'POST',
        body: JSON.stringify({ id_token: idToken, ...(confirmDeviceSwitch && { confirm_device_switch: true }) }),
      }),

    signUp: (body: SignUpPayload) =>
      request<{ message: string; data: LoginTokens }>('/api/members', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    // 항상 200으로 응답하고 data.exists 값만 다르다 — "중복이면 에러로 취급"은 호출부가 판단한다
    checkNickname: (nickname: string) =>
      request<ExistsResponse>(`/api/members/check?nickname=${encodeURIComponent(nickname)}`),

    logout: () =>
      request<{ message: string; data: null }>('/api/auth/logout', {
        method: 'POST',
      }),
  };
}
