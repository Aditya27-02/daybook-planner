package app.daybook.personal

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Posts a distinct Daybook notification that Samsung Modes and Routines
 * watches to run the user's SmartThings lights-off scene.
 * No SmartThings token is stored in Daybook.
 */
object LightsNotificationHelper {
    const val CHANNEL_ID = "daybook_lights_signal"
    const val NOTIFICATION_ID = 910_011
    const val DEFAULT_TITLE = "Daybook Lights Off"
    const val DEFAULT_BODY = "Good night — run lights off routine"

    private fun ensureChannel(context: Context, channelId: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                "Daybook lights routine trigger",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Distinct signal watched by Samsung Modes and Routines for SmartThings lights off"
            }
            val manager = context.getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }

    fun sendLightsOffSignal(
        context: Context,
        title: String = DEFAULT_TITLE,
        body: String = DEFAULT_BODY,
        channelId: String = CHANNEL_ID,
    ): Boolean {
        ensureChannel(context, channelId)
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(title)
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setAutoCancel(true)
            .build()
        return try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }
}
