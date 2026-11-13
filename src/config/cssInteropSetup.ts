// 아이콘 라이브러리(@expo/vector-icons)의 color prop을 className(text-x)에서 직접 해석하게
// 등록한다 — color={colors.x}로 useThemeColors()를 구독해야 했던 이유가 아이콘 색 하나였던
// 컴포넌트는 이제 className만으로 충분해진다. 리스트 안에 반복되는 컴포넌트가 각자 테마 훅을
// 구독하면서 토글 때 항목 수만큼 리렌더가 겹치던 문제(DayCell/AlarmListCard 등, 2026-11-13
// 발견)의 재발을 구조적으로 막기 위한 조치 — className 기반 색상은 네이티브 스타일 레이어에서
// 바로 갱신되고 React 리렌더가 필요 없다(YearCalendarScreen의 MiniMonth가 이미 증명한 패턴).
//
// IconProps가 react-native TextProps를 상속해서(react-native-css-interop/types.d.ts가
// TextProps에 className을 이미 선언해둠) 별도 타입 선언 없이 바로 className을 쓸 수 있다.
//
// app/_layout.tsx에서 최상단 한 번만 import(부수효과) — 아이콘 컴포넌트가 처음 렌더되기 전에
// 등록만 되면 되므로 어디서 import하든 상관없지만, 앱 진입점에 두는 게 가장 명확하다.
import { cssInterop } from 'nativewind';
import {
  Entypo,
  Feather,
  FontAwesome5,
  FontAwesome6,
  Ionicons,
  MaterialCommunityIcons,
  MaterialIcons,
} from '@expo/vector-icons';

const colorFromClassName = { target: false, nativeStyleToProp: { color: 'color' } } as const;

cssInterop(Entypo, { className: colorFromClassName });
cssInterop(Feather, { className: colorFromClassName });
cssInterop(FontAwesome5, { className: colorFromClassName });
cssInterop(FontAwesome6, { className: colorFromClassName });
cssInterop(Ionicons, { className: colorFromClassName });
cssInterop(MaterialCommunityIcons, { className: colorFromClassName });
cssInterop(MaterialIcons, { className: colorFromClassName });
