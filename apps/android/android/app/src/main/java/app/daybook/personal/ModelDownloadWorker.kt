package app.daybook.personal

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * WorkManager foreground downloader for optional on-device models.
 * Supports Wi-Fi-only constraint, HTTP Range resume, pause/cancel, free-space
 * checks, and exact size + SHA-256 verification before installing.
 * Deletes partial files on mismatch or cancel.
 */
class ModelDownloadWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val context = applicationContext
        val spec = ModelStore.readSpec(
            runCatching { JSONObject(inputData.getString(KEY_SPEC) ?: "") }.getOrNull(),
        ) ?: return@withContext Result.failure()
        val wifiOnly = inputData.getBoolean(KEY_WIFI_ONLY, true)
        val part = ModelStore.partFile(context, spec.fileName)
        ensureChannel(context)
        if (part.length() > spec.sizeBytes) part.delete()
        var downloaded = part.length()

        fun save(phase: String, code: String? = null, message: String? = null) =
            ModelStore.saveTransfer(context, phase, spec, downloaded, wifiOnly, code, message)

        if (!ModelStore.hasEnoughSpace(context, spec.sizeBytes, downloaded)) {
            save("error", "no_space", "Not enough free storage on this phone.")
            return@withContext Result.failure()
        }
        var connection: HttpURLConnection? = null
        try {
            showProgress(spec, downloaded, "Downloading…")
            save("downloading")
            if (downloaded < spec.sizeBytes) {
                connection = openWithRedirects(spec.url, downloaded)
                val code = connection.responseCode
                val append = when (code) {
                    HttpURLConnection.HTTP_PARTIAL -> true
                    HttpURLConnection.HTTP_OK -> {
                        downloaded = 0L
                        false
                    }
                    else -> {
                        connection.disconnect()
                        // The file is gone or refused: trying again would not help.
                        if (code in 400..499 && code != 408 && code != 429) {
                            save("error", "network_error", "The model could not be downloaded (HTTP $code).")
                            return@withContext Result.failure()
                        }
                        throw IOException("The download server answered HTTP $code.")
                    }
                }
                val buffer = ByteArray(256 * 1024)
                var shownAt = 0L
                connection.inputStream.use { input ->
                    FileOutputStream(part, append).use { output ->
                        while (true) {
                            ensureActive()
                            val read = input.read(buffer)
                            if (read <= 0) break
                            output.write(buffer, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - shownAt >= 700L) {
                                shownAt = now
                                save("downloading")
                                showProgress(spec, downloaded, "Downloading…")
                            }
                        }
                    }
                }
                if (downloaded < spec.sizeBytes) throw IOException("The connection ended early.")
            }

            showProgress(spec, spec.sizeBytes, "Checking the file…")
            save("verifying")
            val wrong = ModelStore.verifyFile(part, spec)
            ensureActive()
            if (wrong != null) {
                part.delete()
                downloaded = 0L
                save("error", wrong, "The downloaded file was damaged and has been deleted. Try again.")
                return@withContext Result.failure()
            }
            ModelStore.install(context, part, spec.fileName, spec.id, spec.name, spec.licence, verified = true)
            Result.success()
        } catch (ex: CancellationException) {
            // Paused or cancelled by the user; otherwise Android stopped it, for
            // example because Wi-Fi went away, and starts it again by itself.
            when (ModelStore.getStopReason(context)) {
                "cancel" -> {
                    part.delete()
                    ModelStore.clearTransfer(context)
                }
                "pause" -> save("paused")
                else -> save("downloading")
            }
            throw ex
        } catch (ex: IOException) {
            // A short break in the connection: carry on from the same place.
            if (runAttemptCount < MAX_RETRIES) {
                save("downloading")
                Result.retry()
            } else {
                save("error", "network_error", "The connection kept failing. Download again to carry on from here.")
                Result.failure()
            }
        } catch (ex: Exception) {
            save("error", "network_error", ex.message ?: "The download failed. Try again.")
            Result.failure()
        } finally {
            connection?.disconnect()
        }
    }

    /** Android may refuse the progress notice in the background; the download goes on. */
    private suspend fun showProgress(spec: ModelStore.Spec, bytes: Long, text: String) {
        try {
            setForeground(createForegroundInfo(spec.name, bytes, spec.sizeBytes, text))
        } catch (ex: CancellationException) {
            throw ex
        } catch (_: Exception) {
        }
    }

    private fun openWithRedirects(initialUrl: String, rangeStart: Long): HttpURLConnection {
        var currentUrl = initialUrl
        for (hop in 0 until ModelStore.MAX_REDIRECTS) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20_000
                readTimeout = 30_000
                requestMethod = "GET"
                if (rangeStart > 0L) {
                    setRequestProperty("Range", "bytes=$rangeStart-")
                }
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) {
                    throw IOException("Redirect location was empty.")
                }
                currentUrl = URL(URL(currentUrl), location).toString()
                if (!currentUrl.startsWith("https://")) throw IOException("The download was sent to an unsafe address.")
                continue
            }
            return conn
        }
        throw IOException("Too many redirects while downloading the model.")
    }

    private fun createForegroundInfo(
        modelName: String,
        downloaded: Long,
        total: Long,
        statusText: String,
    ): ForegroundInfo {
        val percent = if (total > 0L) ((downloaded * 100L) / total).toInt().coerceIn(0, 100) else 0
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("Daybook AI: $modelName")
            .setContentText("$statusText ($percent%)")
            .setProgress(100, percent, total <= 0L)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            ForegroundInfo(NOTIFICATION_ID, notification)
        }
    }

    companion object {
        const val UNIQUE_WORK_NAME = "daybook_ai_model_download"
        const val CHANNEL_ID = "daybook_ai_download"
        const val NOTIFICATION_ID = 910_017
        private const val KEY_SPEC = "spec"
        private const val MAX_RETRIES = 8
        const val KEY_WIFI_ONLY = "wifi_only"

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "Daybook on-device AI download",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "Shows progress while downloading the optional phone AI model"
                }
                context.getSystemService(NotificationManager::class.java)
                    ?.createNotificationChannel(channel)
            }
        }

        fun enqueue(context: Context, spec: ModelStore.Spec, wifiOnly: Boolean) {
            ModelStore.setStopReason(context, null)
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(
                    if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED,
                )
                .build()
            val data: Data = workDataOf(
                KEY_SPEC to spec.toJson().toString(),
                KEY_WIFI_ONLY to wifiOnly,
            )
            val request = OneTimeWorkRequestBuilder<ModelDownloadWorker>()
                .setConstraints(constraints)
                .setInputData(data)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_WORK_NAME,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        fun pause(context: Context) {
            ModelStore.setStopReason(context, "pause")
            WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)
        }

        fun cancel(context: Context) {
            ModelStore.setStopReason(context, "cancel")
            WorkManager.getInstance(context).cancelUniqueWork(UNIQUE_WORK_NAME)
            ModelStore.deletePartialFiles(context)
            ModelStore.clearTransfer(context)
        }
    }
}
