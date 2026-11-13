// 앱 전역 색·간격의 유일한 소스(Single Source of Truth). 값 자체는 @radix-ui/colors(라이트/다크
// 쌍이 명암비까지 맞춰 사전 검증된 npm 패키지)에서 그대로 가져오고, 우리는 "어느 역할에 어느
// 색군/단계를 쓸지"만 정한다(2026-11-12 Radix로 전환). Radix 12단계 규칙: 1-2 배경, 3-5
// 컴포넌트 배경, 6-8 테두리/구분선, 9-10 진한 단색(버튼 등), 11-12 텍스트 — 역할별로 같은
// 단계를 라이트/다크 양쪽에 써서 "같은 의미는 같은 무게감"을 자동으로 보장받는다.
//
// theme.js(앱 TS 코드용)와 tailwind.config.js(NativeWind className용) 둘 다 이 파일 하나를
// 그대로 가져다 쓴다. className 쪽은 global.css(scripts/generate-theme-css.js로 이 파일에서
// 자동 생성)의 CSS 변수로 공급되고, style prop으로 직접 넘겨야 하는 곳(아이콘 색·그림자 등
// 서드파티 prop)은 src/hooks/useThemeColors.ts가 지금 라이트/다크 중 어느 쪽인지 보고 이
// 객체를 그대로 반환한다.
//
// 새 색상을 추가하기 전에 docs/theming.md를 먼저 읽을 것 — 라이트/다크 필요 여부 판단 기준,
// className vs useThemeColors() 선택 기준, 그리고 "화면 전체/리스트마다 직접 구독"으로 생긴
// 실제 렌더링 성능 버그와 그 회피 패턴이 정리돼 있다.
const {
  gray, grayDark,
  blue, blueDark,
  orange, orangeDark,
  amber, amberDark,
  green, greenDark,
  red, redDark,
  indigo, indigoDark,
  yellow, yellowDark,
} = require('@radix-ui/colors');

// personal(파랑)/primaryForeground(포인트색 위 글자)처럼 "항상 어둡게 고정"돼야 하는 역할은
// 라이트/다크 전환과 무관하게 같은 값(라이트 모드의 gray12)을 양쪽에 그대로 쓴다.
const fixedDark = gray.gray12;
const fixedWhite = '#FFFFFF';
const fixedShadow = '#000';
const fixedOverlayDim = 'rgba(0,0,0,0.4)';
const fixedSegmentAccentLine = 'rgba(255,255,255,0.35)';
const fixedSegmentAccentDash = 'rgba(255,255,255,0.4)';

const lightColors = {
  background: gray.gray1,
  foreground: gray.gray12,
  mutedForeground: gray.gray11,
  // yellow-9 (브랜드/CTA 색)
  primary: yellow.yellow9,
  primaryForeground: fixedDark,
  border: gray.gray6,
  input: gray.gray3,
  card: gray.gray2,
  personal: blue.blue9,
  group: orange.orange9,
  home: green.green9,
  destructive: red.red9,
  // home과 값은 같지만 "완료/성공" 의미로 분리
  success: green.green9,
  // amber-9. group(orange)과 톤을 구분하기 위해 다른 색군을 씀 — 범용 "경고"가 아니라
  // 출구번호 등 길찾기 강조색(RouteCandidatesView 출구번호 등)
  exitHighlight: amber.amber9,
  // 자가용(DRIVING) 경로/아이콘 색 — home·success와 값은 같지만 의미가 달라 분리
  driving: green.green9,
  // "동선 보기" 버튼/로딩스피너/카운트다운 등에 쓰이는 보조 강조색
  secondary: indigo.indigo9,
  // 비활성 아이콘/점/구분선용 — border(6단계)보다 진한 8단계
  muted: gray.gray8,
  // 색이 있는/어두운 면(뱃지·선택된 탭 등) 위에 올라가는 글자·아이콘 색 — 라이트/다크 무관 고정
  inverseText: fixedWhite,
  // "선택됨" 표시용으로 항상 어두운 필(pill) 배경 — 라이트/다크 무관 고정(foreground와 달리 반전 안 됨)
  inverseSurface: fixedDark,
  personalTint: blue.blue3,
  secondaryTint: indigo.indigo3,
  homeTint: green.green3,
  groupTint: orange.orange3,
  // shadowColor 등 순수 검정이 필요한 곳 — 라이트/다크 무관 고정
  shadow: fixedShadow,
  realtimeTint: red.red3,
  staticTint: gray.gray3,
  // 모달/바텀시트 뒤 배경 딤 처리 — 라이트/다크 무관 고정
  overlayDim: fixedOverlayDim,
  // 세그먼트 바(노선색 막대) 위 흰색 반투명 선/점 — 라이트/다크 무관 고정(막대 자체가 항상 진한 색이라 흰색 고정이 맞음)
  segmentAccentLine: fixedSegmentAccentLine,
  segmentAccentDash: fixedSegmentAccentDash,
};

const darkColors = {
  background: grayDark.gray1,
  foreground: grayDark.gray12,
  mutedForeground: grayDark.gray11,
  primary: yellowDark.yellow9,
  primaryForeground: fixedDark,
  border: grayDark.gray6,
  input: grayDark.gray3,
  card: grayDark.gray2,
  personal: blueDark.blue9,
  group: orangeDark.orange9,
  home: greenDark.green9,
  destructive: redDark.red9,
  success: greenDark.green9,
  exitHighlight: amberDark.amber9,
  driving: greenDark.green9,
  secondary: indigoDark.indigo9,
  muted: grayDark.gray8,
  inverseText: fixedWhite,
  inverseSurface: fixedDark,
  personalTint: blueDark.blue3,
  secondaryTint: indigoDark.indigo3,
  homeTint: greenDark.green3,
  groupTint: orangeDark.orange3,
  shadow: fixedShadow,
  realtimeTint: redDark.red3,
  staticTint: grayDark.gray3,
  overlayDim: fixedOverlayDim,
  segmentAccentLine: fixedSegmentAccentLine,
  segmentAccentDash: fixedSegmentAccentDash,
};

// 라이트/다크 모드와 무관하게 항상 고정인 색(브랜드/도메인 고유색, Radix에 없음 — 서울교통공사 등
// 실제 고시자료 기반 고정값이라 검증된 팔레트로 대체 불가). transitLineInfo.ts의 노선명/버스유형
// 라벨·조회 함수는 그대로 거기 남아있고, 원본 색상값만 여기서 관리하는 구조다.
const staticColors = {
  subway: {
    // 색상 출처: 서울/수도권/광역철도(laneID 1~9, 21-22, 91, 101~117)는 "서울 도시철도"/
    // "수도권 도시철도(중전철/경전철)"/"광역철도" 공식 색상 고시 자료(Munsell/NCS/PANTONE/
    // CMYK까지 명시된 정식 문서)에서 가져온 값. 나머지(31,41-43,48,51,71-74,78,79)는
    // 각 도시철도 노선색을 따로 조사해서 채운 값.
    /** @type {Record<number, string>} */
    byLaneId: {
      1: '#004A85', 2: '#00A23F', 3: '#ED6C00', 4: '#009BCE', 5: '#794698',
      6: '#7C4932', 7: '#6E7E31', 8: '#D11D70', 9: '#A49D87',
      21: '#B4C7E7', 22: '#F4A462',
      31: '#007448', // 대전
      41: '#D93F5C', 42: '#00AA80', 43: '#FFB100', 48: '#0054A6', // 대구
      51: '#009088', // 광주
      71: '#F06A00', 72: '#81BF48', 73: '#BB8C00', 74: '#217DCB', // 부산
      78: '#0054A6', 79: '#875CAC', // 부산 동해선/부산-김해경전철
      91: '#9A6292',
      101: '#0079AC',
      104: '#6AC2B3',
      107: '#44A436',
      108: '#007A62',
      109: '#B81B30',
      110: '#F0831E',
      112: '#0B318F',
      113: '#BACC50',
      114: '#5EAC41',
      115: '#957326',
      116: '#ECA300',
      117: '#5E7DBB',
    },
    default: '#8E8E93',
  },
  bus: {
    // 버스 막대바/타임라인 세로선/지도 폴리라인·마커의 고정색("카카오맵 방식", 유형 무관,
    // 2026-11-07). 노선 뱃지 색은 이 값이 아니라 서버가 흘려보내는 ODsay maasRP
    // lane.busLaneColor를 쓴다(2026-11-08) — 지자체마다 버스 색상 체계가 달라 자체
    // type→색 매핑표 유지보수가 실익이 없다고 판단함. 이 값은 busLaneColor가 비어있는
    // 드문 경우의 최후 안전망 폴백으로도 재사용한다.
    common: '#0EA5A4',
  },
};

const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
};

module.exports = { lightColors, darkColors, staticColors, spacing };
