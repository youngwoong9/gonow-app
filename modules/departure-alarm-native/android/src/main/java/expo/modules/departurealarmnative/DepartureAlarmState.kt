package expo.modules.departurealarmnative

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

// DepartureAlarmSoundService.kt/DepartureAlarmActivity.kt와 반드시 동일한 문자열을 유지할 것.
const val ACTION_DISMISS_DEPARTURE_ALARM = "com.hyeongwon.gonow.ACTION_DISMISS_DEPARTURE_ALARM"
const val EXTRA_ALARM_KEY = "alarmKey"
const val PREFS_NAME = "departure_alarm_native"
// notifications.ts의 SECOND_ALARM_CHANNEL_ID와 같은 문자열 — 2차 알림은 tag에 알람 키('j_N'|'a_N'|'preview')를 싣는다
const val SECOND_ALARM_CHANNEL_ID = "gonow-alarm-second-silent"

// 이 모듈은 app 모듈에 컴파일 타임 의존성이 없어 서비스 클래스를 전체 경로 문자열로만 가리킨다.
private const val SOUND_SERVICE = "com.hyeongwon.gonow.DepartureAlarmSoundService"
private const val KEY_PENDING_ALARMS = "pending_alarms"
// 2차 알림이 예약 시각보다 조금 일찍 발송되는 경우(실측 0.4초)도 "울릴 때가 된 알람"에 넣는다
private const val DUE_TOLERANCE_MS = 60_000L
// 취소 경로를 놓친 항목이 "울릴 때가 된 알람"으로 계속 남지 않게 하루 지난 항목은 버린다
private const val STALE_MS = 24 * 60 * 60 * 1000L

data class PendingAlarm(
  val key: String,
  val kind: String,
  val id: Int,
  val alarmTime: Long,
  val deadlineTime: Long,
  val destination: String?,
)

// 알람 여러 개가 동시에 울려도 서로 섞이지 않도록 2차 알람 상태를 알람 키별로 관리한다.
// - pending: JS가 2차 예약 시점에 쓰는 화면 표시용 정보(풀스크린이 RN 없이 바로 읽음)
// - ringing: 지금 소리를 내고 있는 알람 — 하나라도 남아 있으면 소리 서비스를 유지한다
// - shown: 지금 풀스크린에 떠 있는 알람
// 모듈·Activity·서비스가 같은 프로세스에서 쓰므로 객체 하나로 직렬화한다.
object DepartureAlarmState {
  private val ringing = mutableSetOf<String>()
  private var shown: String? = null

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun readPending(context: Context): JSONObject =
    try { JSONObject(prefs(context).getString(KEY_PENDING_ALARMS, null) ?: "{}") } catch (_: Exception) { JSONObject() }

  @Synchronized
  fun savePending(context: Context, key: String, json: String) {
    val all = readPending(context)
    all.put(key, JSONObject(json))
    prefs(context).edit().putString(KEY_PENDING_ALARMS, all.toString()).apply()
  }

  @Synchronized
  fun removePending(context: Context, key: String) {
    val all = readPending(context)
    if (!all.has(key)) return
    all.remove(key)
    prefs(context).edit().putString(KEY_PENDING_ALARMS, all.toString()).apply()
  }

  @Synchronized
  fun getPending(context: Context, key: String): PendingAlarm? {
    val json = readPending(context).optJSONObject(key) ?: return null
    return parse(key, json)
  }

  // 지금 울릴 때가 된 알람 중 준비 시작 시각이 가장 이른 것 — 여유시간이 회원 전역 값이라 이게 곧 출발 마감도 가장 급한 알람이다
  @Synchronized
  fun earliestDue(context: Context, now: Long): PendingAlarm? {
    val all = readPending(context)
    var best: PendingAlarm? = null
    var pruned = false
    for (key in all.keys().asSequence().toList()) {
      val alarm = all.optJSONObject(key)?.let { parse(key, it) }
      if (alarm == null || alarm.alarmTime < now - STALE_MS) {
        all.remove(key)
        pruned = true
        continue
      }
      if (alarm.alarmTime > now + DUE_TOLERANCE_MS) continue
      if (best == null || alarm.alarmTime < best.alarmTime) best = alarm
    }
    if (pruned) prefs(context).edit().putString(KEY_PENDING_ALARMS, all.toString()).apply()
    return best
  }

  private fun parse(key: String, json: JSONObject): PendingAlarm? {
    val alarmTime = json.optLong("alarmTime", 0L)
    if (alarmTime <= 0L) return null
    return PendingAlarm(
      key = key,
      kind = json.optString("kind", "personal"),
      id = json.optInt("id", -1),
      alarmTime = alarmTime,
      deadlineTime = json.optLong("deadlineTime", 0L),
      destination = json.optString("destination").ifBlank { null },
    )
  }

  // 메모리에만 둔다 — 화면이 떠 있던 채 프로세스가 죽으면 onDestroy 없이 값이 남아, 그 알람의 스와이프가 영영 무시될 수 있다
  @Synchronized
  fun shownKey(): String? = shown

  @Synchronized
  fun setShownKey(key: String?) {
    shown = key
  }

  // 다른 Activity가 이미 다른 키를 띄웠다면 지우지 않는다(종료 순서가 뒤바뀌는 경우)
  @Synchronized
  fun clearShownKeyIf(key: String?) {
    if (shown == key) shown = null
  }

  @Synchronized
  fun addRinging(key: String) {
    ringing.add(key)
  }

  // 이 알람의 소리를 끈다 — 다른 알람이 아직 울리는 중이면 소리 서비스는 유지된다
  @Synchronized
  fun releaseSound(context: Context, key: String) {
    ringing.remove(key)
    android.util.Log.i("DepartureAlarmState", "releaseSound — key:$key 남은:$ringing")
    if (ringing.isEmpty()) stopSoundService(context)
  }

  // 어느 알람인지 알 수 없을 때의 폴백 — 소리가 영영 안 멈추는 것보다 전부 끄는 편이 낫다
  @Synchronized
  fun releaseAllSound(context: Context) {
    android.util.Log.i("DepartureAlarmState", "releaseAllSound — 남은:$ringing")
    ringing.clear()
    stopSoundService(context)
  }

  private fun stopSoundService(context: Context) {
    context.stopService(Intent().apply { setClassName(context, SOUND_SERVICE) })
  }

  // notifee가 만든 2차 알림을 JS 없이 직접 지운다 — key가 null이면 모든 알람의 2차 알림
  fun cancelSecondAlarmNotification(context: Context, key: String?) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    try {
      nm.activeNotifications
        .filter { it.notification.channelId == SECOND_ALARM_CHANNEL_ID && (key == null || it.tag == key) }
        .forEach { nm.cancel(it.tag, it.id) }
    } catch (e: Exception) {
      android.util.Log.i("DepartureAlarmState", "cancelSecondAlarmNotification 실패 — key:$key $e")
    }
  }

  fun broadcastDismiss(context: Context, key: String?) {
    context.sendBroadcast(
      Intent(ACTION_DISMISS_DEPARTURE_ALARM).setPackage(context.packageName).putExtra(EXTRA_ALARM_KEY, key)
    )
  }
}
