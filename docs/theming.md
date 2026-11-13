# 다크모드/색상 테마 가이드

새 색상을 추가하거나 화면에 색을 입힐 때 참고하는 문서. 2026-11-13 다크모드 전면 도입 과정에서
겪은 시행착오(렌더링 성능 버그, 안드로이드 네이티브 버그 등)를 바탕으로 정리했다.

## 색상의 단일 소스(SSOT): `src/config/theme.js`

모든 색은 이 파일의 `lightColors`/`darkColors`에서만 정의한다. 다른 곳에 색상 리터럴을
하드코딩하지 않는다. 값 자체는 `@radix-ui/colors`에서 가져오고(라이트/다크 쌍이 명암비까지
맞춰 사전 검증된 패키지), 우리는 "어느 역할에 어느 색군·단계를 쓸지"만 정한다.

## 1. 새 색상을 추가할 때 — 라이트/다크가 필요한가?

**기본값은 "라이트/다크 둘 다 필요"다.** background/foreground/border/card처럼 화면의 "표면"에
해당하는 색은 거의 항상 명암이 반전돼야 한다. 확신이 없으면 일단 둘 다 값을 넣어두고, 나중에
실제로 같은 값이란 게 확인되면 아래처럼 고정값으로 단순화한다.

**라이트/다크 무관(고정)인 경우**: personal(파랑)/group(주황)/home(초록)처럼 Radix 9단계 같은
중간 채도·명도의 "브랜드/카테고리 색"은 밝은 배경 위에서도 어두운 배경 위에서도 똑같이 잘
보이는 경우가 많다 — 실제로 이 프로젝트의 personal/group/home/destructive 등은 라이트·다크에서
**동일한 값**이다. 이런 색은:
- `theme.js` 상단의 `fixedDark`/`fixedWhite`/`fixedShadow`처럼 모듈 상수 하나로 선언하고
  `lightColors`/`darkColors` 양쪽에 그대로 참조한다 (`shadowColor`, `inverseText`,
  `overlayDim` 등 기존 사례 참고).
- 왜 중요한가는 3절 참고 — 고정값이라는 걸 명시해두면 그 색을 쓰는 코드가 `useThemeColors()`를
  구독할 필요 자체가 없다는 신호가 된다.

**판단이 애매하면**: 실제 라이트/다크 화면에 나란히 띄워서 눈으로 확인하고 결정한다. 짐작으로
고정값 처리하지 않는다 — 나중에 "다크모드에서 이 색만 유독 안 보인다"는 버그로 돌아온다.

## 2. 색상이 화면에 적용되는 두 가지 경로

### (A) className — 기본으로 이 경로를 쓴다

```tsx
<View className="bg-card">
<Text className="text-foreground">
```

`tailwind.config.js`가 `theme.js`의 `lightColors` 키를 그대로 가져다 `var(--키)`로 매핑해두고,
실제 라이트/다크 값은 `global.css`의 `:root`/`.dark:root`에서 공급한다(`scripts/
generate-theme-css.js`가 `theme.js`에서 자동 생성 — **직접 수정 금지**, 색상을 고치면
`node scripts/generate-theme-css.js`를 다시 돌려서 `global.css`를 갱신해야 한다).

이 경로는 nativewind의 `colorScheme.set()`을 통해 **리액트 리렌더 없이 네이티브 스타일
레이어에서 직접 전환**된다 — 테마가 바뀌어도 이 className을 쓰는 컴포넌트는 리렌더되지 않는다.
**새 색을 쓸 땐 항상 이 경로가 가능한지 먼저 검토한다.**

### (B) `useThemeColors()`/`useIsDarkMode()` — style prop으로 직접 넘겨야 할 때만

아이콘 라이브러리의 `color` prop, `shadowColor`, 네이버맵 `isNightModeEnabled` 같은 className이
안 먹는 서드파티 전용 prop만 이 경로를 쓴다. `@expo/vector-icons`는 `src/config/
cssInteropSetup.ts`로 cssInterop이 적용돼 있어서 `color={...}` 대신 `className="text-xxx"`가
되는 경우가 많다 — 아이콘 색을 넘길 땐 `color` prop보다 `className`을 먼저 시도한다.

이 경로는 **진짜 리액트 리렌더를 유발한다** — 호출한 컴포넌트가 테마 토글마다 다시 렌더링된다.
그래서 구독 위치를 신중하게 골라야 한다. 아래 3절 참고.

## 3. 안티패턴 — "화면 전체/리스트 아이템마다 직접 구독"

**실제로 겪은 버그**: `MainCalendarScreen`과 그 안의 `CalendarMonth`(한 달치 그리드, 최대 4개
동시 마운트)가 각각 `useThemeColors()`를 직접 호출하고 있었다. 설정 화면에서 테마를 토글하면,
**화면에 안 보이는** `MainCalendarScreen`(Expo Router 스택에 뒤에 깔려 계속 마운트돼 있음)까지
매번 통째로 리렌더됐다 — React Profiler 실측 ~300ms, 테마 토글 전체가 느려지는 체감으로
이어졌다. 더 전에는 날짜 칸(`DayCell`, 한 달에 35~40개)이 각각 직접 구독해서 토글 한 번에
224개 컴포넌트·1초 넘는 렌더링이 난 적도 있다.

**지켜야 할 규칙**:

1. **className으로 표현 가능하면 구독 자체를 하지 않는다.** (A) 경로를 쓰면 이 문제가 애초에
   안 생긴다 — `YearCalendarScreen`이 `useThemeColors()`를 한 번도 안 부르는 게 이상적인 예.
2. **리스트/그리드 안에서 반복 렌더되는 아이템이 각자 구독하지 않는다.** 부모(리스트를 감싸는
   컴포넌트)가 한 번만 구독해서 `colors`를 prop으로 내려주고, 아이템 컴포넌트는 `React.memo`로
   감싼다(`DayCell` 패턴).
3. **화면(route) 최상위에서 구독하지 않는다.** 화면은 Expo Router 스택에서 뒤로 가도 보통
   마운트된 채로 남는다 — 안 보일 때도 테마 토글마다 리렌더된다. style prop이 꼭 필요한
   부분만 **별도의 작은 자식 컴포넌트로 분리**해서 그 컴포넌트만 구독하게 한다
   (`MainCalendarScreen`의 `UpcomingSection` 패턴 — 틴트 배경색(`.bg`)이 필요한 "다가오는
   일정" 리스트만 분리해서 구독).
4. **값이 테마 불변이면 아예 구독하지 않는다.** personal/group/home의 `.color`/`.icon`/`.label`은
   라이트·다크가 같은 값이라, `getAlarmTypeMeta(lightColors)`를 모듈 최상단에서 한 번만 계산해
   상수로 재사용한다(`MainCalendarScreen.tsx`의 `STATIC_KIND_META` 패턴) — `.bg`(틴트)처럼
   실제로 테마마다 다른 필드만 그때그때 `useThemeColors()`로 구한다.

**새 화면/컴포넌트를 만들 때 체크리스트**:
- [ ] 이 색, className으로 가능한가? → 가능하면 (A)로
- [ ] style prop이 꼭 필요하다면, 그 부분이 "화면 전체" 또는 "리스트 아이템 반복"에 해당하는가?
      → 맞다면 별도의 작은 컴포넌트로 분리해서 거기서만 구독
- [ ] 이 색이 테마 불변값인가? → 맞다면 모듈 상수로 미리 계산해두고 구독 자체를 생략

## 4. 전역 캐스케이드의 고유 지연과 로컬 `vars()` 오버라이드

(A) 경로(className)는 리렌더는 없지만, `colorScheme.set()` 이후 네이티브 스타일 레이어에
실제로 전파되기까지 고정된 지연이 있다(실측 수백 ms대, 2번 안티패턴을 전부 잡아도 이 지연
자체는 안 없어진다 — 2026-11-13 재검증 완료). 화면 밖(안 보이는 화면)이라면 상관없지만,
**방금 탭한 그 화면 자신**이 이 지연을 느끼면 체감이 나쁘다.

그래서 설정 화면(`ProfileSettingsScreen.tsx`)의 테마 토글처럼 "이 화면 자체가 탭의 결과를 바로
보여줘야 하는" 예외적인 경우에만, 화면 루트에 로컬 `vars()`를 걸어 nativewind의 전역 캐스케이드를
우회하고 Zustand 상태(`themeStore`)에서 즉시 계산한 색을 직접 주입한다. **이 패턴은 예외다** —
보통의 화면은 전역 캐스케이드((A) 경로)만으로 충분하고, 로컬 `vars()`는 "토글 버튼이 있는 바로
그 화면"처럼 꼭 필요한 곳에만 추가한다.

## 5. `'system'` 모드의 안드로이드 네이티브 버그

`colorScheme.set('system')`은 내부적으로 `AppCompatDelegate.setDefaultNightMode
(MODE_NIGHT_FOLLOW_SYSTEM)`을 호출하는데, 이 Activity의 Configuration이 실제로 갱신되기까지
안드로이드 내부적으로 수백 ms가 걸린다 — 그 사이엔 RN의 `Appearance.getColorScheme()`이 전환
"전" 값을 그대로 돌려준다(JS 캐싱 문제가 아니라 네이티브 자체의 타이밍 문제, React Native
GitHub에 같은 영역의 반복된 이슈들 있음). 그래서 시스템 모드가 실제로 무엇으로 해석되는지는
`modules/system-appearance-native/`(Application Context에서 직접 읽어 Activity 단위
오버라이드/전환 지연을 우회하는 커스텀 네이티브 모듈)를 거쳐 `src/store/themeStore.ts`의
`systemSnapshot`으로만 읽는다 — `Appearance.getColorScheme()`/`useColorScheme()`을 'system'
해석 목적으로 직접 쓰지 않는다.

## 요약: 새 색 추가 절차

1. `theme.js`의 `lightColors`/`darkColors`에 값 추가(라이트/다크 다르면 각각, 같으면 고정 상수
   패턴)
2. `node scripts/generate-theme-css.js` 실행 → `global.css` 재생성
3. 웬만하면 className(`bg-새색`/`text-새색`)으로 사용 — 추가 설정 불필요(tailwind.config.js가
   `theme.js` 키를 자동으로 가져감)
4. className이 안 되는 곳(아이콘 `color`, `shadowColor` 등)만 `useThemeColors()` — 이때 구독
   위치가 "화면 전체"나 "리스트 반복"이 아닌지 3절 체크리스트로 확인
