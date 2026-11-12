/**
 * 앱 전역 색·타이포 (2026 리디자인 팔레트)
 * shadcn/ui 스타일 네이밍(역할 기반) + Tailwind CSS 기본 팔레트 값(zinc/sky/orange/green/red/indigo/yellow)
 * 으로 통일(2026-11-12). personal/group/home/driving/exitHighlight처럼 범용 역할명이 없는
 * 도메인 전용 색은 이름을 그대로 유지한다.
 */
export const colors = {
  background: '#fff',
  // zinc-900
  foreground: '#18181B',
  // zinc-500
  mutedForeground: '#71717A',
  // yellow-400 (브랜드/CTA 색)
  primary: '#FACC15',
  // zinc-900 (primary 위에 올라가는 글자색)
  primaryForeground: '#18181B',
  // zinc-200
  border: '#E4E4E7',
  // zinc-50 (입력창 배경)
  input: '#FAFAFA',
  // white (카드 배경)
  card: '#FFFFFF',
  // sky-500
  personal: '#0EA5E9',
  // orange-400
  group: '#FB923C',
  // green-500
  home: '#22C55E',
  // red-500
  destructive: '#EF4444',
  // green-500. home과 값은 같지만 "완료/성공" 의미로 분리
  success: '#22C55E',
  // orange-500. 범용 "경고"가 아니라 출구번호 등 길찾기 강조색(RouteCandidatesView 출구번호 등)
  exitHighlight: '#F97316',
  // green-500. 자가용(DRIVING) 경로/아이콘 색 — home·success와 값은 같지만 의미가 달라 분리
  driving: '#22C55E',
  // indigo-500. "동선 보기" 버튼/로딩스피너/카운트다운 등에 쓰이는 보조 강조색
  secondary: '#6366F1',
  // zinc-300. 비활성 아이콘/점/구분선용 밝은 회색 — border보다 밝음
  muted: '#D4D4D8',
  // 색이 있는/어두운 면(뱃지·선택된 탭 등) 위에 올라가는 글자·아이콘 색.
  // background/foreground와 반대로 다크모드에서도 반전되면 안 되는 역할이라 분리.
  inverseText: '#FFFFFF',
  // zinc-900. "선택됨" 표시용으로 항상 어두운 필(pill) 배경 — foreground 토큰과 값은 같지만
  // 역할이 반대(다크모드에서 foreground는 밝아져도 이 필은 계속 어두워야 함)라 분리.
  inverseSurface: '#18181B',
  // sky-50. personal 배경 위 연한 틴트
  personalTint: '#F0F9FF',
  // indigo-50. secondary 연한 틴트 배경
  secondaryTint: '#EEF2FF',
  // green-50. home(막차/귀가) 연한 틴트 배경
  homeTint: '#F0FDF4',
  // orange-50. group 연한 틴트 배경
  groupTint: '#FFF7ED',
  // shadowColor 등 순수 검정이 필요한 곳
  shadow: '#000',
  // red-50. 실시간 도착정보 배지 배경(RouteCandidatesView 소스 뱃지)
  realtimeTint: '#FEF2F2',
  // zinc-100. 정적 도착정보 배지 배경
  staticTint: '#F4F4F5',
} as const;

// 라이트/다크 모드와 무관하게 항상 고정인 색(브랜드/도메인 고유색). transitLineInfo.ts의
// 노선명/버스유형 라벨·조회 함수는 그대로 거기 남아있고, 원본 색상값만 이곳으로 옮겨와
// 그 파일이 여기를 참조하는 구조다(2026-11-12).
export const staticColors = {
  subway: {
    // 색상 출처: 서울/수도권/광역철도(laneID 1~9, 21-22, 91, 101~117)는 "서울 도시철도"/
    // "수도권 도시철도(중전철/경전철)"/"광역철도" 공식 색상 고시 자료(Munsell/NCS/PANTONE/
    // CMYK까지 명시된 정식 문서)에서 가져온 값. 나머지(31,41-43,48,51,71-74,78,79)는
    // 각 도시철도 노선색을 따로 조사해서 채운 값.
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
    } as Record<number, string>,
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
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
} as const;
