package app.daybook.personal

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Schedules Daybook reminders with exact alarms when permitted and falls back
 * to inexact alarms (`setAndAllowWhileIdle`) when exact alarm access is denied.
 * Persists upcoming reminders in backup-excluded SharedPreferences so alarms
 * survive device reboots and permission changes.
 * Docs: https://developer.android.com/develop/background-work/services/alarms/schedule
 */
object ReminderScheduler {
    const val CHANNEL_ID = "daybook_reminders"
    const val EXTRA_ID = "reminder_id"
    const val EXTRA_TITLE = "reminder_title"
    private const val PREFS = "daybook_reminders"
    const val EXTRA_KIND = "reminder_kind"
    const val KIND_LIGHTS = "lights"
    /** Time to set off: rings with the alarm volume, so silent mode does not hide it. */
    const val KIND_LEAVE = "leave"
    /** Looks a planned train up again; shows something only when it changed. */
    const val KIND_TRIP = "trip"
    const val EXTRA_PAYLOAD = "reminder_payload"
    const val LEAVE_CHANNEL_ID = "daybook_leave_v2"
    private const val OLD_LEAVE_CHANNEL_ID = "daybook_leave"
    private const val KEY_LIST = "upcoming"
    private const val KEY_SHOWN = "shown"
    private const val DAY_MS = 86_400_000L

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Daybook reminders",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Scheduled Daybook task and reminder alerts"
            }
            val manager = context.getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
            val leave = NotificationChannel(
                LEAVE_CHANNEL_ID,
                "Time to leave",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Rings even when the phone is on silent"
                enableVibration(true)
                // Phones turn a notification's alarm sound back into an ordinary
                // one, which silent mode mutes. LeaveSoundService plays it instead.
                setSound(null, null)
            }
            manager?.createNotificationChannel(leave)
            manager?.deleteNotificationChannel(OLD_LEAVE_CHANNEL_ID)
        }
    }

    fun canScheduleExact(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        return alarmManager?.canScheduleExactAlarms() ?: false
    }

    fun openExactAlarmSettings(context: Context): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    fun schedule(
        context: Context,
        id: Int,
        title: String,
        triggerAtMs: Long,
        kind: String = "",
        payload: String = "",
    ): String {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return "inexact"
        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            putExtra(EXTRA_ID, id)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_KIND, kind)
            putExtra(EXTRA_PAYLOAD, payload)
        }
        val pending = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val safeTrigger = maxOf(System.currentTimeMillis() + 1000L, triggerAtMs)
        return if (canScheduleExact(context)) {
            alarmManager.setExactAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                safeTrigger,
                pending,
            )
            "exact"
        } else {
            alarmManager.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP,
                safeTrigger,
                pending,
            )
            "inexact"
        }
    }

    fun cancel(context: Context, id: Int) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            ?: return
        val intent = Intent(context, ReminderAlarmReceiver::class.java)
        val pending = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        if (pending != null) {
            alarmManager.cancel(pending)
        }
    }

    fun syncAll(context: Context, reminders: JSONArray): Pair<Int, String> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val prevRaw = prefs.getString(KEY_LIST, "[]") ?: "[]"
        try {
            val prev = JSONArray(prevRaw)
            for (i in 0 until prev.length()) {
                val obj = prev.optJSONObject(i) ?: continue
                cancel(context, obj.optInt("id", 0))
            }
        } catch (_: Exception) {
            // Ignore malformed prior state.
        }
        prefs.edit().putString(KEY_LIST, reminders.toString()).apply()
        val now = System.currentTimeMillis()
        var count = 0
        var mode = if (canScheduleExact(context)) "exact" else "inexact"
        for (i in 0 until reminders.length()) {
            val item = reminders.optJSONObject(i) ?: continue
            val id = item.optInt("id", 0)
            val title = item.optString("title", "Daybook reminder")
            val triggerAt = item.optLong("triggerAtMs", 0L)
            if (id <= 0 || triggerAt <= now) continue
            mode = schedule(context, id, title, triggerAt, item.optString("kind", ""), item.optString("payload", ""))
            count += 1
        }
        return count to mode
    }

    fun reschedulePersisted(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_LIST, "[]") ?: "[]"
        try {
            val list = JSONArray(raw)
            val now = System.currentTimeMillis()
            val remaining = JSONArray()
            for (i in 0 until list.length()) {
                val item: JSONObject = list.optJSONObject(i) ?: continue
                val id = item.optInt("id", 0)
                val title = item.optString("title", "Daybook reminder")
                val triggerAt = item.optLong("triggerAtMs", 0L)
                val kind = item.optString("kind", "")
                if (id <= 0) continue
                if (triggerAt <= now) {
                    // The phone was off when this was due: show it late, not never.
                    if (kind != KIND_LIGHTS && kind != KIND_TRIP && now - triggerAt < DAY_MS) {
                        showOnce(context, id, title, kind)
                    }
                    continue
                }
                schedule(context, id, title, triggerAt, kind, item.optString("payload", ""))
                remaining.put(item)
            }
            prefs.edit().putString(KEY_LIST, remaining.toString()).apply()
        } catch (_: Exception) {
            // Keep receiver safe if stored prefs cannot be parsed.
        }
    }

    /**
     * Shows a reminder unless it was already shown. The alarm and the open app
     * both report due reminders, using the same id for the same due time.
     */
    @Synchronized
    fun showOnce(context: Context, id: Int, title: String, kind: String = ""): Boolean {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val shown = try {
            JSONObject(prefs.getString(KEY_SHOWN, "{}") ?: "{}")
        } catch (_: Exception) {
            JSONObject()
        }
        if (shown.has(id.toString())) return false
        val kept = JSONObject()
        for (key in shown.keys()) {
            val at = shown.optLong(key, 0L)
            if (now - at < 60 * DAY_MS) kept.put(key, at)
        }
        kept.put(id.toString(), now)
        prefs.edit().putString(KEY_SHOWN, kept.toString()).commit()
        showNotification(context, id, title, ring = kind == KIND_LEAVE)
        return true
    }

    private fun openAppIntent(context: Context): PendingIntent = PendingIntent.getActivity(
        context,
        0,
        Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    fun showNotification(
        context: Context,
        id: Int,
        title: String,
        text: String = "Daybook reminder",
        ring: Boolean = false,
    ) {
        ensureChannel(context)
        val notification = NotificationCompat.Builder(context, if (ring) LEAVE_CHANNEL_ID else CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(openAppIntent(context))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(id, notification)
            if (ring) LeaveSoundService.play(context, id, notification)
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS denied by user.
        }
    }
}
