package expo.modules.appsettings

import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// 설정 화면을 gonow 패키지 URI와 함께 연다 — RN Linking.sendIntent는 Intent data를 못 넣어 전체 앱 목록이 열린다.
class AppSettingsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AppSettings")

    // highlightKey: 설정 앱이 그 줄까지 스크롤하고 반짝이게 하는 비공식 옵션(:settings:fragment_args_key).
    // 모르는 키면 설정 앱이 무시할 뿐이다. 화면을 못 열면 false — 호출부가 다른 화면으로 폴백한다.
    Function("open") { action: String, highlightKey: String? ->
      val context = appContext.reactContext
      var opened = false
      if (context != null) {
        val intent = Intent(action, Uri.parse("package:${context.packageName}"))
        // 이미 떠 있는 같은 화면이 재사용되면 스크롤·반짝임이 다시 안 일어나, 그 화면만 새로 만든다.
        // CLEAR_TASK는 설정 앱에 남은 다른 화면까지 다 지워 더 느렸다(실기기 0.3~0.5초 대 0.2초대)
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        if (highlightKey != null) {
          intent.putExtra(":settings:fragment_args_key", highlightKey)
        }
        try {
          context.startActivity(intent)
          opened = true
        } catch (e: Exception) {
          // 화면이 없는 기기(ActivityNotFoundException) 등 — 던지면 JS 버튼 처리 중 예외가 되므로 false로 폴백시킨다
          android.util.Log.i("AppSettings", "설정 화면 열기 실패 — action:$action $e")
        }
      }
      opened
    }
  }
}
