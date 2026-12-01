package expo.modules.foregroundservice

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

// 재부팅 직후(BootReceiver)와 위치 서비스를 다시 켠 직후(ForegroundAlarmService)에 띄우는 Headless JS
// 서비스. JS 쪽 src/tasks/bootRecoveryTask.ts의 AppRegistry.registerHeadlessTask("GonowBootRecovery", ...)와
// 이름으로 짝지어진다 — 지워진 지오펜스/GPS 구독을 JS가 가진 영속 상태(AsyncStorage)로 다시 등록하는 역할은
// 네이티브 단독으로 할 수 없어서(그 상태 자체가 JS 쪽에만 있음) JS 엔진을 헤드리스로 깨운다.
class GonowBootTaskService : HeadlessJsTaskService() {
  // 베이스 시그니처(intent: Intent?, 반환 HeadlessJsTaskConfig?)와 정확히 일치해야 한다 —
  // Kotlin은 오버라이드 시 null 허용 여부까지 동일해야 함(공변/반공변 narrowing 불가).
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig {
    return HeadlessJsTaskConfig(
      "GonowBootRecovery",
      Arguments.createMap(), // data는 non-null — 넘길 값이 없어도 빈 맵을 줘야 한다
      30000, // 지오펜스 재등록 + GPS 동기화 — 넉넉히 30초
      true, // 앱 화면이 떠 있어도 실행된다(강제 종료 후 실행, 위치 다시 켜기) — false면 크래시
    )
  }

  companion object {
    fun start(context: Context) {
      HeadlessJsTaskService.acquireWakeLockNow(context)
      context.startService(Intent(context, GonowBootTaskService::class.java))
    }
  }
}
