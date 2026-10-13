#!/usr/bin/env node
// PC에서 apk를 빌드해서, USB로 자동 설치하는 대신 폰의 다운로드 폴더(/sdcard/Download/)에
// 파일로 복사해두기만 한다 — 설치는 사람이 직접 그 파일을 눌러서 한다(EAS 빌드를 받았을 때와
// 동일한 흐름). 매번 같은 파일명(gonow-debug.apk / gonow-debug-local.apk / gonow-release.apk /
// gonow-release-local.apk, EXPO_PUBLIC_API_BASE_URL 유무로 -local 접미사 결정)으로 덮어써서,
// 다운로드 폴더에 new10, new11... 식으로 버전이 계속 쌓이는 걸 막으면서도 EC2용/로컬용 파일을
// 한눈에 구분할 수 있게 한다.
//
// 사용법: node scripts/build-apk-to-phone.js debug
//        node scripts/build-apk-to-phone.js release
// (npm run pc:debug / pc:debug:local / pc:release / pc:release:local 가 이걸 감싼 것)

const { spawnSync } = require('child_process');
const path = require('path');

const variant = process.argv[2];
if (variant !== 'debug' && variant !== 'release') {
  console.error('사용법: node scripts/build-apk-to-phone.js <debug|release>');
  process.exit(1);
}

const androidDir = path.join(__dirname, '..', 'android');
const isWindows = process.platform === 'win32';
const gradleCommand = isWindows ? '.\\gradlew.bat' : './gradlew';
const gradleTask = variant === 'debug' ? 'assembleDebug' : 'assembleRelease';

// EXPO_PUBLIC_API_BASE_URL은 JS 번들링 태스크(createBundle*JsAndAssets)의 입력으로 등록돼
// 있어(android/app/build.gradle) 값이 바뀌면 그 태스크만 자동으로 다시 돈다 — 예전처럼 매번
// 전체를 강제 재실행(--rerun-tasks)할 필요 없음(docs/local-vs-ec2-server.md 참고).
console.log(`[1/2] ${gradleCommand} ${gradleTask} (cwd: ${androidDir})`);
const buildResult = spawnSync(gradleCommand, [gradleTask], {
  cwd: androidDir,
  stdio: 'inherit',
  shell: true,
});
if (buildResult.status !== 0) {
  process.exit(buildResult.status ?? 1);
}

const isLocal = Boolean(process.env.EXPO_PUBLIC_API_BASE_URL);
const remoteApkName = `gonow-${variant}${isLocal ? '-local' : ''}.apk`;
const localApkPath = path.join(androidDir, 'app', 'build', 'outputs', 'apk', variant, `app-${variant}.apk`);
const remoteApkPath = `/sdcard/Download/${remoteApkName}`;

console.log(`[2/2] adb push ${localApkPath} ${remoteApkPath}`);
const pushResult = spawnSync('adb', ['push', localApkPath, remoteApkPath], {
  stdio: 'inherit',
  shell: true,
});
if (pushResult.status !== 0) {
  process.exit(pushResult.status ?? 1);
}

console.log(`완료 — 폰의 다운로드 폴더에서 ${remoteApkName}를 눌러 설치하세요.`);
