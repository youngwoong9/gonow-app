# GoNow

GoNow는 목적지와 도착 희망 시각만 입력하면 실시간 이동 상황을 반영해 "지금 몇 시에 출발해야 하는지"를 자동으로 계산해주는 위치 기반 스마트 알람 서비스입니다. 개인 일정뿐 아니라 그룹 약속, 막차 기준 귀가까지 하나의 앱에서 관리할 수 있습니다.

이 저장소는 GoNow의 **React Native(Expo) 프론트엔드**이자, 프로젝트 전체를 대표하는 저장소입니다.

## 관련 저장소

GoNow는 3개의 저장소로 구성되어 있습니다.

| 저장소 | 역할 |
| --- | --- |
| **GoNow_Fronted** (현재 저장소) | 모바일 앱 (React Native / Expo) |
| [gonow-spring](https://github.com/26-1-Capstone-2/gonow-spring) | 백엔드 REST API 서버 (Spring Boot) — DB 저장, 인증, 상태 관리 |
| [CounterClockEngine2](https://github.com/26-1-Capstone-2/CounterClockEngine2) | 계산 서버 (Flask) — 지도 API 호출 및 ETA/출발 알람 시각 계산 |

세 서버는 `앱 → Spring(저장) → Flask(계산) → Spring(결과 저장) → 앱` 순서로 통신합니다. 좌표 계산이 필요한 요청은 항상 Spring이 Flask를 중계하며, 앱은 Flask와 직접 통신하지 않습니다.

## 주요 기능

- **위치 기반 스마트 알람**: 실시간 이동 상황을 반영해 출발 시각을 자동 계산
- **다단계 알람**: 여유 → 주의 → 위험 → 임계 4단계로 긴급도에 따라 소리/진동 강도 조절
- **잠금화면 전체화면 알람**: 임계 단계는 잠금화면 위에도 전체화면으로 표시
- **알람 3종 통합**: 개인 / 그룹 / 귀가(막차·데드라인) 알람을 하나의 앱에서 관리
- **그룹 도착 현황 공유**: 그룹원의 도착 예정/완료 시각을 실시간 공유
- **카카오맵 길찾기 연동**: 푸시 알림과 알람 카드에서 원탭으로 경로 안내 실행
- **캘린더**: 개인/그룹/귀가 알람을 월별 캘린더에서 색상으로 구분해 확인
- **적응형 GPS 폴링**: 상황(지오펜스/폴링)에 따라 위치 확인 빈도를 조절해 배터리 소모 최소화

## 시작하기

> ⚠️ 이 프로젝트는 `@notifee`, 백그라운드 위치 추적 등 커스텀 네이티브 모듈을 사용합니다.
> **Expo Go로는 실행할 수 없습니다.** 반드시 아래 빌드 방식을 사용하세요.

### 사전 준비

- Node.js
- EAS CLI (`npm install -g eas-cli` 후 `eas login`)
- Firebase 설정 파일 `google-services.json` (프로젝트 루트에 위치)

### 설치

```bash
npm install
```

`postinstall`로 `patch-package`가 자동 실행되어 `patches/` 폴더의 네이티브 모듈 패치가 적용됩니다.

### 환경 변수

기본값은 EC2 프로덕션 서버(`https://gonow-api.uk`)를 바라봅니다. 로컬 백엔드 서버를 바라보려면
`EXPO_PUBLIC_API_BASE_URL`을 설정해야 하는데, `.env` 계열 파일에 값을 넣어두지 않습니다(값이
고정돼버려서 실수로 EC2용 빌드에 로컬 값이 섞여 들어가는 사고가 있었음 — 상세는
`docs/local-vs-ec2-server.md` 참고). 아래 `:local`이 붙은 명령어가 cloudflared 터널 주소를
실행 시점마다 자동으로 채워준다.

### 개발 (Metro 핫리로드 필요)

```bash
# 최초 1회: dev client apk를 폰 다운로드 폴더에 저장(EC2) 또는 pc:debug(:local)로 로컬 PC 빌드
npm run eas:dev          # 또는: npm run eas:dev:local / npm run pc:debug / npm run pc:debug:local

# 설치 후 매번: Metro 서버 실행 → 기기에서 자동 연결
npm run metro            # EC2 바라볼 때
npm run metro:local      # 로컬 스프링 바라볼 때
```

### 테스트용 APK(Metro 불필요, 완성품)

```bash
npm run eas:preview        # EAS 클라우드 빌드, EC2
npm run eas:preview:local  # EAS 클라우드 빌드, 로컬 스프링
npm run pc:release         # 내 PC에서 빌드, EC2
npm run pc:release:local   # 내 PC에서 빌드, 로컬 스프링
```

EAS 쪽은 빌드 완료 후 링크를 폰에서 다운로드해서 설치하고, `pc:*`는 빌드 후 `adb push`로
폰의 다운로드 폴더에 직접 복사해준다 — 둘 다 설치는 폰에서 파일을 눌러 수동으로 한다.

### 배포(Play 스토어 제출용)

```bash
npm run eas:production
```

### OTA 업데이트 배포

```bash
npm run eas:update -- "업데이트 메시지"
```

네이티브 변경 없이 JS 번들만 수정했을 때, 이미 설치된 앱에 즉시 반영합니다.

## 주요 명령어

| 명령어 | 설명 |
| --- | --- |
| `npm run metro` / `metro:local` | Expo 개발 서버만 실행(EC2 / 로컬) |
| `npm run pc:debug` / `pc:debug:local` | 내 PC에서 dev client apk 빌드 → 폰 다운로드 폴더에 복사(EC2 / 로컬) |
| `npm run pc:release` / `pc:release:local` | 내 PC에서 완성품 apk 빌드 → 폰 다운로드 폴더에 복사(EC2 / 로컬) |
| `npm run eas:dev` / `eas:dev:local` | EAS 클라우드에서 dev client apk 빌드(EC2 / 로컬) |
| `npm run eas:preview` / `eas:preview:local` | EAS 클라우드에서 완성품 apk 빌드(EC2 / 로컬) |
| `npm run eas:production` | 배포(Play 스토어 제출용 app-bundle) 빌드 |
| `npm run lint` | ESLint 검사 |
| `npm run eas:update` / `eas:update:local` | EAS Update로 OTA 배포(EC2 / 로컬) |

## 프로젝트 구조

```
app/            화면 및 라우팅 (Expo Router 기반)
src/
  api/          서버 API 호출
  screens/      화면 컴포넌트
  services/     알람 서비스 등 비즈니스 로직
  tasks/        백그라운드 위치추적/지오펜스 헤드리스 태스크
  utils/        공통 유틸리티 (알림 채널 등)
  store/        Zustand 전역 상태
modules/        커스텀 네이티브 모듈 (포그라운드 서비스, 배터리 최적화 확인 등)
assets/         이미지 및 정적 파일
```

## 기술 스택

- **언어/프레임워크**: TypeScript, React Native 0.81, Expo SDK 54 (Expo Router)
- **상태 관리**: Zustand
- **위치/백그라운드**: expo-location, expo-task-manager, 커스텀 네이티브 모듈(`modules/`)
- **알림**: Notifee, expo-notifications, Firebase Cloud Messaging
- **UI**: @gorhom/bottom-sheet, react-native-calendars, react-native-reanimated
- **저장소**: expo-secure-store(Refresh Token), AsyncStorage
- **배포**: EAS Build / EAS Update
