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

export function getSubwayLineColor(lineName: string | null | undefined): string {
  if (!lineName) return DEFAULT_LINE_COLOR;

  for (const [keyword, color] of NAMED_LINE_COLORS) {
    if (lineName.includes(keyword)) return color;
  }

  const match = lineName.match(/(\d+)\s*호선/);
  if (match && NUMBERED_LINE_COLORS[match[1]]) return NUMBERED_LINE_COLORS[match[1]];

  return DEFAULT_LINE_COLOR;
}
