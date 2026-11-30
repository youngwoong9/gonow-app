import { useCalendarStore } from '@/src/store/calendarStore';
import { dlog } from '@/src/utils/deviceLogger';
import { useEffect, useState } from 'react';

// 알람 목록 화면의 갱신 방식은 하나다 — alarmVersion이 오르면 서버에서 다시 읽는다.
// fetchList와 apply는 렌더마다 바뀌지 않아야 한다(useCallback·setState). 반환값은 첫 조회가 끝났는지다.
export function useAlarmListLoader<T>(fetchList: () => Promise<T>, apply: (result: T) => void): boolean {
  const alarmVersion = useCalendarStore((s) => s.alarmVersion);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    // 먼저 나간 조회가 늦게 도착하면 더 새로운 결과를 덮으므로 버린다
    let superseded = false;
    fetchList()
      .then((result) => { if (!superseded) apply(result); })
      .catch((e: any) => dlog('FOREGROUND', `[알람 목록] 조회 실패 — reason:${e?.message ?? e}`))
      .finally(() => { if (!superseded) setLoaded(true); });
    return () => { superseded = true; };
  }, [fetchList, apply, alarmVersion]);

  return loaded;
}
