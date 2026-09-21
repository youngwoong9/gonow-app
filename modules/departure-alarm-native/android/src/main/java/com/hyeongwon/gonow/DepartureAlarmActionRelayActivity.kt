package com.hyeongwon.gonow

// 이 파일이 앱 패키지를 유지한 채 이 Expo 모듈 소스셋에 있는 이유는
// DepartureAlarmActivity.kt 상단 주석 참고.
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.departurealarmnative.KEY_FULLSCREEN_SHOWING
import expo.modules.departurealarmnative.PREFS_NAME

// 알림 패널의 [닫기] 액션 전용 투명 릴레이 — notifee 액션의 pressAction.launchActivity가 이
// Activity를 직접 겨냥한다(notifications.ts 참고). JS(notifee의 헤드리스 onBackgroundEvent)를
// 전혀 거치지 않는다.
// - DepartureAlarmActivity(풀스크린)가 이미 떠 있는 상태라면: 사용자 눈앞에 있는 그 화면을
//   직접 닫은 게 아니라 상단바만 건드린 것이므로(실수로 스와이프한 경우와 구분 불가) 아무
//   것도 하지 않는다 — 소리/화면 전부 그대로 유지한다. 풀스크린 자신의 버튼을 눌러야만
//   실제로 종료된다(2026-09-21, 사용자 요청).
// - 풀스크린이 없는 상태(화면 켜짐, 상단바 배너/알림 패널만 떠 있던 상황)라면 알림 패널이
//   유일한 정지 수단이므로 실제로 소리를 끄고 알림도 지운다.
class DepartureAlarmActionRelayActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (prefs.getBoolean(KEY_FULLSCREEN_SHOWING, false)) {
      android.util.Log.i("DepartureAlarmActionRelay", "풀스크린 떠 있음 — 무시")
    } else {
      android.util.Log.i("DepartureAlarmActionRelay", "풀스크린 없음 — 소리/알림 정지")
      stopService(Intent(this, DepartureAlarmSoundService::class.java))
      cancelSecondAlarmNotifications(this)
    }
    finish()
  }
}
