package expo.modules.fullscreenintent

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FullScreenIntentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FullScreenIntent")

    Function("isGranted") {
      // canUseFullScreenIntent()는 Android 14(API 34, UPSIDE_DOWN_CAKE)에 새로 생긴
      // 사용자 허용 전제 권한이다 — 그 미만 버전엔 이 제약 자체가 없어(매니페스트 선언만으로
      // 자동 승인) 항상 true.
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return@Function true

      val context = appContext.reactContext ?: return@Function false
      val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return@Function false
      notificationManager.canUseFullScreenIntent()
    }
  }
}
