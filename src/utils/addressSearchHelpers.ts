import { REGISTERED_HOME_ID, SearchResult } from '@/src/components/common/AddressSearchView';
import { useMemberSettingStore } from '@/src/store/memberSettingStore';

export { REGISTERED_HOME_ID };

// "현재 설정된 주소"(수정 화면 진입 시점의 기존 목적지)를 SearchResult로 만든다. 등록된
// 귀가지와 이름이 같으면 id를 REGISTERED_HOME_ID로 맞춰서 — withRegisteredHome()이 같은
// 항목으로 합친 뒤에도, AddressSearchView의 selectedId 비교로 체크 표시가 정확히 그 칩에
// 붙도록 한다.
export function buildCurrentSelection(
  fallbackId: string,
  name: string | undefined,
  address: string | undefined,
  lat: number | undefined,
  lng: number | undefined,
): SearchResult | null {
  if (!name) return null;
  const { homeName } = useMemberSettingStore.getState();
  return {
    id: name === homeName ? REGISTERED_HOME_ID : fallbackId,
    name,
    address: address ?? '',
    lat,
    lng,
    isCurrent: true,
  };
}

// 등록된 귀가지(Member.home, 로그인 시 memberSettingStore에 캐시된 값)를 주소 검색 결과에
// 끼워 넣는다 — 막차/개인 모드에서 "귀가지 1탭 선택"을 지원하기 위함(그룹 모드는 집이
// 목적지일 일이 거의 없어 적용 안 함).
//
// 우선순위는 항상 고정: ① 등록된 귀가지(맨 위, 위치 불변) → ② 현재 설정된 주소(위 current
// 인자 — ①과 이름이 같으면 하나로 합쳐서 배지만 같이 표시) → ③ 즐겨찾기(places, 최근 순).
// current는 화면에 진입한 시점에 한 번만 계산해서 넘겨야 한다(다른 항목을 탭해도 이 순서가
// 안 바뀌도록) — 매 렌더마다 바뀌는 값(탭해서 바뀌는 선택 상태)을 넘기면, 탭할 때마다 목록이
// 재배치되고 "현재 설정된 주소" 배지가 엉뚱한 항목으로 옮겨가는 버그가 된다(2026-09-16
// 실기기 발견 — 상세는 각 화면의 initialSelection 참고).
export function withRegisteredHome(places: SearchResult[], current: SearchResult | null): SearchResult[] {
  const { homeName, homeAddress, homeLat, homeLng } = useMemberSettingStore.getState();
  const seen = new Set<string>();
  const result: SearchResult[] = [];
  const currentIsHome = !!current && !!homeName && current.name === homeName;

  if (homeName && homeLat != null && homeLng != null) {
    result.push({
      id: REGISTERED_HOME_ID,
      name: homeName,
      address: homeAddress ?? '',
      lat: homeLat,
      lng: homeLng,
      isHome: true,
      isCurrent: currentIsHome,
    });
    seen.add(homeName);
  }

  if (current && !seen.has(current.name)) {
    result.push(current);
    seen.add(current.name);
  }

  for (const p of places) {
    if (seen.has(p.name)) continue;
    seen.add(p.name);
    result.push(p);
  }

  return result;
}

// 그룹 모드 전용 — 귀가지 삽입(withRegisteredHome)은 쓰지 않지만("그룹 모드는 집이 목적지일
// 일이 거의 없어 적용 안 함"), "현재 설정된 주소"가 즐겨찾기 목록에도 같은 이름으로 들어있으면
// 둘 다 표시되는 중복 문제(withRegisteredHome이 처리하던 것과 같은 종류)는 그룹 모드에도
// 그대로 있어서, 그 부분만 떼어 공유한다(2026-10-14 버그 발견 — 성심당 본점이 "현재 설정된
// 주소"와 즐겨찾기 목록에 중복 표시됨).
export function dedupeCurrentAgainstPlaces(current: SearchResult | null, places: SearchResult[]): SearchResult[] {
  if (!current) return places;
  return [current, ...places.filter((p) => p.name !== current.name)];
}
