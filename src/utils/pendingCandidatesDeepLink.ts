import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { AlarmCardType } from '@/src/utils/alarmTypeMeta';

// 출발 알람(1차/2차) 알림을 탭했을 때 "그 알람의 카드 화면으로 이동"하기 위한 딥링크 — 구조는
// inviteDeepLink.ts(그룹 초대 링크)와 동일: 로그인 전/화면 준비 전에 받았을 수도 있어 값 자체는
// AsyncStorage에 잠깐 보관하고, MainCalendarScreen이 focus/버전변경 시점에 소비한다.
const PENDING_CANDIDATES_KEY = 'pending_candidates_target';

export type PendingCandidatesTarget = { kind: AlarmCardType; id: number };

const useCandidatesSignal = create<{ version: number; bump: () => void }>((set) => ({
  version: 0,
  bump: () => set((s) => ({ version: s.version + 1 })),
}));

/** setPendingCandidatesTarget이 호출될 때마다 값이 바뀌는 카운터 — 포커스 이벤트 없이도 반응해야 하는 구독처가 사용. */
export function usePendingCandidatesVersion(): number {
  return useCandidatesSignal((s) => s.version);
}

export async function setPendingCandidatesTarget(target: PendingCandidatesTarget): Promise<void> {
  await AsyncStorage.setItem(PENDING_CANDIDATES_KEY, JSON.stringify(target));
  useCandidatesSignal.getState().bump();
}

/** 저장된 대상을 읽고 즉시 지운다(한 번 소비되면 재사용 안 함). */
export async function consumePendingCandidatesTarget(): Promise<PendingCandidatesTarget | null> {
  const raw = await AsyncStorage.getItem(PENDING_CANDIDATES_KEY);
  if (raw) await AsyncStorage.removeItem(PENDING_CANDIDATES_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PendingCandidatesTarget;
  } catch {
    return null;
  }
}
