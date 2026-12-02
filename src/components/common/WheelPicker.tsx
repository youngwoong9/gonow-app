import { useThemeColors } from '@/src/hooks/useThemeColors';
import QuidonePickerBase, { withVirtualized } from '@quidone/react-native-wheel-picker';
import { type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';

// ScrollView.Context는 런타임엔 존재하지만(ScrollView.js의 static Context) RN 타입 선언에는
// 빠져 있어서 any로 꺼낸다 — 아래 "ScrollView.Context.Provider value={null}" 중첩경고 우회용.
const ScrollViewContext = (ScrollView as any).Context;

// withVirtualized — 내부 스크롤러를 평범한 ScrollView 대신 FlatList로 바꿔서 REPEAT번 복제된
// 전체 데이터 중 화면에 보이는 몇 개만 실제로 마운트한다(getItemLayout 기반 가상화). 바텀시트
// 안이 아니라 평범한 화면의 평범한 ScrollView 안이라 바텀시트 제스처 경합 자체가 없다.
const QuidonePicker = withVirtualized(QuidonePickerBase);

interface WheelPickerProps {
  items: string[];
  value: string;
  onChange: (value: string) => void;
  // 오전/오후처럼 "끝까지 가면 처음으로 돌아오는" 게 오히려 어색한 목록은 false로 끈다
  // (기본은 true — 시/분처럼 계속 도는 게 자연스러운 목록용).
  loop?: boolean;
  itemHeight?: number;
  visibleCount?: number;
}

// @quidone/react-native-wheel-picker — 카카오맵류 3D 원통 휠(opacity/rotateX/translateY를
// 중심으로부터 거리에 따라 보간)을 자체 제공하는 검증된 라이브러리. 소스를 직접 읽어 확인함.
//
// 무한 루프는 라이브러리 기본 기능이 아니다 — items를 REPEAT번 이어붙인 목록을 만들고, 각 항목의
// value는 "절대 위치"(겹치지 않는 고유값)로, label은 실제 표시값으로 분리해서 넘긴다. value를
// 실제 문자열로 그대로 겹쳐 쓰면 라이브러리가 매번 findIndex로 "처음 등장하는" 위치를 찾아버려서
// (useValueIndex) 사용자가 아무리 스크롤해도 선택할 때마다 맨 첫 블록으로 튕겨 돌아간다.
// withVirtualized 덕분에 REPEAT를 늘려도 마운트 비용이 늘지 않는다(화면에 보이는 몇 개만 실제
// 렌더링) — 이 값은 순전히 "한 번의 스크롤 제스처로 끝에 닿지 않을 만큼 넉넉한가"만 신경 쓰면 된다.
// 가상화가 비용을 공짜로 만들어준 만큼 여유를 넉넉하게 잡는다(중심에서 양쪽으로 100블록).
const REPEAT = 201;

// 라이브러리의 항목별 탭 스크롤(enableScrollByTapOnItem)은 쓰지 않는다 — 원통 효과를 내려고 translateY를
// 선형 연장(extrapolate: extend)해서, 윈도우에 마운트된 먼 항목들이 투명한 채로 가운데 근처에 겹쳐 쌓이고
// 그중 맨 위 항목이 탭을 가로챈다(어느 칸을 눌러도 항상 +40칸 같은 엉뚱한 위치로 이동). 대신 휠 전체의
// 터치 위치로 이동할 칸 수를 계산한다. 경계는 rotateX로 압축된 칸 높이(중심 기준 약 0.93·h, 0.5·h 간격)에 맞췄다.
const TAP_MAX_MOVE_DP = 8;
const TAP_MAX_DURATION_MS = 400;
const TAP_NEXT_ROW_RATIO = 0.47;
const TAP_SECOND_ROW_RATIO = 1.27;

function tapRowOffset(dy: number, itemHeight: number, maxRows: number) {
  const ratio = Math.abs(dy) / itemHeight;
  const rows = ratio < TAP_NEXT_ROW_RATIO ? 0 : ratio < TAP_SECOND_ROW_RATIO ? 1 : 2;
  return Math.sign(dy) * Math.min(rows, maxRows);
}

export function WheelPicker({ items, value, onChange, loop = true, itemHeight = 40, visibleCount = 5 }: WheelPickerProps) {
  const colors = useThemeColors();
  const overlayItemStyle = useMemo(() => ({
    borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: 'transparent',
  }), [colors.border]);
  const itemTextStyle = useMemo(() => ({ color: colors.foreground, fontWeight: '600' as const }), [colors.foreground]);

  const flatData = useMemo(() => items.map((label) => ({ value: label, label })), [items]);

  const centerBlock = Math.floor(REPEAT / 2);
  const loopData = useMemo(() => {
    const data: { value: number; label: string }[] = [];
    for (let block = 0; block < REPEAT; block++) {
      items.forEach((label, i) => data.push({ value: block * items.length + i, label }));
    }
    return data;
  }, [items]);
  const [absoluteIndex, setAbsoluteIndex] = useState(() => centerBlock * items.length + Math.max(0, items.indexOf(value)));
  const displayedRef = useRef(value);
  const [remountKey, setRemountKey] = useState(0);

  const wrapperRef = useRef<ComponentRef<typeof View>>(null);
  const touchStartRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const handleTapRef = useRef<(pageY: number, centerY: number) => void>(() => {});
  handleTapRef.current = (pageY, centerY) => {
    const maxRows = Math.floor(visibleCount / 2);
    const rows = tapRowOffset(pageY - centerY, itemHeight, maxRows);
    if (rows === 0) return;
    if (loop) {
      const next = Math.min(loopData.length - 1, Math.max(0, absoluteIndex + rows));
      setAbsoluteIndex(next);
      displayedRef.current = loopData[next].label;
      onChange(loopData[next].label);
      return;
    }
    const current = Math.max(0, items.indexOf(value));
    const next = Math.min(items.length - 1, Math.max(0, current + rows));
    if (next !== current) {
      displayedRef.current = items[next];
      onChange(items[next]);
    }
  };

  const onTouchStart = (e: { nativeEvent: { pageX: number; pageY: number } }) => {
    touchStartRef.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, at: Date.now() };
  };
  const onTouchEnd = (e: { nativeEvent: { pageX: number; pageY: number } }) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const { pageX, pageY } = e.nativeEvent;
    const moved = Math.hypot(pageX - start.x, pageY - start.y);
    if (moved > TAP_MAX_MOVE_DP || Date.now() - start.at > TAP_MAX_DURATION_MS) return;
    // 터치의 pageY와 같은 좌표계(루트 뷰 기준)를 주는 measure를 쓴다 — measureInWindow는 상태바 높이만큼 어긋난다.
    wrapperRef.current?.measure((_x, _y, _w, height, _pageX, wrapperPageY) => handleTapRef.current(pageY, wrapperPageY + height / 2));
  };
  const onTouchCancel = () => { touchStartRef.current = null; };

  // 값이 바뀐 렌더와 아래 effect 사이에는 휠이 아직 옛 위치라, 옛 선택기의 스크롤 종료 이벤트가 낡은 항목을
  // 사용자 선택처럼 내보낼 수 있다(prop value가 휠이 보여주던 값과 다른 구간). 그 이벤트는 버린다.
  const isStaleEmission = () => {
    if (value === displayedRef.current) return false;
    console.log(`[WheelPicker] 외부 값 반영 전 이벤트 무시: 표시 ${displayedRef.current}, 요청 ${value}`);
    return true;
  };

  // 알람 수정 화면처럼 마운트 직후 서버 값이 들어오는 경우, 라이브러리의 애니메이션 동기화 스크롤이
  // FlatList의 초기 스크롤 보정과 겹쳐 휠이 옛 위치에 남고, 스크롤 종료 때 옛 값으로 onValueChanged가
  // 불려 상태까지 덮어쓴다(시/오전오후가 기본값 7·오전으로 저장됨). 우리가 내보낸 값이 아닌 외부 변경은
  // 선택기를 새 값으로 다시 마운트해 항상 초기 위치 경로를 타게 한다.
  useEffect(() => {
    if (value === displayedRef.current) return;
    console.log(`[WheelPicker] 외부 값 변경 → 재마운트: ${displayedRef.current} → ${value}`);
    displayedRef.current = value;
    setAbsoluteIndex(centerBlock * items.length + Math.max(0, items.indexOf(value)));
    setRemountKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // 가상화된 내부 리스트(FlatList)가 화면의 바깥 ScrollView와 같은 세로 방향으로 중첩되면
  // RN이 "VirtualizedLists should never be nested..." 경고를 띄운다 — 실제로 두 스크롤이
  // 충돌하는지와 무관하게 "세로 ScrollView 조상이 있는가"만 보는 정적 체크라, 이 휠처럼
  // 자체 고정 높이 안에서 독립적으로 스크롤되도록 의도한 중첩에도 똑같이 뜬다. ScrollView.Context를
  // null로 리셋해서 "이 아래는 ScrollView에 안 걸린 것으로 쳐라"라고 명시적으로 알려준다
  // (nestedScrollEnabled는 라이브러리가 이미 내부에서 켜둠 — 제스처 동작 자체는 처음부터 정상).
  const picker = loop ? (
    <QuidonePicker
      key={remountKey}
      data={loopData}
      value={absoluteIndex}
      onValueChanged={({ item }) => {
        if (isStaleEmission()) return;
        setAbsoluteIndex(item.value);
        displayedRef.current = item.label;
        if (item.label !== value) onChange(item.label);
      }}
      itemHeight={itemHeight}
      visibleItemCount={visibleCount}
      width="100%"
      itemTextStyle={itemTextStyle}
      overlayItemStyle={overlayItemStyle}
    />
  ) : (
    <QuidonePicker
      key={remountKey}
      data={flatData}
      value={value}
      onValueChanged={({ item }) => {
        if (isStaleEmission()) return;
        displayedRef.current = item.value;
        onChange(item.value);
      }}
      itemHeight={itemHeight}
      visibleItemCount={visibleCount}
      width="100%"
      itemTextStyle={itemTextStyle}
      overlayItemStyle={overlayItemStyle}
    />
  );

  return (
    <View ref={wrapperRef} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onTouchCancel={onTouchCancel}>
      <ScrollViewContext.Provider value={null}>{picker}</ScrollViewContext.Provider>
    </View>
  );
}
