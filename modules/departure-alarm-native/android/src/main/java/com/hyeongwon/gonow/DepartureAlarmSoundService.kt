package com.hyeongwon.gonow

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
// 이 파일은 앱(com.hyeongwon.gonow) 패키지 선언을 그대로 유지한 채 물리적으로만 이 Expo
// 모듈(namespace: expo.modules.departurealarmnative) 소스셋에 위치한다(git이 앱 루트
// android/ 전체를 "생성된 폴더"로 무시해서, 직접 작성한 이 커스텀 코드가 git에 전혀 남지
// 않는 문제를 막기 위함, 2026-09-21). 그래서 R 클래스만은 같은 패키지 암묵 참조가 아니라
// 이 모듈 자체의 리소스(res/raw/alarm_second.mp3, res/drawable/notification_icon.png)를
// 명시적으로 가리켜야 한다 — 앱의 R 클래스는 모듈 컴파일 시점에 존재하지 않는다.
import expo.modules.departurealarmnative.R

// DepartureAlarmActivity.kt/DepartureAlarmNativeModule.kt와 공유 — 세 파일 중 하나만
// 바꾸면 서로 못 맞으므로 반드시 같이 수정할 것.
const val ACTION_DISMISS_DEPARTURE_ALARM = "com.hyeongwon.gonow.ACTION_DISMISS_DEPARTURE_ALARM"

// 2차 출발 알람의 소리/진동 전담 포그라운드 서비스 — 알림 표시(잠금 시 풀스크린 자동실행,
// 화면 켜짐 시 헤드업 배너, [경로 보기]/[닫기] 버튼)는 전부 notifee가 담당하고(notifications.ts
// 참고) 이 서비스는 절대 건드리지 않는다 — notifee 알림을 대신 취소·재생성하려는 시도는
// fullScreenIntent 자동실행 자체를 깨뜨리는 회귀를 냈다(2026-09-21 실기기 확인). 이 서비스는
// 오직 소리/진동만 담당한다. 안드로이드 알림 채널의 sound/loopSound(FLAG_INSISTENT)는
// "알림 패널을 열면 반복이 멈춘다"는 게 공식 동작이라(2026-09-21 실기기 확인) 실제 알람
// 수준의 "버튼 전까지 절대 안 멈추는 소리"를 만들 수 없어서 분리했다. Android 8+는
// 포그라운드 서비스에 알림이 필수라 완전히 없앨 수는 없지만, IMPORTANCE_MIN+무음으로
// 최소화해 사용자 눈에 거의 안 띄게 한다 — "진짜 2차 알림"은 notifee가 만드는 것 하나뿐이다.
class DepartureAlarmSoundService : Service() {
  private var mediaPlayer: MediaPlayer? = null
  private var vibrator: Vibrator? = null

  companion object {
    private const val CHANNEL_ID = "gonow-departure-alarm-service"
    private const val NOTIF_ID = 9001
    private val vibrationPattern = longArrayOf(0, 100, 500, 200, 500, 200, 500)
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val soundMode = intent?.getStringExtra("soundMode") ?: "sound"
    // DepartureAlarmNativeModule.kt가 startService()로 성공적으로 시작한 경우(백그라운드
    // 위치추적용 포그라운드 서비스가 이미 떠 있어 앱이 "포그라운드로 간주"되는 상황) 이
    // 플래그가 없다 — 그때는 알림 없이 조용히 소리만 재생한다. startForegroundService()로
    // 폴백된 경우(asForeground=true)에만 필수 알림을 노출한다.
    if (intent?.getBooleanExtra("asForeground", false) == true) {
      startForeground(NOTIF_ID, buildMinimalNotification())
    }
    startFeedback(soundMode)
    return START_NOT_STICKY
  }

  private fun buildMinimalNotification(): android.app.Notification {
    ensureChannel()
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("GoNow")
      .setContentText("출발 알람 재생 중")
      .setSmallIcon(R.drawable.notification_icon)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .build()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        val channel = NotificationChannel(CHANNEL_ID, "GoNow 알람 재생 서비스", NotificationManager.IMPORTANCE_MIN)
        channel.setSound(null, null)
        channel.enableVibration(false)
        manager.createNotificationChannel(channel)
      }
    }
  }

  // notifications.ts의 getDepartureSoundMode(4)가 고른 값을 그대로 받아 이 서비스가
  // 직접 재생 — notifee 알림 채널은 항상 무음이라(soundMode와 무관) 여기서만 소리가 난다.
  private fun startFeedback(soundMode: String) {
    if (soundMode == "sound") {
      try {
        mediaPlayer = MediaPlayer.create(this, R.raw.alarm_second)?.apply {
          isLooping = true
          setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_ALARM)
              .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
              .build()
          )
          start()
        }
      } catch (_: Exception) {
      }
    }
    if (soundMode == "sound" || soundMode == "vibrate") {
      vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        vibrator?.vibrate(VibrationEffect.createWaveform(vibrationPattern, 0))
      } else {
        @Suppress("DEPRECATION")
        vibrator?.vibrate(vibrationPattern, 0)
      }
    }
  }

  private fun stopFeedback() {
    mediaPlayer?.apply {
      try { stop() } catch (_: Exception) {}
      release()
    }
    mediaPlayer = null
    vibrator?.cancel()
  }

  override fun onDestroy() {
    stopFeedback()
    super.onDestroy()
  }
}
