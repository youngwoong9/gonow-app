const { withAppBuildGradle } = require('@expo/config-plugins');

// EXPO_PUBLIC_API_BASE_URL은 번들링 시점에 Expo CLI(export:embed)가 process.env에서 직접 읽어
// JS 번들에 인라인하는데, 그 값이 바뀌어도 어떤 파일 내용도 안 바뀐 것처럼 보여 Gradle이 캐시를
// 그대로 재사용해버린다(로컬/EC2 주소를 바꿔 재빌드해도 예전 번들이 그대로 남는 사고로 발견). 이
// 값을 번들링 태스크(createBundle*JsAndAssets)의 입력으로 등록해서, 값이 바뀔 때만 그 태스크(와
// 그 뒤를 잇는 태스크)만 다시 돌게 한다 — --rerun-tasks로 매번 전체를 강제 재실행하지 않아도 된다.
// android/는 커밋 안 하고 매번 prebuild로 재생성되는 프로젝트라 withNaverMapMavenRepo.js와
// 동일하게 config plugin으로 등록한다.
const SNIPPET = `
tasks.configureEach { task ->
    if (task.name.matches(/createBundle.*JsAndAssets/)) {
        task.inputs.property('expoPublicApiBaseUrl', providers.environmentVariable('EXPO_PUBLIC_API_BASE_URL').orElse(''))
    }
}
`;

module.exports = function withBundleCacheInput(config) {
  return withAppBuildGradle(config, (config) => {
    if (config.modResults.language !== 'groovy') {
      throw new Error('withBundleCacheInput: app/build.gradle이 groovy 형식이 아닙니다.');
    }
    if (!config.modResults.contents.includes('expoPublicApiBaseUrl')) {
      config.modResults.contents += SNIPPET;
    }
    return config;
  });
};
