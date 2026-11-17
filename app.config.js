module.exports = {
  expo: {
    name: "gonow",
    slug: "gonow",
    version: "1.0.0",
    orientation: "portrait",
    icon: "./assets/images/gonow_logo.png",
    scheme: "gonow",
    splash: {
      image: "./assets/images/gonow_logo.png",
      resizeMode: "contain",
      backgroundColor: "#ffffff",
      dark: {
        image: "./assets/images/gonow_logo.png",
        resizeMode: "contain",
        backgroundColor: "#000000"
      }
    },
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      infoPlist: {
        NSUserNotificationsUsageDescription: "GoNow 알람을 받기 위해 알림 권한이 필요합니다.",
        NSLocationWhenInUseUsageDescription: "위치 정보를 사용해 출발 시간을 알려드려요.",
        NSLocationAlwaysAndWhenInUseUsageDescription: "백그라운드에서도 위치 정보를 사용해 출발 시간을 알려드려요.",
        NSLocationAlwaysUsageDescription: "백그라운드에서도 위치 정보를 사용해 출발 시간을 알려드려요.",
        UIBackgroundModes: ["location", "fetch", "remote-notification"]
      }
    },
    android: {
      package: "com.hyeongwon.gonow",
      googleServicesFile: "./google-services.json",
      adaptiveIcon: {
        backgroundColor: "#E6F4FE",
        foregroundImage: "./assets/images/gonow_logo.png",
        monochromeImage: "./assets/images/android-icon-monochrome.png"
      },
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: false,
      permissions: [
        "android.permission.RECEIVE_BOOT_COMPLETED",
        "android.permission.VIBRATE",
        "android.permission.USE_FULL_SCREEN_INTENT",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_LOCATION",
        "android.permission.ACCESS_WIFI_STATE"
      ],
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            {
              scheme: "https",
              host: "gonow-api.uk",
              pathPrefix: "/join"
            }
          ],
          category: ["BROWSABLE", "DEFAULT"]
        }
      ]
    },
    web: {
      output: "static",
      favicon: "./assets/images/favicon.png"
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      "./plugins/withNotifeeMavenRepo.js",
      "./plugins/withNaverMapMavenRepo.js",
      "./plugins/withKakaoMavenRepo.js",
      // 카카오 네이티브 앱 키는 시크릿이 아닌 공개 식별자(APK에 포함, 카카오가 패키지명+키 해시로 보호)라 직접 커밋한다.
      // 서버 application.yml의 kakao.native-app-key와 반드시 같은 값이어야 ID 토큰 aud 검증을 통과한다.
      ["@react-native-seoul/kakao-login", { kakaoAppKey: "32210107a2ce23d949bf6cfec4c77590" }],
      "./plugins/withBundleCacheInput.js",
      [
        "expo-location",
        {
          locationAlwaysAndWhenInUsePermission: "위치 정보를 사용해 출발 시간을 알려드려요.",
          locationAlwaysPermission: "백그라운드에서도 위치 정보를 사용해 출발 시간을 알려드려요.",
          isIosBackgroundLocationEnabled: true,
          isAndroidBackgroundLocationEnabled: true
        }
      ],
      [
        "expo-splash-screen",
        {
          image: "./assets/images/gonow_logo.png",
          imageWidth: 220,
          resizeMode: "contain",
          backgroundColor: "#ffffff",
          dark: {
            image: "./assets/images/gonow_logo.png",
            backgroundColor: "#000000"
          }
        }
      ],
      [
        "expo-notifications",
        {
          icon: "./assets/images/android-icon-monochrome.png",
          color: "#4CAF50",
          sounds: [
            "./assets/sounds/stage1.wav",
            "./assets/sounds/stage2.wav",
            "./assets/sounds/stage3.mp3",
            "./assets/sounds/stage4.mp3",
            "./assets/sounds/arrived.wav",
            "./assets/sounds/alarm_first.wav"
          ],
          mode: "production"
        }
      ],
      [
        "@mj-studio/react-native-naver-map",
        {
          // 위치 권한은 이미 expo-location 플러그인 + android.permissions에서 다 잡고 있어서
          // 여기서 또 추가하지 않는다(중복).
          client_id: process.env.NAVER_MAP_CLIENT_ID
        }
      ]
    ],
    experiments: {
      typedRoutes: true,
      reactCompiler: true
    },
    extra: {
      router: {},
      eas: {
        projectId: "f9e1a464-f427-4bb3-ba40-7d6e2382f3f0"
      }
    },
    owner: "gonow-team",
    runtimeVersion: {
      policy: "appVersion"
    },
    updates: {
      url: "https://u.expo.dev/f9e1a464-f427-4bb3-ba40-7d6e2382f3f0",
      requestHeaders: {
        // EXPO_PUBLIC_API_BASE_URL이 설정된(로컬 서버 겨냥) 빌드는 main과 완전히 분리된
        // local 채널만 구독한다 — eas update 배포 실수가 나도 main 채널(EC2/팀원 공유)에는
        // 물리적으로 닿지 않는다(2026-08-23 도입, 2026-10-13 채널명 preview/local-dev →
        // main/local로 정리. docs/local-vs-ec2-server.md 참고).
        "expo-channel-name": process.env.EXPO_PUBLIC_API_BASE_URL ? "local" : "main"
      },
      // local 채널도 ON_LOAD로 통일(2026-10-14) — channel 분리로 "잘못된 서버(main/EC2) 업데이트가
      // 로컬 테스트 빌드로 섞여 들어오는" 위험은 이미 막혀 있고, local 채널에 올라오는 업데이트는
      // 사실상 본인이 직접 올린 것뿐이라(개인 터널 전용 채널) "의도치 않게 바뀐다"는 우려가
      // 실익보다 재빌드 없이 OTA로 빠르게 반복 테스트하지 못하는 손해가 더 컸다.
      checkAutomatically: "ON_LOAD"
    }
  }
};
