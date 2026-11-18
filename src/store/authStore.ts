import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { dlog } from '@/src/utils/deviceLogger';

// AT/RT는 SecureStore(Keystore 암호화), memberId·닉네임은 민감값이 아니라 AsyncStorage.
// SecureStore 기본 옵션(requireAuthentication=false)은 잠금화면·헤드리스 태스크에서도 읽힌다.
const ACCESS_TOKEN_KEY = 'auth_access_token';
const REFRESH_TOKEN_KEY = 'auth_refresh_token';
const MEMBER_ID_KEY = 'auth_member_id';
const NICKNAME_KEY = 'auth_nickname';
// AT가 AsyncStorage(평문)에 있던 시절의 값 — 다음 저장/삭제 때 지워서 흔적을 없앤다
const LEGACY_PLAIN_TOKEN_KEY = 'auth_token';

const STORAGE_RETRY_DELAY_MS = 300;

// "토큰이 없음"(로그아웃 상태)과 구분해야 하는 일시적 저장소 장애 — 로그아웃으로 처리하면 안 된다
export class TokenStorageError extends Error {
  constructor(cause: unknown) {
    super(`토큰 저장소 접근 실패: ${String(cause)}`);
    this.name = 'TokenStorageError';
  }
}

// 서버가 RT를 확실히 거절했거나 저장된 세션이 없음 — 재시도해도 소용없는 상태
export class SessionExpiredError extends Error {
  constructor() {
    super('로그인 세션이 만료되었습니다.');
    this.name = 'SessionExpiredError';
  }
}

export type StoredSession = {
  accessToken: string | null;
  refreshToken: string | null;
  memberId: number | null;
};

interface AuthState extends StoredSession {
  nickname: string | null;
  setNickname: (nickname: string | null) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  refreshToken: null,
  memberId: null,
  nickname: null,
  setNickname: (nickname) => {
    set({ nickname });
    // nearDestGeofenceTask.ts가 헤드리스에서 도착 확인 알림 문구에 쓰므로 영속화
    if (nickname) {
      AsyncStorage.setItem(NICKNAME_KEY, nickname).catch(() => {});
    } else {
      AsyncStorage.removeItem(NICKNAME_KEY).catch(() => {});
    }
  },
}));

async function withStorageRetry<T>(label: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (first) {
    dlog('AUTH', `[storage] ${label} 1차 실패 — 재시도: ${String(first)}`);
    await new Promise((r) => setTimeout(r, STORAGE_RETRY_DELAY_MS));
    try {
      return await op();
    } catch (second) {
      dlog('AUTH', `[storage] ${label} 재시도도 실패: ${String(second)}`);
      throw new TokenStorageError(second);
    }
  }
}

// 저장소가 기준(source of truth)이다 — 다른 JS 실행 환경(헤드리스 태스크 ↔ 앱 화면)이 토큰을
// 회전시켰을 수 있어, 재발급 판단 전에는 항상 이걸로 최신값을 읽고 메모리도 맞춘다.
export async function loadSession(): Promise<StoredSession> {
  const [accessToken, refreshToken, memberIdRaw] = await withStorageRetry('세션 읽기', () =>
    Promise.all([
      SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
      AsyncStorage.getItem(MEMBER_ID_KEY),
    ]),
  );
  const session: StoredSession = {
    accessToken,
    refreshToken,
    memberId: memberIdRaw ? Number(memberIdRaw) : null,
  };
  useAuthStore.setState(session);
  return session;
}

// null = 로그아웃 상태, TokenStorageError = 일시적 장애(호출부는 재시도 대상으로 다룬다)
export async function getAccessToken(): Promise<string | null> {
  const cached = useAuthStore.getState().accessToken;
  if (cached) return cached;
  return (await loadSession()).accessToken;
}

// 세 값은 항상 함께 저장해야 재발급이 동작한다(memberId 없으면 reissue 불가)
export async function saveSession(session: { accessToken: string; refreshToken: string; memberId: number }): Promise<void> {
  useAuthStore.setState(session);
  await withStorageRetry('세션 저장', () =>
    Promise.all([
      SecureStore.setItemAsync(ACCESS_TOKEN_KEY, session.accessToken),
      SecureStore.setItemAsync(REFRESH_TOKEN_KEY, session.refreshToken),
      AsyncStorage.setItem(MEMBER_ID_KEY, String(session.memberId)),
      AsyncStorage.removeItem(LEGACY_PLAIN_TOKEN_KEY),
    ]),
  );
}

export async function clearSession(): Promise<void> {
  useAuthStore.setState({ accessToken: null, refreshToken: null, memberId: null });
  await withStorageRetry('세션 삭제', () =>
    Promise.all([
      SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
      SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
      AsyncStorage.removeItem(MEMBER_ID_KEY),
      AsyncStorage.removeItem(LEGACY_PLAIN_TOKEN_KEY),
    ]),
  );
}

export { NICKNAME_KEY };
