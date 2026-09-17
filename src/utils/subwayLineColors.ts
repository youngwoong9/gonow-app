// 노선명(ODsay laneName, 예: "수도권7호선"/"7호선") → 공식 노선색 매핑. 서버는 노선명 문자열만
// 내려주고 색상은 순수 표시(디자인) 관심사라 프론트에서만 관리한다 — 색이 바뀌어도
// 백엔드/DTO를 안 건드려도 됨.
// 숫자+"호선"은 정규식으로 뽑아서 매핑하고(서울교통공사 공식 색), 숫자가 없는 노선명은
// 키워드 부분일치로 매핑한다. 못 찾으면 중립 회색 폴백.

const NUMBERED_LINE_COLORS: Record<string, string> = {
  '1': '#0052A4',
  '2': '#00A84D',
  '3': '#EF7C1C',
  '4': '#00A5DE',
  '5': '#996CAC',
  '6': '#CD7C2F',
  '7': '#747F00',
  '8': '#E6186C',
  '9': '#BDB092',
};

// 부분일치 키워드는 위에서 아래로 먼저 매칭되는 걸 쓴다 — "인천1호선"처럼 숫자를 포함하지만
// 서울 1~9호선과 다른 색을 쓰는 노선을 숫자 매칭보다 먼저 잡기 위해 이 테이블을 먼저 확인한다.
const NAMED_LINE_COLORS: [string, string][] = [
  ['인천1호선', '#7CA8D5'],
  ['인천2호선', '#ED8B00'],
  ['신분당선', '#D4003B'],
  ['수인분당선', '#F5A200'],
  ['분당선', '#F5A200'],
  ['경의중앙선', '#77C4A3'],
  ['경춘선', '#0C8E72'],
  ['공항철도', '#0090D2'],
  ['서해선', '#8FC31F'],
  ['우이신설선', '#B0CE18'],
  ['신림선', '#6789CA'],
  ['김포골드라인', '#A17E46'],
  ['GTX-A', '#9A6292'],
  ['에버라인', '#598424'],
  ['의정부', '#FDA600'],
];

const DEFAULT_LINE_COLOR = '#8E8E93';

// 버스는 노선번호(busNo)마다 공식 색이 없다(지자체별로 번호 체계도 다시 씀) — 대신 ODsay
// lane.type(버스 세부 종류 코드, CLAUDE.md "Enum 상수 목록" 참고)로 서울시 공식 5색 체계를
// 그대로 매핑한다(간선=파랑/지선=초록/순환=노랑/광역=빨강/마을=연두 — 네이버·카카오 지도와
// 동일한 관례, 2026-09-09). "현재 알림" 배지 파랑(#0A84FF)과 헷갈리지 않게 간선 파랑은 톤을
// 살짝 다르게(#0068B7) 잡았다. type이 없거나 매핑에 없는 값(일반/좌석/외곽 등 지자체마다
// 색이 제각각인 부류)은 중립 청록 하나로 통일해서 폴백한다.
export const BUS_SEGMENT_COLOR = '#0EA5A4'; // busType 없음/미매핑 폴백

const BUS_TYPE_COLORS: Record<number, string> = {
  11: '#0068B7', // 간선
  6: '#0068B7',  // 간선급행
  26: '#0068B7', // 급행간선
  15: '#0068B7', // 급행
  12: '#53B332', // 지선
  20: '#53B332', // 농어촌버스(지선과 유사 취급)
  13: '#FFCC00', // 순환
  14: '#E4392E', // 광역(M버스 등)
  4: '#E4392E',  // 직행좌석(광역과 동일 계열)
  3: '#6FCF3E',  // 마을버스
  5: '#00A9E0',  // 공항버스
  16: '#9B6CB5', // 관광버스
  22: '#F5821F', // 경기도 시외형버스
  30: '#0091A8', // 한강버스
};

export function getBusTypeColor(busType: number | null | undefined): string {
  if (busType == null) return BUS_SEGMENT_COLOR;
  return BUS_TYPE_COLORS[busType] ?? BUS_SEGMENT_COLOR;
}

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

export function getSubwayLineColor(lineName: string | null | undefined): string {
  if (!lineName) return DEFAULT_LINE_COLOR;

  for (const [keyword, color] of NAMED_LINE_COLORS) {
    if (lineName.includes(keyword)) return color;
  }

  const match = lineName.match(/(\d+)\s*호선/);
  if (match && NUMBERED_LINE_COLORS[match[1]]) return NUMBERED_LINE_COLORS[match[1]];

  return DEFAULT_LINE_COLOR;
}

// ODsay 지하철 노선 타입 중 "수도권/대전/대구/광주/부산 N호선"의 지역 접두어를 뗀다(멀티모달
// API는 이 접두어를 붙여서 주고 subwayPathSchedule은 안 붙여서 줘서 소스별로 표기가 갈리던 걸
// 통일). 인천1·2호선은 지역명이 고유 브랜드라 제외 목록에 없음 — 그대로 유지된다. "부산-김해
// 경전철"처럼 접두어 뒤가 "N호선" 형태가 아니면 오탐 방지를 위해 건드리지 않는다.
const REGION_LINE_PREFIXES = ['수도권', '대전', '대구', '광주', '부산'];

export function formatSubwayLineName(lineName: string | null | undefined): string {
  if (!lineName) return '';
  for (const prefix of REGION_LINE_PREFIXES) {
    if (!lineName.startsWith(prefix)) continue;
    const rest = lineName.slice(prefix.length).trimStart();
    if (/^\d+\s*호선$/.test(rest)) return rest;
  }
  return lineName;
}
