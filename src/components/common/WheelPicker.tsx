import { useThemeColors } from '@/src/hooks/useThemeColors';
import QuidonePickerBase, { withVirtualized } from '@quidone/react-native-wheel-picker';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';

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

  // 알람을 "수정"하는 경우처럼, 바깥에서 value가 바뀌었는데 그게 지금 휠이 가리키는 absoluteIndex의
  // label과 다르면(= 우리 자신의 onValueChanged가 아니라 외부에서 값을 새로 밀어넣은 경우) 그
  // 값에 맞는 새 가운데 블록 위치로 다시 맞춘다. loop=false일 땐 라이브러리가 value를 그대로
  // 쓰므로 이 보정이 필요 없다.
  useEffect(() => {
    if (!loop) return;
    if (loopData[absoluteIndex]?.label !== value) {
      setAbsoluteIndex(centerBlock * items.length + Math.max(0, items.indexOf(value)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, loop]);

  // 가상화된 내부 리스트(FlatList)가 화면의 바깥 ScrollView와 같은 세로 방향으로 중첩되면
  // RN이 "VirtualizedLists should never be nested..." 경고를 띄운다 — 실제로 두 스크롤이
  // 충돌하는지와 무관하게 "세로 ScrollView 조상이 있는가"만 보는 정적 체크라, 이 휠처럼
  // 자체 고정 높이 안에서 독립적으로 스크롤되도록 의도한 중첩에도 똑같이 뜬다. ScrollView.Context를
  // null로 리셋해서 "이 아래는 ScrollView에 안 걸린 것으로 쳐라"라고 명시적으로 알려준다
  // (nestedScrollEnabled는 라이브러리가 이미 내부에서 켜둠 — 제스처 동작 자체는 처음부터 정상).
  if (!loop) {
    return (
      <ScrollViewContext.Provider value={null}>
        <QuidonePicker
          data={flatData}
          value={value}
          onValueChanged={({ item }) => onChange(item.value)}
          itemHeight={itemHeight}
          visibleItemCount={visibleCount}
          width="100%"
          itemTextStyle={itemTextStyle}
          overlayItemStyle={overlayItemStyle}
          enableScrollByTapOnItem
        />
      </ScrollViewContext.Provider>
    );
  }

  return (
    <ScrollViewContext.Provider value={null}>
      <QuidonePicker
        data={loopData}
        value={absoluteIndex}
        onValueChanged={({ item }) => {
          setAbsoluteIndex(item.value);
          if (item.label !== value) onChange(item.label);
        }}
        itemHeight={itemHeight}
        visibleItemCount={visibleCount}
        width="100%"
        itemTextStyle={itemTextStyle}
        overlayItemStyle={overlayItemStyle}
        enableScrollByTapOnItem
      />
    </ScrollViewContext.Provider>
  );
}
