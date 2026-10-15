#!/usr/bin/env node
// 로컬 스프링을 겨냥할 때 EXPO_PUBLIC_API_BASE_URL을 사람이 매번 직접 타이핑하지 않도록,
// cloudflared 설정 파일(~/.cloudflared/config.yml)의 ingress 호스트네임을 그대로 읽어와
// 자동으로 세팅한 뒤 뒤에 붙는 명령어(expo start, expo run:android, eas build 등)를 그대로
// 실행해준다. USB 연결/와이파이 상태와 무관하게 항상 같은 값이 들어가는 게 핵심 — 실행할 때마다
// 값을 직접 넘기다가 잘못된 값(localhost, 오래된 LAN IP 등)이 들어가 로컬 서버 연동이 조용히
// 깨지는 사고(2026-09-02)를 막기 위함.
// 사용법: node scripts/with-local-tunnel.js expo start
//        node scripts/with-local-tunnel.js expo run:android
//        node scripts/with-local-tunnel.js eas build --profile preview
// (docs/local-vs-ec2-server.md 참고)

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const configPath = path.join(os.homedir(), '.cloudflared', 'config.yml');

if (!fs.existsSync(configPath)) {
  console.error(`cloudflared 설정 파일을 찾을 수 없습니다: ${configPath}`);
  process.exit(1);
}

const config = fs.readFileSync(configPath, 'utf-8');
// 이 터널은 로컬 스프링 서버 하나만 겨냥하는 개인 설정이라 ingress의 첫 hostname만 쓰면 충분함
// — config.yml이 이 저장소 밖(홈 디렉토리)의 개인 파일이라 굳이 YAML 파서를 새로 추가하지 않는다.
const match = config.match(/hostname:\s*(\S+)/);
if (!match) {
  console.error(`config.yml에서 hostname을 찾을 수 없습니다: ${configPath}`);
  process.exit(1);
}

const baseUrl = `https://${match[1]}`;
const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.error('사용법: node scripts/with-local-tunnel.js <명령어...>');
  process.exit(1);
}

console.log('='.repeat(60));
console.log(`EXPO_PUBLIC_API_BASE_URL: ${baseUrl}`);
console.log(`실행: ${command} ${args.join(' ')}`);
console.log('='.repeat(60));

const result = spawnSync(command, args, {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, EXPO_PUBLIC_API_BASE_URL: baseUrl },
});

process.exit(result.status ?? 1);
