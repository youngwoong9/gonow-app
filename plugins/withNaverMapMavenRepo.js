const { withProjectBuildGradle } = require('@expo/config-plugins');

// @mj-studio/react-native-naver-map이 의존하는 com.naver.maps:map-sdk는 Google/Maven
// Central 어디에도 없고 네이버 자체 Maven 저장소에서만 배포된다(공식 가이드
// https://navermaps.github.io/android-map-sdk/guide-ko/1.html 참고). 이 저장소를 루트
// build.gradle의 repositories에 등록해줘야 Gradle이 이 의존성을 resolve할 수 있다 —
// 안 하면 "Could not find com.naver.maps:map-sdk:x.x.x" 에러로 빌드 실패
// (2026-09-23 실제로 겪음). android/는 커밋 안 하고 매번 prebuild로 재생성되는
// 프로젝트라 withNotifeeMavenRepo.js와 동일하게 config plugin으로 등록한다.
module.exports = function withNaverMapMavenRepo(config) {
  return withProjectBuildGradle(config, (config) => {
    if (config.modResults.language !== 'groovy') {
      throw new Error('withNaverMapMavenRepo: build.gradle이 groovy 형식이 아닙니다.');
    }
    const repoLine = 'maven { url "https://repository.map.naver.com/archive/maven" }';
    if (!config.modResults.contents.includes(repoLine)) {
      config.modResults.contents = config.modResults.contents.replace(
        /allprojects\s*{\s*repositories\s*{/,
        (match) => `${match}\n    ${repoLine}`
      );
    }
    return config;
  });
};
