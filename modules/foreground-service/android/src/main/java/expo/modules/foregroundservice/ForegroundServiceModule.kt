package expo.modules.foregroundservice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val TAG = "ForegroundServiceModule"

class ForegroundServiceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ForegroundService")

    Function("start") { title: String, body: String ->
      val context = appContext.reactContext ?: return@Function
      Log.d(TAG, "start() 호출")
      // 서비스의 onStartCommand는 잠시 뒤에 돌아서, 그 사이 stop()이 "이미 꺼짐"으로 무시되지 않게 즉시 반영
      ForegroundAlarmService.running = true
      context.getSharedPreferences(ForegroundAlarmService.PREFS_NAME, Context.MODE_PRIVATE)
        .edit().putBoolean(ForegroundAlarmService.PREF_KEY_ACTIVE, true).apply()
      val intent = Intent(context, ForegroundAlarmService::class.java).apply {
        putExtra(ForegroundAlarmService.EXTRA_TITLE, title)
        putExtra(ForegroundAlarmService.EXTRA_BODY, body)
      }
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (e: Exception) {
        // 시작이 거부되면(백그라운드 시작 제한 등) 켜진 것으로 남지 않게 되돌린다
        ForegroundAlarmService.running = false
        throw e
      }
    }

    Function("isRunning") {
      ForegroundAlarmService.running
    }

    Function("stop") {
      // Function("stop") { ... }는 인자 없는 오버로드(body: () -> Any?, 제네릭 아님)라서,
      // 값 없는 return@Function은 Unit으로 해석돼 Any?와 타입이 안 맞는다 — Unit을 명시.
      val context = appContext.reactContext ?: return@Function Unit
      Log.d(TAG, "stop() 호출")
      ForegroundAlarmService.running = false
      context.getSharedPreferences(ForegroundAlarmService.PREFS_NAME, Context.MODE_PRIVATE)
        .edit().putBoolean(ForegroundAlarmService.PREF_KEY_ACTIVE, false).apply()
      context.stopService(Intent(context, ForegroundAlarmService::class.java))
    }
  }
}
