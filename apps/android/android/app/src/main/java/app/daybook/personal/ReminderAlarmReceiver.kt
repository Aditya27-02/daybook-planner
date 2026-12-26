package app.daybook.personal

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Internal receiver triggered by AlarmManager PendingIntents for reminders. */
class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra(ReminderScheduler.EXTRA_ID, 0)
        val title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE) ?: "Daybook reminder"
        if (id <= 0) return
        when (val kind = intent.getStringExtra(ReminderScheduler.EXTRA_KIND) ?: "") {
            ReminderScheduler.KIND_LIGHTS -> LightsNotificationHelper.sendLightsOffSignal(context)
            ReminderScheduler.KIND_TRIP -> TripCheckWorker.enqueue(
                context,
                id,
                title,
                intent.getStringExtra(ReminderScheduler.EXTRA_PAYLOAD) ?: "",
            )
            else -> ReminderScheduler.showOnce(context, id, title, kind)
        }
    }
}
