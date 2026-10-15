#!/usr/bin/env node
// eas update를 실행할 때 대상 브랜치(채널)를 사람이 고르지 않고 EXPO_PUBLIC_API_BASE_URL
// 존재 여부로 자동 선택한다. 값은 그대로 흘려보내기만 하고(강제로 비우지 않음 — client.ts가
// ?? 로 null/undefined만 기본값으로 처리하므로, 빈 문자열로 밀어버리면 오히려 앱이 깨짐),
// 어느 브랜치로 나가는지 실행 전에 화면에 명확히 보여준다.
// 사용법: node scripts/publish-update.js ["커밋 메시지"]
// 메시지를 생략하면 마지막 git 커밋 메시지를 대신 쓴다 — eas update는 non-interactive
// 환경(이 스크립트처럼 코드로 실행)에서 --branch와 함께 쓸 때 --message 없이는 그냥 에러
// 내고 끝난다(--auto를 쓰면 메시지를 자동으로 채워주지만, --auto는 브랜치도 git 브랜치명
// 기준으로 자기가 골라버려서 이 프로젝트의 "env var로 local/main 직접 선택" 방식과 충돌한다
// — 2026-10-14 직접 실행해서 확인). 그래서 git 쪽에서 직접 가져와 채워준다.
// (docs/local-vs-ec2-server.md 참고, 2026-08-23)

const { spawnSync, execSync } = require('child_process');

function resolveMessage() {
  const fromArg = process.argv[2];
  if (fromArg) return fromArg;
  try {
    return execSync('git log -1 --pretty=%s', { encoding: 'utf-8' }).trim();
  } catch {
    return null;
  }
}

const message = resolveMessage();
if (!message) {
  console.error('사용법: node scripts/publish-update.js "커밋 메시지" (git 커밋 메시지 자동 추출도 실패함)');
  process.exit(1);
}

const isLocal = Boolean(process.env.EXPO_PUBLIC_API_BASE_URL);
const branch = isLocal ? 'local' : 'main';

console.log('='.repeat(60));
console.log(`대상 브랜치: ${branch}`);
console.log(`EXPO_PUBLIC_API_BASE_URL: ${isLocal ? '설정됨 (로컬 서버 겨냥 번들)' : '없음 (EC2 기본값)'}`);
console.log('='.repeat(60));

// shell: true인 경우 Node가 인자를 자동으로 따옴표 처리해주지 않아(Windows cmd 기준),
// 공백 포함 메시지가 여러 개의 별도 인자로 쪼개져 전달되는 문제가 있었다 — 직접 감싸준다.
// GoNow는 순수 안드로이드 앱(iOS 서비스 계획 없음, 웹 미사용)이라 --platform android로
// iOS 번들링을 건너뛴다 — 실측 결과 플랫폼 전체(android+ios+web) 번들링에 1분 51초가
// 걸렸는데, 그중 iOS(26초)·웹(45초) 번들링은 전부 안 쓰는 산출물이었다(2026-10-14 확인).
const args = ['eas', 'update', '--branch', branch, '--platform', 'android', '--message', `"${message}"`];

const result = spawnSync('npx', args, { stdio: 'inherit', shell: true });

process.exit(result.status ?? 1);
