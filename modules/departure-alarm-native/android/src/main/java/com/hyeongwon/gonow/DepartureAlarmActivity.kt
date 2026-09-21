package com.hyeongwon.gonow

// 이 파일은 앱(com.hyeongwon.gonow) 패키지를 그대로 유지한 채 물리적으로만 이 Expo 모듈
// (departure-alarm-native) 소스셋 안에 있다 — git이 앱 루트 android/ 전체를 "prebuild가
// 재생성하는 폴더"로 gitignore하고 있어서, 여기 직접 작성한 커스텀 네이티브 코드가 git에
// 전혀 남지 않고 clean prebuild 시 유실되는 문제가 있었다(2026-09-21). Expo 모듈 오토링킹은
// 소스 파일의 실제 package 선언을 그대로 존중하므로, namespace(expo.modules.departurealarmnative)와
// 파일들의 package가 달라도 정상 컴파일·링크된다 — 단, R 클래스만은 예외라 이 패키지의
// 다른 파일(DepartureAlarmSoundService.kt)처럼 앱 리소스를 쓰는 코드는 모듈 자체 리소스를
// 명시적으로 import해야 한다.
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import expo.modules.departurealarmnative.KEY_FULLSCREEN_SHOWING
import expo.modules.departurealarmnative.KEY_PENDING_ALARM
import expo.modules.departurealarmnative.PREFS_NAME

// 2차 출발 알람(풀스크린) 전용 네이티브 Activity — notifee/RN을 완전히 거치지 않는다.
// notifee의 fullScreenAction이 잠금 상태에서 이 Activity를 자동으로 연다(notifications.ts의
// scheduleFutureAlarm 참고) — "화면이 켜진 잠금해제 상태에서 강제로 Activity를 여는 것"은
// AlarmManager.setAlarmClock() PendingIntent로도 시도해봤지만 Android 15가
// "pendingIntentBackgroundActivityStartMode must not be set when creating a PendingIntent"
// 예외로 차단하는 것으로 확인돼(2026-09-21) 폐기했다 — 실제 시계 알람 앱들도 결국
// fullScreenIntent를 쓰고 동일한 "잠금 상태일 때만 전체화면" 제약을 받는다. 필요한 데이터는
// notifee의 Intent를 파싱하지 않고 JS가 예약 시점에 SharedPreferences에 직접 써둔 값을
// 읽는다(DepartureAlarmNativeModule.kt 참고) — RN 초기화를 기다릴 필요가 없어 화면이 즉시 켜진다.
// 소리/진동/실제 알림은 이 Activity가 아니라 DepartureAlarmSoundService(포그라운드 서비스)가
// 전담한다 — 그 알림의 [경로 보기]/[닫기]와 이 화면의 버튼이 서로의 상태를 몰라 한쪽만
// 닫히는 동기화 문제가 있었다(2026-09-21 실기기 확인). 그래서 서비스가 dismiss될 때
// ACTION_DISMISS_DEPARTURE_ALARM 브로드캐스트를 보내고, 이 Activity는 그걸 받으면
// 자신도 즉시 finish()한다 — 반대로 이 화면의 버튼을 누르면 서비스를 직접 멈춘다.
// notifications.ts의 DEPARTURE_CHANNEL_IDS[4].silent와 반드시 동일한 문자열을 유지할 것 —
// [닫기] 버튼이 알림을 직접 취소할 때(cancelSecondAlarmNotifications) 이 채널의 알림만
// 골라내는 기준으로 쓴다.
private const val SECOND_ALARM_CHANNEL_ID = "gonow-alarm-second-silent"

// notifee가 만든 2차 알림(gonow-alarm-second-silent 채널) 자체를 JS 없이 직접 취소한다 —
// notifee는 문자열 id를 내부적으로 정수로 변환해 안드로이드 알림에 넘기는데 그 변환 규칙이
// 공개 API가 아니라 우리가 직접 계산할 수 없다. 대신 채널ID로 활성 알림을 조회하는 표준
// NotificationManager API(getActiveNotifications, API 23+)를 써서 notifee 내부 구현에
// 의존하지 않고 안전하게 대상을 찾는다. DepartureAlarmActivity와
// DepartureAlarmActionRelayActivity 양쪽에서 재사용하기 위해 top-level 함수로 둔다.
fun cancelSecondAlarmNotifications(context: Context) {
  val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
    try {
      nm.activeNotifications
        .filter { it.notification.channelId == SECOND_ALARM_CHANNEL_ID }
        .forEach { nm.cancel(it.tag, it.id) }
    } catch (e: Exception) {
      android.util.Log.i("DepartureAlarmActivity", "cancelSecondAlarmNotifications 실패: $e")
    }
  }
}

// 풀스크린이 실제로 화면에 뜬 순간, 상단바의 2차 알림에서 [경로 보기]/[닫기] 액션 버튼을
// 지워서 "여기선 할 수 있는 게 없다, 눈앞의 풀스크린을 봐라"를 시각적으로도 명확히 한다
// (2026-09-21, 사용자 요청 — 버튼이 있는데 눌러도 무시되는 것보다 애초에 안 보이는 게
// 깔끔하다는 피드백). notifee를 거치지 않고 기존 알림을 Notification.Builder.recoverBuilder로
// 복원해 actions만 비운 뒤 같은 id로 재게시한다 — 알림을 "새로 만드는" 게 아니라 이미 표시된
// 알림을 갱신하는 것이라, notifee 알림을 취소·재생성했을 때 fullScreenIntent 자동실행이
// 깨졌던 문제(이 파일 상단 주석 참고)와는 다른 상황이다. 화면이 이미 켜져 있고(풀스크린이
// 뜬 시점이므로) fullScreenIntent 재평가 조건(화면 꺼짐/잠금) 자체가 성립하지 않아 안전할
// 것으로 보이나, 실기기 검증이 필요하다.
fun stripSecondAlarmNotificationActions(context: Context) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
  val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
  try {
    nm.activeNotifications
      .filter { it.notification.channelId == SECOND_ALARM_CHANNEL_ID }
      .forEach { sbn ->
        val stripped = Notification.Builder.recoverBuilder(context, sbn.notification).build()
        stripped.actions = null
        nm.notify(sbn.tag, sbn.id, stripped)
      }
  } catch (e: Exception) {
    android.util.Log.i("DepartureAlarmActivity", "stripSecondAlarmNotificationActions 실패: $e")
  }
}

class DepartureAlarmActivity : android.app.Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var deadlineTime: Long = 0L
  private lateinit var countdownText: TextView
  private lateinit var root: FrameLayout
  private lateinit var pill: TextView

  private val tickRunnable = object : Runnable {
    override fun run() {
      updateCountdown()
      handler.postDelayed(this, 1000)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // 잠금화면이 먼저 보이고 그 뒤에야 풀스크린이 뜨는 현상(2026-09-21 실기기 확인)을
    // 막기 위해, 최신 API(O_MR1+) 메서드와 레거시 윈도우 플래그를 버전 분기 없이 동시에
    // 건다 — 두 메커니즘은 서로 배타적이지 않고, 일부 OEM(One UI 등)에서 최신 API만으로는
    // 적용이 늦거나 불완전한 경우가 있어 같이 걸어두는 쪽이 더 안정적이다. setContentView()
    // (buildUi() 안에서 호출)보다 반드시 먼저 실행돼야 한다.
    @Suppress("DEPRECATION")
    window.addFlags(
      WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
        WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
        WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD
    )
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    }
    val keyguardManager = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    keyguardManager?.requestDismissKeyguard(this, null)

    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_PENDING_ALARM, null)
    var kind = "personal"
    var id = -1
    var destination: String? = null
    if (raw != null) {
      try {
        val json = JSONObject(raw)
        kind = json.optString("kind", "personal")
        id = json.optInt("id", -1)
        deadlineTime = json.optLong("deadlineTime", 0L)
        destination = json.optString("destination").ifBlank { null }
      } catch (_: Exception) {
      }
    }

    buildUi(destination)
    if (deadlineTime > 0) {
      handler.post(tickRunnable)
    }

    val onViewRoute = {
      stopAlarm()
      if (id >= 0) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("gonow://departure-alarm?kind=$kind&id=$id"))
        intent.setPackage(packageName)
        startActivity(intent)
      }
      finish()
    }
    val onClose = {
      stopAlarm()
      finish()
    }

    viewRouteAction = onViewRoute
    closeAction = onClose

    val filter = IntentFilter(ACTION_DISMISS_DEPARTURE_ALARM)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      registerReceiver(dismissReceiver, filter)
    }
    android.util.Log.i("DepartureAlarmActivity", "dismissReceiver 등록 완료")

    // 알림 패널(닫기 버튼/스와이프)이 이 화면이 떠 있는 동안은 소리를 끄지 못하게 막는
    // 기준값 — DepartureAlarmActionRelayActivity/DepartureAlarmNativeModule.stopAlarmSound()가
    // 참고한다(2026-09-21, 사용자 요청 — 풀스크린이 눈앞에 떠 있는데 상단바를 실수로 건드려서
    // 알람이 조용히 사라지면 오히려 당황스럽다는 피드백). 이 화면 자신의 버튼만 실제로
    // 소리를 끌 수 있다.
    prefs.edit().putBoolean(KEY_FULLSCREEN_SHOWING, true).apply()
    stripSecondAlarmNotificationActions(this)
  }

  private var viewRouteAction: (() -> Unit)? = null
  private var closeAction: (() -> Unit)? = null

  // 알림([닫기] 버튼 등)에서 서비스가 dismiss됐을 때 이 화면도 같이 닫히도록 — 위 클래스
  // 주석 참고. 진단용(2026-09-21) — "닫기 눌러도 풀스크린이 안 닫힌다"는 문제 원인 확인용
  // 로그. 원인 파악 후 정리할 것.
  private val dismissReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      android.util.Log.i("DepartureAlarmActivity", "dismissReceiver 수신 — finish() 호출")
      stopAlarm()
      finish()
    }
  }

  // 뒤로가기 버튼/제스처 = [닫기]와 100% 동일 — "한 번 더 누르면 종료" 같은 별도 처리 없이
  // 곧바로 소리 정지 + 화면 종료(원래 있던 곳으로 복귀). 앱 전역에 predictive back(OnBackInvokedCallback)이
  // 꺼져 있어(AndroidManifest의 enableOnBackInvokedCallback="false") 이 레거시 오버라이드가 그대로 동작한다.
  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  override fun onBackPressed() {
    closeAction?.invoke()
  }

  private fun stopAlarm() {
    handler.removeCallbacks(tickRunnable)
    // [닫기]/뒤로가기는 JS를 거치지 않고 바로 finish()하므로, 소리 재생 서비스
    // (DepartureAlarmSoundService) 정지도 여기서 직접 호출해야 한다 — 서비스가 파괴되면
    // 그 알림(startForeground)도 시스템이 자동으로 함께 제거해준다. 이 화면 자신이 원인일
    // 때는 dismissReceiver를 다시 탈 필요가 없어 브로드캐스트는 서비스 쪽에서만 보낸다.
    stopService(Intent(this, DepartureAlarmSoundService::class.java))
    cancelSecondAlarmNotifications(this)
  }

  private fun updateCountdown() {
    val now = System.currentTimeMillis()
    val remainingSec = Math.round((deadlineTime - now) / 1000.0)
    val overdue = remainingSec < 0
    val abs = Math.abs(remainingSec)
    val formatted = "${abs / 60}분 ${abs % 60}초"
    countdownText.text = if (overdue) "출발 마감이 $formatted 지났어요!" else "출발 마감까지 $formatted 남았어요"

    if (overdue) {
      root.setBackgroundColor(Color.parseColor("#B71C1C"))
      pill.setBackgroundColor(Color.WHITE)
      countdownText.setTextColor(Color.parseColor("#B71C1C"))
    }
  }

  private fun buildUi(destination: String?) {
    root = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#E74C3C"))
    }

    val container = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(24), dp(24), dp(24), dp(24))
    }

    val badge = TextView(this).apply {
      text = "🚨 GONOW"
      setTextColor(Color.WHITE)
      alpha = 0.85f
      textSize = 18f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
    }

    val title = TextView(this).apply {
      text = if (destination.isNullOrBlank()) "이제 출발을 준비하세요!" else "[$destination] 이제 출발을 준비하세요!"
      setTextColor(Color.WHITE)
      textSize = 26f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(0, dp(12), 0, 0)
    }

    pill = TextView(this).apply {
      setTextColor(Color.WHITE)
      textSize = 18f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(dp(20), dp(10), dp(20), dp(10))
      setBackgroundColor(Color.parseColor("#33FFFFFF"))
    }
    countdownText = pill

    val pillWrap = LinearLayout(this).apply {
      setPadding(0, dp(24), 0, 0)
      addView(pill)
    }

    container.addView(badge)
    container.addView(title)
    container.addView(pillWrap)

    val viewRouteButton = Button(this).apply {
      text = "📍 경로 보기"
      setBackgroundColor(Color.parseColor("#FFCE0C"))
      setTextColor(Color.parseColor("#1A1A1A"))
      setOnClickListener { viewRouteAction?.invoke() }
    }
    val closeButton = Button(this).apply {
      text = "✕ 닫기"
      setBackgroundColor(Color.parseColor("#33FFFFFF"))
      setTextColor(Color.WHITE)
      setOnClickListener { closeAction?.invoke() }
    }

    val buttonParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      dp(56)
    ).apply { topMargin = dp(12) }

    val buttonsWrap = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      addView(viewRouteButton, buttonParams)
      addView(closeButton, buttonParams)
    }

    val outer = FrameLayout(this)
    val containerParams = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT,
      FrameLayout.LayoutParams.MATCH_PARENT
    ).apply { gravity = Gravity.CENTER }
    outer.addView(container, containerParams)

    val buttonsParams = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT,
      FrameLayout.LayoutParams.WRAP_CONTENT
    ).apply {
      gravity = Gravity.BOTTOM
      setMargins(dp(24), 0, dp(24), dp(32))
    }
    outer.addView(buttonsWrap, buttonsParams)

    root.addView(outer)
    setContentView(root)
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  override fun onDestroy() {
    stopAlarm()
    try { unregisterReceiver(dismissReceiver) } catch (_: Exception) {}
    getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit().putBoolean(KEY_FULLSCREEN_SHOWING, false).apply()
    super.onDestroy()
  }
}
