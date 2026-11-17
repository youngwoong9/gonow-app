const { withProjectBuildGradle } = require('@expo/config-plugins');

// @react-native-seoul/kakao-login이 의존하는 com.kakao.sdk:v2-*는 Maven Central에 없고
// 카카오 자체 Maven 저장소에서만 배포된다 — withNaverMapMavenRepo.js와 같은 이유로 루트
// build.gradle의 repositories에 등록한다.
module.exports = function withKakaoMavenRepo(config) {
  return withProjectBuildGradle(config, (config) => {
    if (config.modResults.language !== 'groovy') {
      throw new Error('withKakaoMavenRepo: build.gradle이 groovy 형식이 아닙니다.');
    }
    const repoLine = 'maven { url "https://devrepo.kakao.com/nexus/content/groups/public/" }';
    if (!config.modResults.contents.includes(repoLine)) {
      config.modResults.contents = config.modResults.contents.replace(
        /allprojects\s*{\s*repositories\s*{/,
        (match) => `${match}\n    ${repoLine}`
      );
    }
    return config;
  });
};
