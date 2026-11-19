package expo.modules.departurealarmnative

import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val SOUND_SERVICE = "com.hyeongwon.gonow.DepartureAlarmSoundService"

// 2차 출발 알람 — 예약/화면 표시(잠금 시 풀스크린 자동실행, 화면 켜짐 시 헤드업 배너)는
// 전부 notifee의 fullScreenAction이 담당한다(notifications.ts 참고). 이 모듈은 그 알림과
// 완전히 분리된 두 가지 보조 역할만 한다:
// 1) DepartureAlarmActivity.kt가 RN 없이 바로 읽을 알람별 화면 정보 저장(setPendingAlarm)
//    — RN 초기화를 기다릴 필요 없이 잠금 상태에서 화면이 즉시 켜지도록.
// 2) 소리/진동 재생 전담 DepartureAlarmSoundService 시작/정지(startAlarmSound/stopAlarmSound)
//    — 안드로이드 알림 채널의 sound/loopSound(FLAG_INSISTENT)는 "알림 패널을 열면 반복이
//    멈춘다"는 게 공식 동작이라(2026-09-21 실기기 확인) 실제 알람 수준의 "버튼 전까지
//    절대 안 멈추는 소리"를 만들 수 없어 분리했다. 이 서비스는 알림을 만들지 않는다 —
//    notifee 알림을 대신 취소·재생성하려는 시도는 fullScreenIntent 자동실행 자체를
//    깨뜨리는 회귀를 냈다(2026-09-21 실기기 확인).
// 모든 함수는 알람 키('j_N'|'a_N') 단위로 동작한다 — 한 알람을 끄면 그 알람만 꺼진다.
class DepartureAlarmNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DepartureAlarmNative")

    // ?.let { ... }(비-Unit 반환 타입으로 추론됨)는 Expo Modules Kotlin DSL의 리플렉션
    // 기반 시그니처 분석과 충돌해 런타임 오류를 낸 적이 있어(2026-09-21 실기기 확인),
    // else 없는 if문(항상 Unit)으로 작성한다.
    Function("setPendingAlarm") { key: String, json: String ->
      val context = appContext.reactContext
      if (context != null) {
        DepartureAlarmState.savePending(context, key, json)
      }
    }

    Function("clearPendingAlarm") { key: String ->
      val context = appContext.reactContext
      if (context != null) {
        DepartureAlarmState.removePending(context, key)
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
    // 이미 다른 알람이 울리는 중이면 서비스가 소리를 새로 겹쳐 틀지 않는다.
    Function("startAlarmSound") { soundMode: String, key: String ->
      val context = appContext.reactContext
      if (context != null) {
        DepartureAlarmState.addRinging(key)
        try {
          context.startService(Intent().apply {
            setClassName(context, SOUND_SERVICE)
            putExtra("soundMode", soundMode)
          })
          android.util.Log.i("DepartureAlarmNative", "startAlarmSound — key:$key startService 성공(알림 없음)")
        } catch (e: Exception) {
          android.util.Log.i("DepartureAlarmNative", "startAlarmSound — key:$key startService 실패, startForegroundService로 폴백: $e")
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

    // 이 알람(key)의 소리를 끈다. 지금 풀스크린에 그 알람이 떠 있으면:
    // - closeFullscreen=false(스와이프, 경로 재계산 등): 무시 — 상단바를 실수로 건드렸다고
    //   눈앞의 풀스크린 알람이 조용히 사라지면 오히려 당황스럽다(2026-09-21 사용자 요청).
    // - closeFullscreen=true(알림의 [경로 보기]/[닫기] 버튼): 사용자가 명시적으로 끈 것이므로
    //   풀스크린도 함께 닫는다.
    Function("stopAlarmSound") { key: String, closeFullscreen: Boolean ->
      val context = appContext.reactContext
      if (context != null) {
        val showing = DepartureAlarmState.shownKey() == key
        if (showing && !closeFullscreen) {
          android.util.Log.i("DepartureAlarmNative", "stopAlarmSound — key:$key 풀스크린 떠 있음, 무시")
        } else {
          DepartureAlarmState.releaseSound(context, key)
          if (showing) {
            android.util.Log.i("DepartureAlarmNative", "stopAlarmSound — key:$key 풀스크린 닫기 브로드캐스트 전송")
            DepartureAlarmState.broadcastDismiss(context, key)
          }
        }
      }
    }

    // 어느 알람인지 모르는 2차 알림이 지워졌을 때의 폴백 — 풀스크린이 떠 있으면 그대로 둔다
    Function("stopAllAlarmSounds") {
      val context = appContext.reactContext
      if (context != null) {
        if (DepartureAlarmState.shownKey() != null) {
          android.util.Log.i("DepartureAlarmNative", "stopAllAlarmSounds — 풀스크린 떠 있음, 무시")
        } else {
          DepartureAlarmState.releaseAllSound(context)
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
