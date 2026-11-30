import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

// 그룹 초대 링크(app/join.tsx)로 받은 코드를 로그인 전에도 잃지 않도록 잠깐 보관한다.
const PENDING_INVITE_CODE_KEY = 'pending_invite_code';

// MainCalendarScreen이 AsyncStorage를 "언제" 다시 확인할지의 신호로 쓰는 순수 인메모리 카운터.
// 화면이 계속 떠 있는 채로 유지되는 탭 구조라(daily-alarm이 별도 라우트였을 때와 달리 warm
// start마다 새로 마운트되지 않음) useFocusEffect만으로는 "이미 (tabs)에 떠 있는 상태에서" 링크를
// 탄 경우(같은 화면으로의 이동이 새 focus 이벤트를 안 만들 수 있음) 감지를 놓칠 수 있다 —
// setPendingInviteCode가 호출될 때마다 이 카운터를 올려서, 포커스 여부와 무관하게 즉시 반응하는
// 구독 경로를 하나 더 열어둔다.
const useInviteSignal = create<{ version: number; bump: () => void }>((set) => ({
  version: 0,
  bump: () => set((s) => ({ version: s.version + 1 })),
}));

/** setPendingInviteCode가 호출될 때마다 값이 바뀌는 카운터 — 포커스 이벤트 없이도 반응해야 하는 구독처가 사용. */
export function useInviteCodeVersion(): number {
  return useInviteSignal((s) => s.version);
}

export async function setPendingInviteCode(code: string): Promise<void> {
  await AsyncStorage.setItem(PENDING_INVITE_CODE_KEY, code);
  useInviteSignal.getState().bump();
}

/** 저장된 코드를 읽고 즉시 지운다(한 번 소비되면 재사용 안 함). */
export async function consumePendingInviteCode(): Promise<string | null> {
  const code = await AsyncStorage.getItem(PENDING_INVITE_CODE_KEY);
  if (code) await AsyncStorage.removeItem(PENDING_INVITE_CODE_KEY);
  return code;
}
