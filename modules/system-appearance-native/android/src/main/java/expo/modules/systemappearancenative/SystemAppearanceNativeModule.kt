package expo.modules.systemappearancenative

import android.content.res.Configuration
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// RN의 Appearance.getColorScheme()은 내부적으로 AppCompatDelegate가 Activity에 적용한
// Configuration을 읽는다(react-native의 AppearanceModule.kt — Activity context 우선). 그런데
// AppCompatDelegate.setDefaultNightMode()를 호출해도 그 Activity의 Configuration이 실제로
// 갱신되기까지 안드로이드 내부적으로 ~500ms가 걸린다(실기기 로그로 확인) — 그 사이엔 RN의
// Appearance API가 전환 전 값을 그대로 돌려준다.
//
// AppCompatDelegate는 Activity 단위로만 Configuration을 오버라이드하고 Application Context는
// 건드리지 않는다(react-native PR #29106 코멘트 — "application context doesn't always reflect
// the latest scheme... AppCompatDelegate only works on the activity-level"). 그래서 Activity가
// 아니라 reactContext(Application 레벨)에서 바로 읽으면, 우리 앱이 지금 진행 중인 night mode
// 전환과 무관하게 디바이스의 실제 시스템 다크모드 설정을 항상 즉시 돌려받을 수 있다.
class SystemAppearanceNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SystemAppearanceNative")

    Function("getSystemColorScheme") {
      val context = appContext.reactContext
      val uiMode = context?.resources?.configuration?.uiMode ?: 0
      val nightFlags = uiMode and Configuration.UI_MODE_NIGHT_MASK
      if (nightFlags == Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
    }
  }
}
