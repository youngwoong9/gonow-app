import { staticColors } from '@/src/config/theme';

// laneID(ODsay 공식 "지하철 노선 타입" 코드) → 노선명/색상 매핑. 서버는 더 이상 노선명을
// 계산해 내려주지 않고(2026-11-08) lane_id만 보낸다 — 서울/부산처럼 laneID는 다른데
// "1호선"이라는 같은 이름을 쓰는 노선이 있어서, 문자열로 정규화해 보내면 그 시점에 도시
// 구분 정보가 사라져 색을 정확히 매길 수 없기 때문. "이름"과 "색" 둘 다 이 laneID 하나로
// 결정하므로, 서버/프론트가 서로 다른 값을 보여줄 걱정이 없다.
export const LANE_ID_TO_DISPLAY_NAME: Record<number, string> = {
  1: '1호선', 2: '2호선', 3: '3호선', 4: '4호선', 5: '5호선',
  6: '6호선', 7: '7호선', 8: '8호선', 9: '9호선',
  21: '인천1호선', 22: '인천2호선',
  31: '1호선', // 대전
  41: '1호선', 42: '2호선', 43: '3호선', // 대구
  48: '대경선',
  51: '1호선', // 광주
  71: '1호선', 72: '2호선', 73: '3호선', 74: '4호선', // 부산
  78: '동해선',
  79: '부산김해경전철',
  91: 'GTX-A',
  101: '공항철도',
  104: '경의중앙선',
  107: '에버라인',
  108: '경춘선',
  109: '신분당선',
  110: '의정부경전철',
  112: '경강선',
  113: '우이신설선',
  114: '서해선',
  115: '김포골드라인',
  116: '수인분당선',
  117: '신림선',
};

// 색상값 자체는 src/config/theme.ts의 staticColors로 옮겨졌다(2026-11-12, 다크모드
// 토큰화 작업 — 노선명/라벨 조회 로직만 이 파일에 남기고, "어떤 값인지"는 테마 파일
// 하나로 모았다). 아래 함수들은 그 값을 가져와 laneId/busType으로 조회만 담당한다.
export const BUS_SEGMENT_COLOR = staticColors.bus.common;

// 네이버/카카오맵처럼 "5511(지선)"으로 유형을 병기하기 위한 라벨 — ODsay 버스노선 타입 전체를
// 담는다(색상 매핑은 공식 색이 없는 일반/좌석/외곽까지 굳이 안 정하지만, 라벨은 값이 있는 한
// 다 보여주는 게 맞다).
const BUS_TYPE_LABELS: Record<number, string> = {
  1: '일반',
  2: '좌석',
  11: '간선',
  6: '간선급행',
  26: '급행간선',
  15: '급행',
  12: '지선',
  20: '농어촌',
  13: '순환',
  14: '광역',
  4: '직행좌석',
  3: '마을',
  5: '공항',
  16: '관광',
  22: '시외',
  30: '한강버스',
  10: '외곽',
};

export function getBusTypeLabel(busType: number | null | undefined): string | null {
  if (busType == null) return null;
  return BUS_TYPE_LABELS[busType] ?? null;
}

export function getSubwayLineColor(laneId: number | null | undefined): string {
  if (laneId == null) return staticColors.subway.default;
  return staticColors.subway.byLaneId[laneId] ?? staticColors.subway.default;
}

// 호출부가 null일 때 보여줄 문구(예: "노선 미상")를 스스로 고르도록 null을 반환한다 —
// getBusTypeLabel()과 동일한 패턴.
export function getSubwayLineName(laneId: number | null | undefined): string | null {
  if (laneId == null) return null;
  return LANE_ID_TO_DISPLAY_NAME[laneId] ?? null;
}
