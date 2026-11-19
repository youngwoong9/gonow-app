package com.hyeongwon.gonow

// 이 파일이 앱 패키지를 유지한 채 이 Expo 모듈 소스셋에 있는 이유는
// DepartureAlarmActivity.kt 상단 주석 참고.
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import expo.modules.departurealarmnative.DepartureAlarmState

// 알림 패널의 [닫기] 액션 전용 투명 릴레이 — notifee 액션의 pressAction.launchActivity가 이
// Activity를 직접 겨냥한다(notifications.ts 참고). JS(notifee의 헤드리스 onBackgroundEvent)를
// 전혀 거치지 않는다. 누른 알림의 알람 하나만 소리·알림을 정리하고, 그 알람이 풀스크린에
// 떠 있으면 풀스크린도 닫는다 — 다른 알람은 계속 울린다.
class DepartureAlarmActionRelayActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val key = alarmKeyFrom(intent)
    if (key == null) {
      // 어느 알람인지 모르면 소리가 영영 안 멈추는 것보다 전부 끄는 편이 낫다
      android.util.Log.i("DepartureAlarmActionRelay", "알람 키 없음 — 전체 정지")
      DepartureAlarmState.releaseAllSound(this)
      DepartureAlarmState.cancelSecondAlarmNotification(this, null)
      DepartureAlarmState.broadcastDismiss(this, null)
    } else {
      android.util.Log.i("DepartureAlarmActionRelay", "key:$key 소리/알림 정지")
      DepartureAlarmState.releaseSound(this, key)
      DepartureAlarmState.removePending(this, key)
      DepartureAlarmState.cancelSecondAlarmNotification(this, key)
      if (DepartureAlarmState.shownKey() == key) DepartureAlarmState.broadcastDismiss(this, key)
    }
    finish()
  }

  // notifee는 액션 버튼 Intent에 알림 원본을 "notification" 번들로 싣는다(data 값은 전부 문자열)
  private fun alarmKeyFrom(intent: Intent?): String? {
    val data = intent?.getBundleExtra("notification")?.getBundle("data") ?: return null
    val appointmentId = data.getString("appointmentId")
    if (!appointmentId.isNullOrBlank()) return "a_$appointmentId"
    val journeyId = data.getString("journeyId")
    if (!journeyId.isNullOrBlank()) return "j_$journeyId"
    // 미리듣기/테스트 2차 — notifications.ts의 PREVIEW_ALARM_KEY와 같은 값
    if (data.getString("stage") == "4") return "preview"
    return null
  }
}
