# 로컬 스프링 / EC2 스프링 전환 가이드

프론트가 어느 백엔드(로컬 스프링 vs EC2 프로덕션)를 바라볼지는 **딱 하나의 환경변수**로 결정됩니다.

## cloudflared 터널 쓰는 경우 — `npm run *:local` (권장)

값을 매번 직접 타이핑하면 사람이 잘못된 값(localhost, 오래된 LAN IP 등)을 넘겨서 로컬 서버
연동이 조용히 깨지는 사고가 실제로 발생했다(2026-09-02, USB 재연결 문제인 줄 알고 한참
헤맸는데 원인은 Metro를 잘못된 값으로 띄운 것이었음). `scripts/with-local-tunnel.js`가
`~/.cloudflared/config.yml`의 ingress hostname을 그대로 읽어와 자동으로 세팅해준다 — USB
연결/와이파이 상태와 무관하게 항상 같은 값이 들어간다.

```bash
npm run metro:local      # expo start를 터널 주소로
npm run pc:debug:local   # Metro 연동 필요한 apk를 빌드해 폰 다운로드 폴더에 복사
npm run pc:release:local # Metro 없이 혼자 도는 apk를 빌드해 폰 다운로드 폴더에 복사
npm run eas:dev:local    # 위 pc:debug:local과 동일한 성격이지만 EAS 클라우드에서 빌드
npm run eas:preview:local# 위 pc:release:local과 동일한 성격이지만 EAS 클라우드에서 빌드
```

EC2를 보게 하려면 `:local` 없는 짝(`npm run metro`, `npm run pc:debug`, `npm run pc:release`,
`npm run eas:dev`, `npm run eas:preview`)을 쓴다. `pc:*`는 `scripts/build-apk-to-phone.js`가
빌드 후 `adb push`로 `/sdcard/Download/gonow-debug.apk`(로컬이면 `gonow-debug-local.apk`,
release도 동일 규칙으로 `gonow-release.apk`/`gonow-release-local.apk`)에 복사해두고
끝난다 — 설치는 USB 자동 설치가 아니라 **폰에서 그 파일을 직접 눌러서** 한다(매번 같은
파일명으로 덮어써서 다운로드 폴더에 버전이 계속 쌓이지 않는다). `eas:*`는 EAS 클라우드가
빌드해서 다운로드 링크를 주는 것만 다르고 나머지(Metro 필요 여부, 서버)는 동일한 개념이다.
`production`은 배포(Play 스토어 제출)용 app-bundle이라 로컬 서버 짝이 없다(`npm run
eas:production`, 항상 EC2).

## 값을 직접 넘기는 경우 (LAN IP 등, 위 스크립트가 안 맞을 때)

```bash
# 로컬 스프링을 바라보게 하려면 파라미터를 넘긴다
EXPO_PUBLIC_API_BASE_URL=<로컬 주소> npx expo start
EXPO_PUBLIC_API_BASE_URL=<로컬 주소> node scripts/build-apk-to-phone.js debug
EXPO_PUBLIC_API_BASE_URL=<로컬 주소> node scripts/build-apk-to-phone.js release

# 아무것도 안 넘기면 EC2(https://gonow-api.uk)가 기본값
npx expo start
node scripts/build-apk-to-phone.js debug
node scripts/build-apk-to-phone.js release
```

(`pc:*` npm 스크립트는 위 `node scripts/build-apk-to-phone.js <debug|release>`를 EC2/로컬
조합별로 미리 감싸둔 것뿐이다 — 값을 직접 넘길 땐 스크립트를 그대로 호출하면 된다.)

관련 코드: `src/api/client.ts`, `src/tasks/backgroundLocationTask.ts`가 각각
`process.env.EXPO_PUBLIC_API_BASE_URL ?? 'https://gonow-api.uk'` 로 값을 결정한다. 이 값은
해당 프로세스(Metro든 빌드든)가 시작되는 그 순간에 한 번 고정되고, 프로세스가 살아있는 동안
(혹은 빌드 산출물이 존재하는 동안) 계속 유지된다 — 나중에 값을 바꾸고 싶으면 새로 시작/재빌드
해야 하며, `.ts` 코드 쪽을 고쳐서 해결할 수 있는 문제가 아니다.

**`<로컬 주소>` 값은 이 문서를 포함해 어떤 git 추적 파일에도 실제 값을 적지 않는다** — 이 저장소는
Public이라, 로컬 IP든 터널 주소든 커밋되는 순간 노출된다. 필요할 때마다 아래 방법으로 직접 확인해서 쓴다.
- LAN IP로 직접 테스트하는 경우: `ipconfig`(Windows)로 매번 확인 — Wi-Fi가 바뀌면 값도 바뀐다.
- cloudflared named tunnel을 쓰는 경우: `~/.cloudflared/config.yml`의 `hostname` 값 확인.

## `.env.local`을 다시 만들지 않는다

예전엔 `.env.local`에 `EXPO_PUBLIC_API_BASE_URL`을 넣어두고 자동으로 로컬을 바라보게 했었는데,
이 방식은 폐기했다. `.env.local`은 **빌드 방식과 무관하게 항상 자동으로 로드**되기 때문에,
"로컬 테스트용으로 켜뒀다가 깜빡 잊고 EC2용 release/preview 빌드를 만드는" 사고가 실제로 발생했다
(2026-08-23). 지금부터는 위처럼 필요할 때만 명령어 앞에 직접 붙이는 방식만 쓴다.

## PC 빌드(`pc:*`) 전 확인할 것 — `android/`가 낡았거나, EAS로 깐 앱이 폰에 있을 때

`android/`는 `app.config.js`(플러그인 포함)로부터 생성되는 산출물이라(git 추적 제외) 자동으로 갱신되지 않는다.
설정이나 플러그인을 바꾼 뒤 `npx expo prebuild --platform android --clean`을 안 하면 그 변경이 PC 빌드에 빠진다.
실제로 카카오 로그인 플러그인 추가 뒤 `android/`를 재생성하지 않아, PC 빌드가 우리 앱 키 대신 라이브러리
예제의 앱 키를 써서 카카오 동의 화면에 "dooboolab"(라이브러리 제작사)이 떴다(2026-11-18) — **이 화면에서는
절대 동의하지 말 것**(프로필이 그 앱에 제공됨).

또 EAS로 빌드해 깐 앱은 PC 빌드로 덮어쓸 수 없다 — 서명 키가 다르고(EAS 키 vs `android/app/debug.keystore`)
버전 코드도 EAS가 자동 증가시켜 더 높다(`INSTALL_FAILED_UPDATE_INCOMPATIBLE` / `VERSION_DOWNGRADE`).
PC 빌드로 바꾸려면 기존 앱을 삭제해야 하고(로그인·추적 상태 초기화), PC 디버그 키의 카카오 키 해시
(`Xo8WBi6jzSxKDVR4drqm84yr9iU=`, React Native 기본 디버그 키라 `prebuild --clean` 후에도 동일)가 카카오
콘솔에 등록돼 있어야 로그인된다. 한 번 PC 빌드로 깐 뒤에는 `adb install -r`로 덮어쓰기가 된다.

## debug/release apk를 다시 만들 때 캐시 주의

`EXPO_PUBLIC_API_BASE_URL` 값만 바꿔서(소스 코드 변경 없이) apk를 다시 빌드하면, Gradle이
"달라진 입력이 없다"고 판단해 JS 번들을 재생성하지 않고 이전 빌드의 번들을 그대로 재사용할 수
있다(`.env` 계열 파일은 Gradle이 추적하는 입력이 아니라서). 그러면 새로 빌드했는데도 예전
서버를 계속 가리키는 것처럼 보인다.

```bash
# O — scripts/build-apk-to-phone.js(= pc:* 전부)가 이미 --rerun-tasks를 포함하고 있어 항상 안전하다
npm run pc:debug:local

# X — clean은 쓰지 않는다. 네이티브 C++(CMake/ninja) 빌드 캐시가 깨져서 별도 에러가 난다
./gradlew clean assembleRelease
```

Metro(`expo start`)는 매번 새로 번들링하므로 이 문제가 없다. `pc:*`를 EC2용/local용으로 번갈아
실행해도 매번 `--rerun-tasks`가 강제되므로 캐시가 꼬여서 예전 서버를 계속 가리키는 일은 이제
구조적으로 없다.

## OTA 채널을 main / local로 완전히 분리했다 (2026-08-23 도입, 2026-10-13 채널명 정리)

`app.config.js`의 `updates.requestHeaders["expo-channel-name"]`이 `EXPO_PUBLIC_API_BASE_URL`
유무에 따라 자동으로 `main`(EC2, 팀 공유) 또는 `local`(로컬 전용)로 갈린다. 즉 로컬 서버를
겨냥해서 빌드한 앱은 애초에 `main` 채널을 쳐다보지도 않는다 — 실수로 로컬 값이 박힌 번들을
배포해도 팀원/EC2 테스터의 폰에는 물리적으로 닿을 수 없다. `eas.json`의 build 프로필
(`development`/`preview`/`production`) 3개 전부 `channel: "main"`으로 맞춰뒀다 — 어느
프로필로 빌드하든 실제로 구독하는 채널은 이 헤더 로직이 최종 결정하므로, 프로필별 channel
필드는 그 실제 동작과 일치시켜두는 게 맞다(일치 안 시켜도 동작엔 영향 없지만 헷갈림).

별도의 `local` 빌드 프로필은 만들지 않는다(과거엔 있었으나 2026-10-13 정리 때 제거) — 채널
분리가 프로필 이름이 아니라 `EXPO_PUBLIC_API_BASE_URL` 유무로만 결정되므로, `preview` 프로필에
터널 환경변수만 얹으면 `local` 프로필이 하려던 일을 그대로 한다(`npm run eas:preview:local`).
프로필을 하나 더 늘리는 것보다, 기존 프로필에 환경변수만 다르게 주는 쪽이 헷갈릴 요소가 적다.

## `eas update`(OTA) 배포는 스크립트로 브랜치를 자동 선택한다

`eas update`를 직접 치지 말고 아래로 실행한다 — 현재 셸의 `EXPO_PUBLIC_API_BASE_URL` 유무를
보고 `main`/`local` 브랜치를 자동으로 골라서 배포 직전에 화면에 보여준다
(`scripts/publish-update.js`).

```bash
npm run eas:update -- "커밋 메시지"        # EC2 채널로 배포
npm run eas:update:local -- "커밋 메시지"  # 로컬 채널로 배포
```

채널이 분리되어 있어도 **이 브랜치 이름을 사람이 직접 고르는 방식(`eas update --branch main`을
손으로 타이핑)은 여전히 실수 여지가 있다** — 로컬 값 켜둔 채로 습관적으로 `--branch main`을
치면 채널 분리와 무관하게 똑같이 사고 난다. 그래서 브랜치 선택 자체를 스크립트가 대신하게
만들어서 이 여지를 없앴다.

### 그래도 한번 오염되면 자동으로 못 고친다 (채널 분리 전 히스토리, 참고용)

`app/_layout.tsx`의 `checkAndApplyUpdate()`는 **지금 실행 중인 번들 자신에게
`EXPO_PUBLIC_API_BASE_URL`이 박혀있으면 업데이트 체크 자체를 스킵**하도록 되어 있다. 채널을
분리하기 전(2026-08-23 이전)에는 이 보호가 "이미 로컬 번들을 실행 중인 폰"에만 적용되고
`preview` 채널 자체가 오염되는 것도, 그 순간 아직 정상 번들을 실행 중이던 다른 폰이 오염된
채널을 그대로 받아버리는 것도 막아주지 못해서 실제로 사고가 났었다(정상 EC2 번들이 깔린 폰이
오염된 preview 채널을 순진하게 받아버림). 채널을 분리한 지금은 애초에 겹칠 채널이 없어져서
이 시나리오 자체가 구조적으로 막혔지만, 혹시라도 같은 채널 안에서 오염이 발생하면 여전히
재배포로는 못 고치고 **앱을 완전히 삭제하고 새 APK를 재설치**해야 한다(저장공간/데이터
지우기만으로는 안 지워지는 경우가 있었음 — 반드시 삭제 후 재설치).

## 서버를 바꿔서 테스트할 때 로그인은?

토큰은 서버별로 다르게 발급되므로(로컬 스프링 토큰은 EC2에서 무효, 반대도 마찬가지), 서버를
전환한 뒤에는 다시 로그인해야 한다. `app/index.tsx`가 앱 시작 시 저장된 토큰이 지금 서버 기준으로
유효한지 자동으로 검증하도록 되어 있어서(2026-08-23 추가), 유효하지 않은 토큰이 남아있어도 앱이
자동으로 로그인 화면으로 돌려보낸다 — 수동으로 앱 데이터를 지울 필요는 없다.
