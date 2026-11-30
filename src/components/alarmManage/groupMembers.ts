import { useAuthStore } from '@/src/store/authStore';

export interface Member {
  id: string;
  name: string;
  isMe: boolean;
  isHost?: boolean;
  transport?: 'public' | 'car';
}

// 추가 화면은 아직 약속이 없어 본인만 보여주고, 수정 화면은 서버가 준 목록을 그대로 쓴다.
export function useDisplayedMembers(isCreating: boolean, members: Member[]): Member[] {
  const nickname = useAuthStore((s) => s.nickname);
  if (!isCreating) return members;
  return [{ id: 'me', name: nickname ? `${nickname}(본인)` : '본인', isMe: true }];
}
