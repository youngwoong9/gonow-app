package expo.modules.departurealarmnative

import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// DepartureAlarmSoundService.kt/DepartureAlarmActivity.kt와 공유하는 SharedPreferences
// 이름/키 — 세 파일 중 하나만 바꾸면 서로 못 읽으므로 반드시 같이 수정할 것.
const val PREFS_NAME = "departure_alarm_native"
const val KEY_PENDING_ALARM = "pending_alarm"
// DepartureAlarmActivity(풀스크린)가 지금 화면에 떠 있는지 — onCreate/onDestroy에서 기록.
// 풀스크린이 떠 있는 동안은 알림 패널 쪽(닫기 버튼/스와이프) 조작으로 소리를 끄면 안 된다는
// 요구사항(2026-09-21, 사용자 요청 — "실수로 상단바를 건드렸다고 눈앞의 풀스크린 알람이
// 갑자기 사라지면 오히려 당황스럽다") 때문에, 이 값이 true인 동안은 stopAlarmSound() 호출을
// 전부 무시한다 — 오직 풀스크린 자신의 버튼(DepartureAlarmActivity.stopAlarm() 직접 호출)만
// 실제로 소리를 끌 수 있다.
const val KEY_FULLSCREEN_SHOWING = "fullscreen_showing"

// 이 모듈은 app 모듈(com.hyeongwon.gonow)에 대한 컴파일 타임 의존성이 없는 별도 Gradle
// 모듈이라, 클래스를 직접 import하지 못하고 전체 경로 문자열로만 가리킨다.
private const val SOUND_SERVICE = "com.hyeongwon.gonow.DepartureAlarmSoundService"
// DepartureAlarmSoundService.kt/DepartureAlarmActivity.kt와 반드시 동일한 문자열을 유지할 것.
private const val ACTION_DISMISS = "com.hyeongwon.gonow.ACTION_DISMISS_DEPARTURE_ALARM"

// 2차 출발 알람 — 예약/화면 표시(잠금 시 풀스크린 자동실행, 화면 켜짐 시 헤드업 배너)는
// 전부 notifee의 fullScreenAction이 담당한다(notifications.ts 참고). 이 모듈은 그 알림과
// 완전히 분리된 두 가지 보조 역할만 한다:
// 1) DepartureAlarmActivity.kt가 SharedPreferences에서 직접 읽을 데이터 저장(setPendingAlarm)
//    — RN 초기화를 기다릴 필요 없이 잠금 상태에서 화면이 즉시 켜지도록.
// 2) 소리/진동 재생 전담 DepartureAlarmSoundService 시작/정지(startAlarmSound/stopAlarmSound)
//    — 안드로이드 알림 채널의 sound/loopSound(FLAG_INSISTENT)는 "알림 패널을 열면 반복이
//    멈춘다"는 게 공식 동작이라(2026-09-21 실기기 확인) 실제 알람 수준의 "버튼 전까지
//    절대 안 멈추는 소리"를 만들 수 없어 분리했다. 이 서비스는 알림을 만들지 않는다 —
//    notifee 알림을 대신 취소·재생성하려는 시도는 fullScreenIntent 자동실행 자체를
//    깨뜨리는 회귀를 냈다(2026-09-21 실기기 확인).
class DepartureAlarmNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DepartureAlarmNative")

    // ?.let { ... }(비-Unit 반환 타입으로 추론됨)는 Expo Modules Kotlin DSL의 리플렉션
    // 기반 시그니처 분석과 충돌해 런타임 오류를 낸 적이 있어(2026-09-21 실기기 확인),
    // else 없는 if문(항상 Unit)으로 작성한다.
    Function("setPendingAlarm") { json: String ->
      val context = appContext.reactContext
      if (context != null) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
          .edit().putString(KEY_PENDING_ALARM, json).apply()
      }
    }

    // notifee의 EventType.DELIVERED(2차 알림이 실제로 발송된 시점, notifications.ts 참고)
    // 시점에 호출된다 — 잠금/화면 켜짐 상태와 무관하게 항상 이 시점에 소리가 시작돼야 한다.
    // startService()를 먼저 시도한다 — 2차 알람이 울리는 시점엔 백그라운드 위치추적용
    // 포그라운드 서비스가 이미 떠 있어 앱이 "포그라운드로 간주"되는 경우가 대부분이라,
    // 이 경우 일반 서비스로도 알림 없이(startForeground 없이) 안전하게 시작할 수 있다
    // (2026-09-21, 사용자 요청 — "출발 알람 재생 중" 같은 불필요한 알림을 없애기 위함).
    // Android 8+는 앱이 완전한 백그라운드 상태에서 이 호출을 하면 예외를 던지므로, 실패
    // 시에만 startForegroundService()로 폴백해 알림 노출을 감수하고 소리 재생을 보장한다.
    Function("startAlarmSound") { soundMode: String ->
      val context = appContext.reactContext
      if (context != null) {
        try {
          context.startService(Intent().apply {
            setClassName(context, SOUND_SERVICE)
            putExtra("soundMode", soundMode)
          })
          android.util.Log.i("DepartureAlarmNative", "startAlarmSound — startService 성공(알림 없음)")
        } catch (e: Exception) {
          android.util.Log.i("DepartureAlarmNative", "startAlarmSound — startService 실패, startForegroundService로 폴백: $e")
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(Intent().apply {
              setClassName(context, SOUND_SERVICE)
              putExtra("soundMode", soundMode)
              putExtra("asForeground", true)
            })
          } else {
            context.startService(Intent().apply {
              setClassName(context, SOUND_SERVICE)
              putExtra("soundMode", soundMode)
            })
          }
        }
      }
    }

    // [경로 보기]/[닫기] 등 JS 이벤트를 실제로 거치는 종료 경로 — 서비스 정지와 함께
    // DepartureAlarmActivity(잠금 상태에서 떠 있을 수 있음)도 같이 닫히도록 브로드캐스트를
    // 보낸다(DepartureAlarmSoundService.kt의 dismiss()와 동일한 이유).
    // JS 쪽 호출자(2차 알림 DISMISSED 핸들러 등)는 "지금 풀스크린이 떠 있는지" 알 수 없어서
    // 무조건 호출해도 되도록, 그 판단 자체를 여기 네이티브 쪽에 집중시킨다 — 풀스크린이
    // 떠 있는 동안은 no-op. 풀스크린 자신의 [닫기] 버튼(DepartureAlarmActivity.stopAlarm())은
    // 이 함수를 거치지 않고 서비스를 직접 멈추므로 이 가드의 영향을 받지 않는다.
    Function("stopAlarmSound") {
      val context = appContext.reactContext
      if (context != null) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (prefs.getBoolean(KEY_FULLSCREEN_SHOWING, false)) {
          android.util.Log.i("DepartureAlarmNative", "stopAlarmSound — 풀스크린 떠 있음, 무시")
        } else {
          context.stopService(Intent().apply { setClassName(context, SOUND_SERVICE) })
          android.util.Log.i("DepartureAlarmNative", "stopAlarmSound — dismiss 브로드캐스트 전송")
          context.sendBroadcast(Intent(ACTION_DISMISS).setPackage(context.packageName))
        }
      }
    }

    // 알림 패널의 [닫기]/[경로 보기] 버튼은 notifee의 액션 처리 메커니즘 자체가
    // launchActivity 설정과 무관하게 항상 MainActivity를 태스크에 띄우는 부작용이 있다
    // (2026-09-21 실기기 로그로 확인 — 이 세션에서 반복 재현됨). "닫기"인데도 유저가
    // 원래 보던 다른 화면(유튜브 등) 대신 GoNow가 튀어나오는 문제를 예전엔
    // BackHandler.exitApp()으로 "해결"했지만, 이게 프로세스 전체를 죽여서 같은 프로세스의
    // 백그라운드 GPS 추적 서비스까지 함께 죽이고 재시작 사이클을 유발하는 훨씬 심각한
    // 부작용이 있었다(2026-09-21 확인, exitApp() 제거). moveTaskToBack은 프로세스를 죽이지
    // 않고 그냥 이 태스크를 뒤로 보내 원래 화면이 다시 보이게 하는 안전한 대안이다 — 헤드리스
    // 경로(RN이 실제로 foreground가 아니었던 경우)에서만 호출해야 한다(notifications.ts 참고).
    Function("moveMainActivityToBack") {
      val activity = appContext.currentActivity
      if (activity != null) {
        android.util.Log.i("DepartureAlarmNative", "moveMainActivityToBack 호출")
        activity.moveTaskToBack(true)
      }
    }
  }
}
