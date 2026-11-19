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
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import expo.modules.departurealarmnative.ACTION_DISMISS_DEPARTURE_ALARM
import expo.modules.departurealarmnative.DepartureAlarmState
import expo.modules.departurealarmnative.EXTRA_ALARM_KEY
import expo.modules.departurealarmnative.PendingAlarm
import expo.modules.departurealarmnative.R

// 2차 출발 알람(풀스크린) 전용 네이티브 Activity — notifee/RN을 완전히 거치지 않는다.
// notifee의 fullScreenAction이 잠금 상태에서 이 Activity를 자동으로 연다(notifications.ts의
// scheduleFutureAlarm 참고) — "화면이 켜진 잠금해제 상태에서 강제로 Activity를 여는 것"은
// AlarmManager.setAlarmClock() PendingIntent로도 시도해봤지만 Android 15가
// "pendingIntentBackgroundActivityStartMode must not be set when creating a PendingIntent"
// 예외로 차단하는 것으로 확인돼(2026-09-21) 폐기했다 — 실제 시계 알람 앱들도 결국
// fullScreenIntent를 쓰고 동일한 "잠금 상태일 때만 전체화면" 제약을 받는다.
// notifee는 fullScreenAction Intent에 어느 알림인지 싣지 않으므로, JS가 예약 시점에 알람별로
// 저장해둔 정보(DepartureAlarmState) 중 "지금 울릴 때가 된 알람"을 골라 보여준다.
// 풀스크린은 하나만 띄운다(singleTask). 이미 떠 있을 때 다른 알람이 울리면 그 알람의 준비
// 시작 시각이 더 이를 때만 화면을 바꾸고, 아니면 그 알람은 상단바 알림과 소리로만 남는다 —
// 몇 분 간격으로 울리면 나중 알람이 항상 더 늦어 보던 화면을 뺏지 않고, 로그인·부팅 직후처럼
// 한꺼번에 몰려 울리면 가장 먼저 울렸어야 할 알람이 화면에 남는다.
// 소리/진동은 이 Activity가 아니라 DepartureAlarmSoundService가 전담한다.
class DepartureAlarmActivity : android.app.Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var alarm: PendingAlarm? = null
  private var handled = false
  private lateinit var countdownText: TextView
  private lateinit var root: FrameLayout
  private lateinit var pill: TextView
  private lateinit var destinationText: TextView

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

    buildUi()
    show(DepartureAlarmState.earliestDue(this, System.currentTimeMillis()))

    val filter = IntentFilter(ACTION_DISMISS_DEPARTURE_ALARM)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      registerReceiver(dismissReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("DEPRECATION")
      registerReceiver(dismissReceiver, filter)
    }
  }

  // 풀스크린이 떠 있는 동안 다른 알람의 fullScreenIntent가 오면 singleTask라 여기로 온다
  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    val candidate = DepartureAlarmState.earliestDue(this, System.currentTimeMillis()) ?: return
    val current = alarm
    if (current == null || candidate.alarmTime < current.alarmTime) {
      android.util.Log.i("DepartureAlarmActivity", "더 이른 알람으로 교체 — ${current?.key} → ${candidate.key}")
      show(candidate)
    } else {
      android.util.Log.i("DepartureAlarmActivity", "화면 유지 — 지금 화면(${current.key})이 울린 알람 중 가장 이르다, 새 알람은 상단바·소리로만")
    }
  }

  // 이름만 줄여야 닫는 괄호가 잘리지 않는다 — TextView의 ellipsize는 문장 끝(괄호)부터 잘라낸다.
  // 한 번도 배치되지 않은 줄(처음 알람에 목적지가 없던 경우)은 폭이 0이라 배치가 끝난 뒤 다시 맞춘다.
  private fun setDestinationLine(destination: String) {
    destinationText.text = "[$destination]"
    if (destinationText.width > 0) {
      fitDestinationLine()
    } else {
      destinationText.addOnLayoutChangeListener(object : View.OnLayoutChangeListener {
        override fun onLayoutChange(v: View, l: Int, t: Int, r: Int, b: Int, ol: Int, ot: Int, or: Int, ob: Int) {
          if (r - l <= 0) return
          v.removeOnLayoutChangeListener(this)
          v.post { fitDestinationLine() }
        }
      })
    }
  }

  private fun fitDestinationLine() {
    val destination = alarm?.destination
    if (destination.isNullOrBlank()) return
    val available = destinationText.width - destinationText.paddingLeft - destinationText.paddingRight -
      destinationText.paint.measureText("[]")
    if (available <= 0) return
    val name = TextUtils.ellipsize(destination, destinationText.paint, available, TextUtils.TruncateAt.END)
    destinationText.text = "[$name]"
  }

  private fun show(next: PendingAlarm?) {
    alarm = next
    DepartureAlarmState.setShownKey(next?.key)
    android.util.Log.i("DepartureAlarmActivity", "표시 — key:${next?.key}")
    val destination = next?.destination
    destinationText.visibility = if (destination.isNullOrBlank()) View.GONE else View.VISIBLE
    if (!destination.isNullOrBlank()) setDestinationLine(destination)
    handler.removeCallbacks(tickRunnable)
    if ((next?.deadlineTime ?: 0L) > 0L) {
      handler.post(tickRunnable)
    } else {
      pill.text = ""
    }
  }

  // 같은 알람이 알림의 [경로 보기]/[닫기]로 꺼졌을 때(DepartureAlarmNativeModule.stopAlarmSound,
  // DepartureAlarmActionRelayActivity) 이 화면도 같이 닫는다 — 그쪽에서 이미 정리했으므로 다시 정리하지 않는다.
  private val dismissReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      val key = intent?.getStringExtra(EXTRA_ALARM_KEY)
      if (key != null && key != alarm?.key) return
      android.util.Log.i("DepartureAlarmActivity", "dismissReceiver 수신 — key:$key finish()")
      handled = true
      finish()
    }
  }

  // 뒤로가기 버튼/제스처 = [닫기]와 100% 동일 — "한 번 더 누르면 종료" 같은 별도 처리 없이
  // 곧바로 소리 정지 + 화면 종료(원래 있던 곳으로 복귀). 앱 전역에 predictive back(OnBackInvokedCallback)이
  // 꺼져 있어(AndroidManifest의 enableOnBackInvokedCallback="false") 이 레거시 오버라이드가 그대로 동작한다.
  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  override fun onBackPressed() {
    onClose()
  }

  private fun onViewRoute() {
    val current = alarm
    releaseShownAlarm()
    if (current != null && current.id >= 0) {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse("gonow://departure-alarm?kind=${current.kind}&id=${current.id}"))
      intent.setPackage(packageName)
      startActivity(intent)
    }
    finish()
  }

  private fun onClose() {
    releaseShownAlarm()
    finish()
  }

  // 화면에 떠 있는 알람 하나만 정리한다 — 다른 알람이 울리는 중이면 그 알람의 상단바 알림과 소리는 남는다.
  // 어느 알람인지 모르는 화면(정보 없이 뜬 경우)이면 소리가 영영 안 멈추지 않게 전부 정리한다.
  private fun releaseShownAlarm() {
    if (handled) return
    handled = true
    handler.removeCallbacks(tickRunnable)
    val key = alarm?.key
    if (key == null) {
      DepartureAlarmState.releaseAllSound(this)
      DepartureAlarmState.cancelSecondAlarmNotification(this, null)
    } else {
      DepartureAlarmState.releaseSound(this, key)
      DepartureAlarmState.removePending(this, key)
      DepartureAlarmState.cancelSecondAlarmNotification(this, key)
    }
  }

  private fun updateCountdown() {
    val deadlineTime = alarm?.deadlineTime ?: 0L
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
    } else {
      root.setBackgroundColor(Color.parseColor("#E74C3C"))
      pill.setBackgroundColor(Color.parseColor("#33FFFFFF"))
      countdownText.setTextColor(Color.WHITE)
    }
  }

  private fun buildUi() {
    root = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#E74C3C"))
    }

    val container = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(24), dp(24), dp(24), dp(24))
    }

    val badge = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      addView(ImageView(this@DepartureAlarmActivity).apply {
        setImageResource(R.drawable.gonow_logo)
        scaleType = ImageView.ScaleType.FIT_CENTER
      }, LinearLayout.LayoutParams(dp(28), dp(28)))
      addView(TextView(this@DepartureAlarmActivity).apply {
        text = "GONOW"
        setTextColor(Color.WHITE)
        alpha = 0.85f
        textSize = 18f
        setTypeface(typeface, Typeface.BOLD)
        setPadding(dp(6), 0, 0, 0)
      })
    }

    destinationText = TextView(this).apply {
      maxLines = 1
      setTextColor(Color.WHITE)
      textSize = 26f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(0, dp(12), 0, 0)
    }

    val messageText = TextView(this).apply {
      text = "이제 출발 준비하세요!"
      setTextColor(Color.WHITE)
      textSize = 26f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(0, dp(8), 0, 0)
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
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(0, dp(24), 0, 0)
      addView(pill)
    }

    // 줄마다 화면 폭을 다 쓰게 해야 글자가 길어 줄바꿈될 때도 가운데로 정렬된다
    val fullWidth = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    container.addView(badge, fullWidth)
    container.addView(destinationText, LinearLayout.LayoutParams(fullWidth))
    container.addView(messageText, LinearLayout.LayoutParams(fullWidth))
    container.addView(pillWrap, LinearLayout.LayoutParams(fullWidth))

    val viewRouteButton = Button(this).apply {
      text = "📍 경로 보기"
      setBackgroundColor(Color.parseColor("#FFCE0C"))
      setTextColor(Color.parseColor("#1A1A1A"))
      setOnClickListener { onViewRoute() }
    }
    val closeButton = Button(this).apply {
      text = "✕ 닫기"
      setBackgroundColor(Color.parseColor("#33FFFFFF"))
      setTextColor(Color.WHITE)
      setOnClickListener { onClose() }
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

  // 버튼 없이 시스템이 화면을 없앤 경우에도 소리가 남지 않게 정리한다
  override fun onDestroy() {
    // 다크모드 전환 등으로 화면이 다시 만들어지는 경우는 닫은 게 아니다 — 새 화면이 같은 알람을 다시 고른다
    if (!isChangingConfigurations) releaseShownAlarm()
    try { unregisterReceiver(dismissReceiver) } catch (_: Exception) {}
    DepartureAlarmState.clearShownKeyIf(alarm?.key)
    super.onDestroy()
  }
}
