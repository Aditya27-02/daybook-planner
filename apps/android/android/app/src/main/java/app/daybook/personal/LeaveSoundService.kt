package app.daybook.personal

import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat

/**
 * Plays your notification sound once at alarm volume, so a reminder to leave is
 * heard on silent. It lives for a few seconds and shows only the reminder.
 * Android 17 mutes sound from the background unless a foreground service plays
 * it; exact-alarm apps may then use the alarm stream.
 * Docs: https://developer.android.com/about/versions/17/changes/bg-audio
 */
class LeaveSoundService : Service() {
    private var player: MediaPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private val stopNow = Runnable { finish() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getIntExtra(EXTRA_ID, 0) ?: 0
        val notification = intent?.let {
            IntentCompat.getParcelableExtra(it, EXTRA_NOTIFICATION, Notification::class.java)
        }
        if (id <= 0 || notification == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(
                this,
                id,
                notification,
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                } else {
                    0
                },
            )
        } catch (_: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }
        handler.removeCallbacks(stopNow)
        player?.release()
        player = null
        // A phone without a notification sound still has an alarm sound.
        if (
            start(Settings.System.DEFAULT_NOTIFICATION_URI) ||
            start(Settings.System.DEFAULT_ALARM_ALERT_URI)
        ) {
            handler.postDelayed(stopNow, MAX_MS)
        } else {
            finish()
        }
        return START_NOT_STICKY
    }

    private fun start(sound: Uri): Boolean {
        val next = MediaPlayer()
        return try {
            next.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build(),
            )
            next.setDataSource(this, sound)
            next.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK)
            next.setOnCompletionListener { finish() }
            next.prepare()
            next.start()
            player = next
            true
        } catch (_: Exception) {
            next.release()
            false
        }
    }

    /** Ends the sound but leaves the reminder on the screen. */
    private fun finish() {
        handler.removeCallbacks(stopNow)
        player?.release()
        player = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
        stopSelf()
    }

    override fun onDestroy() {
        handler.removeCallbacks(stopNow)
        player?.release()
        player = null
        super.onDestroy()
    }

    companion object {
        private const val MAX_MS = 6_000L
        private const val EXTRA_ID = "id"
        private const val EXTRA_NOTIFICATION = "notification"

        /** Turning off "Time to leave" notifications also turns off the sound. */
        fun play(context: Context, id: Int, notification: Notification) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = context.getSystemService(NotificationManager::class.java)
                    ?.getNotificationChannel(ReminderScheduler.LEAVE_CHANNEL_ID)
                if (channel?.importance == NotificationManager.IMPORTANCE_NONE) return
            }
            try {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, LeaveSoundService::class.java)
                        .putExtra(EXTRA_ID, id)
                        .putExtra(EXTRA_NOTIFICATION, notification),
                )
            } catch (_: Exception) {
                // Not allowed right now, e.g. just after a restart: the reminder still shows.
            }
        }
    }
}
