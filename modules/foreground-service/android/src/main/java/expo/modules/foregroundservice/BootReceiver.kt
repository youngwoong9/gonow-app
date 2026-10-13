package expo.modules.foregroundservice

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import com.facebook.react.HeadlessJsTaskService

// 재부팅은 FGS뿐 아니라 등록된 지오펜스/위치 구독까지 전부 초기화시킨다(Android 공식 동작).
// 이 리시버가 하는 일 두 가지:
// 1) FGS 알림을 기본 문구로 즉시 복구(네이티브 단독으로 가능, 5초 제약 안에 빠르게 끝남)
// 2) Headless JS(GonowBootTaskService)를 깨워서 지오펜스 4종 재등록 + GPS 동기화 + FGS 문구를
//    실제 상태 기준으로 갱신 — 이건 JS 쪽 영속 상태(AsyncStorage)가 있어야만 가능해서
//    네이티브 단독으로는 못 하고 JS 엔진을 반드시 띄워야 한다.
// 로그 태그는 일부러 "GonowBootReceiver"로 둔다 — 삼성 등 일부 OEM이 시스템 자체 컴포넌트에
// "BootReceiver"라는 동일한 태그를 이미 쓰고 있어서(logcat에서 실제로 섞여 보임 확인됨),
// 구분하기 위함.
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED) return

    val prefs = context.getSharedPreferences(ForegroundAlarmService.PREFS_NAME, Context.MODE_PRIVATE)
    val wasActive = prefs.getBoolean(ForegroundAlarmService.PREF_KEY_ACTIVE, false)
    Log.d(TAG, "onReceive — BOOT_COMPLETED 수신, wasActive:$wasActive")
    if (!wasActive) return

    val serviceIntent = Intent(context, ForegroundAlarmService::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.startForegroundService(serviceIntent)
    } else {
      context.startService(serviceIntent)
    }

    val taskIntent = Intent(context, GonowBootTaskService::class.java)
    HeadlessJsTaskService.acquireWakeLockNow(context)
    context.startService(taskIntent)
    Log.d(TAG, "onReceive — GonowBootTaskService 시작 요청")
  }

  companion object {
    private const val TAG = "GonowBootReceiver"
  }
}
