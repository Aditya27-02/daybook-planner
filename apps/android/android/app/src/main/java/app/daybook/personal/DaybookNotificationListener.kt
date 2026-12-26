package app.daybook.personal

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import kotlin.concurrent.thread

/**
 * Keeps notifications from the apps you chose in Daybook until the app is
 * opened. Everything else, and anything that looks like a security code, is
 * dropped here without being stored. Nothing leaves the phone.
 */
class DaybookNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val item = sbn ?: return
        try {
            if (item.packageName == packageName || item.isOngoing) return
            if (item.packageName !in SignalStore.chosenApps(this)) return
            val note = item.notification ?: return
            if (note.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
            val extras = note.extras ?: return
            val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString().orEmpty()
            val text = (
                extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
                    ?: extras.getCharSequence(Notification.EXTRA_TEXT)
                )?.toString().orEmpty()
            if (title.isBlank() && text.isBlank()) return
            if (SignalStore.hasSecret("$title $text")) return
            SignalStore.add(this, item.packageName, title.take(200), text.take(600), item.postTime)
            // Paying tells which branch of a shop you use.
            if (AMOUNT.containsMatchIn("$title $text") && System.currentTimeMillis() - item.postTime < 60_000) {
                thread { VisitStore.noteNow(applicationContext, paid = true) }
            }
        } catch (_: Exception) {
            // A notification that cannot be read is simply left alone.
        }
    }

    companion object {
        val AMOUNT = Regex("(?:€|EUR|£|\\$|kr|₹|\\bRs\\.?|\\bINR)\\s*\\d|\\d\\s*(?:€|EUR|£|kr|₹|INR)", RegexOption.IGNORE_CASE)
    }
}
