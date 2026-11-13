#!/usr/bin/env node
// theme.js의 lightColors/darkColors를 global.css의 CSS 변수 블록(:root / .dark:root)으로
// 구워낸다. NativeWind가 className(bg-primary 등)의 라이트/다크 전환을 리렌더 없이 네이티브
// 스타일 레이어에서 처리하려면 이 값이 런타임 vars() 주입이 아니라 빌드 타임 CSS로 존재해야
// 한다 — theme.js의 색상 매핑을 바꾼 뒤에는 이 스크립트를 다시 실행할 것.
// 사용법: node scripts/generate-theme-css.js

const fs = require('fs');
const path = require('path');
const { lightColors, darkColors } = require('../src/config/theme.js');

const GLOBAL_CSS_PATH = path.join(__dirname, '..', 'global.css');
const START_MARKER = '/* === AUTO-GENERATED THEME VARS START (scripts/generate-theme-css.js — 직접 수정하지 말 것) === */';
const END_MARKER = '/* === AUTO-GENERATED THEME VARS END === */';

function buildVarBlock(selector, colors) {
  const lines = Object.entries(colors).map(([key, value]) => `  --${key}: ${value};`);
  return `${selector} {\n${lines.join('\n')}\n}`;
}

const generated = [
  START_MARKER,
  buildVarBlock(':root', lightColors),
  buildVarBlock('.dark:root', darkColors),
  END_MARKER,
].join('\n\n');

const existing = fs.readFileSync(GLOBAL_CSS_PATH, 'utf-8');
const startIdx = existing.indexOf(START_MARKER);
const endIdx = existing.indexOf(END_MARKER);

let next;
if (startIdx !== -1 && endIdx !== -1) {
  next = existing.slice(0, startIdx) + generated + existing.slice(endIdx + END_MARKER.length);
} else {
  next = `${existing.trimEnd()}\n\n${generated}\n`;
}

fs.writeFileSync(GLOBAL_CSS_PATH, next);
console.log(`[generate-theme-css] ${GLOBAL_CSS_PATH} 갱신 완료`);
