import { getAccessToken, loadSession, saveSession, SessionExpiredError, useAuthStore } from '@/src/store/authStore';
import { dlog } from '@/src/utils/deviceLogger';

// 로컬 스프링으로 테스트하고 싶을 때: .env.local(gitignore 대상)에
// EXPO_PUBLIC_API_BASE_URL=http://<내 노트북 LAN IP>:8080 추가 후 Metro 재시작(npx expo start -c)
// export하는 이유: 그룹 초대 링크(inviteDeepLink 공유 문구)도 이 값을 써야 한다 —
// 하드코딩된 운영 도메인을 썼다가, 로컬 스프링으로 테스트할 때 초대 링크가 로컬이 아니라
// 운영 서버(거기 없는 초대코드)로 가버리는 버그가 실기기에서 발견됐다(2026-09-11).
export const defaultBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'https://gonow-api.uk';

export type ApiClientOptions = {
  baseUrl?: string;
  // true면 AT를 싣고, 401이면 재발급 후 한 번 재시도한다
  authenticated?: boolean;
};

// 재발급이 멈추면 single-flight로 합류한 모든 인증 요청이 같이 멈추므로 반드시 타임아웃을 건다
const REISSUE_TIMEOUT_MS = 15000;

// RT 회전 방식이라 동시에 두 번 재발급하면 늦은 쪽이 옛 RT로 거절당한다 — 같은 실행 환경 안의
// 동시 401은 진행 중인 재발급 하나에 합류시킨다(single-flight).
let reissuePromise: Promise<ReissueResult | null> | null = null;

// 거절 직후 늦게 401을 맞은 요청이, 세션 정리가 저장소를 비우기 전에 같은 RT로 서버를 또 부르지 않게 한다
let rejectedRefreshToken: string | null = null;

// 다른 기기 로그인 신호로 시작한 확인 중에 만료되면 안내 문구를 "다른 기기에서 로그인"으로 바꾼다
let revokeCheckInProgress = false;

// fromServer=false는 다른 실행 환경이 저장해둔 AT를 가져온 것 — 이미 만료됐을 수 있다
type ReissueResult = { accessToken: string; fromServer: boolean };

// 반환: 새 AT / null(세션 확정 만료 — 정리는 여기서 시작함) / throw(네트워크·5xx·저장소 오류 같은
// 일시적 실패 — 세션은 그대로 두고 호출부가 재시도). 앱 화면·백그라운드 태스크 모두 callWithAuth로만 쓸 것.
function reissueAccessToken(rejectedToken: string | null): Promise<ReissueResult | null> {
  if (reissuePromise) {
    dlog('AUTH', '[reissue] 이미 진행 중인 재발급에 합류(single-flight)');
    return reissuePromise;
  }
  reissuePromise = doReissue(rejectedToken).finally(() => {
    reissuePromise = null;
  });
  return reissuePromise;
}

async function doReissue(rejectedToken: string | null): Promise<ReissueResult | null> {
  const session = await loadSession();
  if (!session.refreshToken || session.memberId == null) {
    dlog('AUTH', '[reissue] 저장된 세션 없음 — 만료 처리');
    await expireSession(false);
    return null;
  }
  if (session.refreshToken === rejectedRefreshToken) {
    dlog('AUTH', '[reissue] 이미 거절된 RT — 서버 호출 없이 만료 처리');
    await expireSession(true);
    return null;
  }
  // 다른 실행 환경(헤드리스 태스크 ↔ 앱 화면)이 이미 재발급해 저장해둔 경우
  if (session.accessToken && session.accessToken !== rejectedToken) {
    dlog('AUTH', '[reissue] 저장소에 더 새 AT가 있음 — 서버 호출 없이 사용');
    return { accessToken: session.accessToken, fromServer: false };
  }

  dlog('AUTH', `[reissue] 재발급 요청 시작 — memberId:${session.memberId}`);
  let json: any;
  try {
    json = await xhrJson('POST', '/api/auth/reissue', null, { member_id: session.memberId, refresh_token: session.refreshToken }, REISSUE_TIMEOUT_MS);
  } catch (e: any) {
    // 다른 실행 환경과 거의 동시에 같은 RT로 재발급한 경우는 서버가 유예 기간(10초) 동안 같은 결과를
    // 돌려주므로, 여기까지 온 4xx는 진짜 만료(로그아웃·2주 미접속·다른 기기 로그인)다.
    if (e?.status >= 400 && e?.status < 500) {
      dlog('AUTH', `[reissue] 서버가 RT 거절(${e.status}) — 만료 처리`);
      rejectedRefreshToken = session.refreshToken;
      await expireSession(true);
      return null;
    }
    dlog('AUTH', `[reissue] 일시적 실패 — ${e?.status ?? e?.message}`);
    throw e;
  }

  const accessToken: string = json.data.access_token;
  const refreshToken: string = json.data.refresh_token;
  try {
    await saveSession({ accessToken, refreshToken, memberId: session.memberId });
  } catch (e) {
    // 서버는 이미 회전했으므로 메모리의 새 토큰으로 계속 진행한다(saveSession이 메모리는 먼저 갱신함)
    dlog('AUTH', `[reissue] 새 토큰 저장 실패 — 메모리 값으로 계속: ${e}`);
  }
  dlog('AUTH', '[reissue] 재발급 성공 — access/refresh 토큰 교체 완료');
  return { accessToken, fromServer: true };
}

// loginSession → alarmService → api → client 순환 참조를 피하려고 동적 import.
// 메모리 세션은 즉시 비워, 정리가 끝나기 전에 화면이 로그인 상태로 판단하지 않게 한다.
// 정리를 기다려야 한다 — 헤드리스 태스크는 끝나자마자 프로세스가 얼어 남은 비동기 작업이 실행되지 않는다.
async function expireSession(hadSession: boolean): Promise<void> {
  useAuthStore.setState({ accessToken: null, refreshToken: null, memberId: null });
  try {
    const m = await import('@/src/services/loginSession');
    await m.handleSessionExpired(hadSession, revokeCheckInProgress ? 'otherDevice' : 'expired');
  } catch (e) {
    dlog('AUTH', `[reissue] 세션 만료 처리 실패: ${e}`);
  }
}

// 다른 기기 로그인 신호(session_revoked) — 신호만으로 로그아웃하지 않고 RT 재발급으로 서버에 확인한다.
// 늦게 도착했거나(FCM은 오프라인 기기 메시지를 보관) 같은 기기로 온 신호면 재발급이 성공해 아무 일도 없다.
export async function verifySessionOnRevokeSignal(): Promise<void> {
  const session = await loadSession().catch(() => null);
  // 로그인 직후 새 세션이 저장되기 전에 도착해도, 막 시작하는 세션을 지우지 않게 넘긴다
  if (!session?.refreshToken) {
    dlog('AUTH', '[revokeSignal] 저장된 세션 없음 — 무시');
    return;
  }
  dlog('AUTH', '[revokeSignal] 다른 기기 로그인 신호 — 재발급으로 세션 확인');
  revokeCheckInProgress = true;
  try {
    const result = await reissueAccessToken(session.accessToken);
    dlog('AUTH', `[revokeSignal] 확인 결과 — ${result ? '유효(이 기기가 현재 세션)' : '만료 처리됨'}`);
  } catch (e) {
    dlog('AUTH', `[revokeSignal] 일시적 실패 — 세션 유지: ${String(e)}`);
  } finally {
    revokeCheckInProgress = false;
  }
}

// 401이면 재발급 후 재시도한다. 저장소에서 가져온 AT는 이미 만료됐을 수 있어 다시 재발급하지만,
// 서버에서 막 받은 AT까지 401이면 재시도해도 소용없으므로 멈춘다. 재발급이 확정 실패하면
// SessionExpiredError — 호출부는 이걸 "삭제된 알람" 같은 일반 4xx와 구분해 처리해야 한다.
export async function callWithAuth<T>(call: (token: string | null) => Promise<T>): Promise<T> {
  let token = await getAccessToken();
  let serverIssued = false;
  for (;;) {
    try {
      return await call(token);
    } catch (e: any) {
      if (e?.status !== 401) throw e;
      if (serverIssued) {
        // 세션은 유지한 채 401 그대로 던진다(폴링은 일시적 실패로 재시도) — 화면에는 원문 대신 안내 문구를 보인다
        dlog('AUTH', '[401] 서버에서 막 받은 AT도 거절됨 — 세션 유지, 재시도 대상');
        e.message = '일시적인 오류가 발생했습니다. 잠시 후 다시 시도해주세요.';
        throw e;
      }
      dlog('AUTH', '[401] 재발급 시도');
      const result = await reissueAccessToken(token);
      if (!result) throw new SessionExpiredError();
      token = result.accessToken;
      serverIssued = result.fromServer;
    }
  }
}

// 백그라운드 태스크·재발급 공용. fetch()+AbortController는 JS 타이머 기반이라 백그라운드에서 타임아웃이 제때 안 걸린다(실측) —
// XMLHttpRequest.timeout은 네이티브 OkHttp callTimeout()으로 연결돼 JS 스레드 상태와 무관하게 동작한다.
export function xhrJson(method: 'GET' | 'POST' | 'PATCH', path: string, token: string | null, body: unknown, timeoutMs: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.timeout = timeoutMs;
    xhr.open(method, `${defaultBaseUrl}${path}`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept', 'application/json');
    if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch (e) {
          reject(e);
        }
      } else {
        reject(httpError(xhr.status, xhr.responseText));
      }
    };
    xhr.onerror = () => reject(new Error('네트워크 오류'));
    xhr.ontimeout = () => reject(new Error(`timeout after ${timeoutMs}ms`));
    xhr.send(body === undefined ? null : JSON.stringify(body));
  });
}

// status/code/serverMessage를 속성으로 실어 호출부가 문자열 재파싱 없이 분기하게 한다
export function httpError(status: number, text: string): Error & { status: number; code?: string; serverMessage?: string } {
  const err: any = new Error(text || `HTTP ${status}`);
  err.status = status;
  try {
    const body = JSON.parse(text);
    err.code = body?.code;
    err.serverMessage = body?.message;
  } catch {
    // 본문이 JSON이 아닐 수 있음 — status만으로도 충분
  }
  return err;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? defaultBaseUrl;

  async function send<T>(path: string, init: RequestInit, token: string | null): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) headers.set('Authorization', `Bearer ${token}`);

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    if (!res.ok) throw httpError(res.status, await res.text());
    return (await res.json()) as T;
  }

  function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    if (!options.authenticated) return send<T>(path, init, null);
    return callWithAuth((token) => send<T>(path, init, token));
  }

  return { request, baseUrl };
}


// request()는 실패 시 응답 바디 원문(JSON 문자열)을 그대로 Error.message에 담아 던진다.
// 여기서 그 문자열을 파싱해서 서버가 준 message 필드만 꺼내 화면에 보여줄 때 쓴다.
export function getErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof Error && e.message) {
    try {
      const parsed = JSON.parse(e.message);
      if (typeof parsed?.message === 'string') return parsed.message;
    } catch {
      // JSON이 아니면 원문 그대로 사용
    }
    return e.message;
  }
  return fallback;
}
