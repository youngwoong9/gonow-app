const { lightColors } = require('./src/config/theme.js');

// className(bg-primary 등)이 쓸 색상 "이름"만 여기서 정의 — 실제 값은 CSS 변수(var(--primary))를
// 가리키게 해서, global.css의 :root/.dark:root 블록(scripts/generate-theme-css.js로 theme.js에서
// 자동 생성)이 실제 라이트/다크 값을 공급한다. 키 목록은 lightColors에서 그대로 뽑아 와 수동
// 나열하지 않는다 — theme.js에 키가 추가/삭제되면 자동으로 따라감.
const cssVarColors = Object.fromEntries(
  Object.keys(lightColors).map((key) => [key, `var(--${key})`])
);

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,jsx,ts,tsx}',
    './src/**/*.{js,jsx,ts,tsx}',
    './components/**/*.{js,jsx,ts,tsx}',
    './modules/**/*.{js,jsx,ts,tsx}',
  ],
  // 'class' — OS 설정이 아니라 colorScheme.set()(nativewind)으로 수동 전환하기 위해 필수.
  // 'media'(기본값)로는 Appearance.setColorScheme()을 호출해도 무시된다.
  darkMode: 'class',
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: cssVarColors,
    },
  },
  plugins: [],
};
