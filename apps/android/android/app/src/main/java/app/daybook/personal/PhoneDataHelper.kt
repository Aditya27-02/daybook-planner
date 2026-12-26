package app.daybook.personal

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.Manifest
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.Process
import android.provider.CalendarContract
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

/** Reads what you allowed Daybook to use. Every function stays on the phone. */
object PhoneDataHelper {
    private const val PREFS = "daybook_phone"
    private const val KEY_TRACKER = "tracker_uri"
    private const val KEY_TRACKERS = "tracker_uris"
    private const val MAX_TRACKERS = 10
    private const val MAX_TRACKER_BYTES = 10 * 1024 * 1024
    private val BACKUP_NAME = Regex("^daybook-\\d{4}-\\d{2}-\\d{2}\\.backup$")

    private fun has(context: Context, permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    fun hasCalendar(context: Context) = has(context, Manifest.permission.READ_CALENDAR)

    fun hasFiles(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && Environment.isExternalStorageManager()

    fun hasNotifications(context: Context): Boolean =
        context.packageName in NotificationManagerCompat.getEnabledListenerPackages(context)

    fun hasUsage(context: Context): Boolean {
        val ops = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ops.unsafeCheckOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName,
            )
        } else {
            @Suppress("DEPRECATION")
            ops.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                context.packageName,
            )
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    fun status(context: Context): JSONObject {
        val location = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val locationOn = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            location.isLocationEnabled
        } else {
            location.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        }
        return JSONObject()
            .put("alerts", NotificationManagerCompat.from(context).areNotificationsEnabled())
            .put("exactAlarms", ReminderScheduler.canScheduleExact(context))
            .put("locationOn", locationOn)
            .put(
                "location",
                has(context, Manifest.permission.ACCESS_FINE_LOCATION) ||
                    has(context, Manifest.permission.ACCESS_COARSE_LOCATION),
            )
            .put(
                "locationAlways",
                Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
                    has(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION),
            )
            .put("battery", power.isIgnoringBatteryOptimizations(context.packageName))
            .put("calendar", hasCalendar(context))
            .put("files", hasFiles())
            .put("notifications", hasNotifications(context))
            .put("usage", hasUsage(context))
            .put("watch", has(context, "android.permission.health.READ_SLEEP"))
            .put("maker", Build.MANUFACTURER)
    }

    /** Appointments from every calendar shown in the phone's calendar app. */
    fun readCalendar(context: Context, fromMs: Long, toMs: Long): JSONArray {
        val out = JSONArray()
        if (!hasCalendar(context)) return out
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon().also {
            ContentUris.appendId(it, fromMs)
            ContentUris.appendId(it, toMs)
        }.build()
        val columns = arrayOf(
            CalendarContract.Instances.EVENT_ID,
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.EVENT_LOCATION,
            CalendarContract.Instances.AVAILABILITY,
            CalendarContract.Instances.STATUS,
            CalendarContract.Instances.SELF_ATTENDEE_STATUS,
        )
        context.contentResolver.query(
            uri,
            columns,
            "${CalendarContract.Instances.VISIBLE} = 1",
            null,
            "${CalendarContract.Instances.BEGIN} ASC",
        )?.use { rows ->
            while (rows.moveToNext() && out.length() < 500) {
                if (rows.getInt(7) == CalendarContract.Instances.STATUS_CANCELED) continue
                if (rows.getInt(8) == CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED) continue
                out.put(
                    JSONObject()
                        .put("id", rows.getLong(0).toString())
                        .put("title", rows.getString(1).orEmpty().take(200))
                        .put("begin", rows.getLong(2))
                        .put("end", rows.getLong(3))
                        .put("allDay", rows.getInt(4) == 1)
                        .put("place", rows.getString(5).orEmpty().take(200))
                        .put(
                            "free",
                            rows.getInt(6) == CalendarContract.Instances.AVAILABILITY_FREE,
                        ),
                )
            }
        }
        return out
    }

    /** Calendar files (.ics) saved to Downloads since the given moment. */
    fun readCalendarFiles(sinceMs: Long): JSONArray {
        val out = JSONArray()
        if (!hasFiles()) return out
        val folder = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        folder.listFiles { file ->
            file.isFile && file.extension.equals("ics", ignoreCase = true) &&
                file.lastModified() > sinceMs && file.length() in 1..1_000_000L
        }?.sortedBy { it.lastModified() }?.take(20)?.forEach { file ->
            // One unreadable file must not hide the others.
            val text = runCatching { file.readText(Charsets.UTF_8) }.getOrNull() ?: return@forEach
            out.put(
                JSONObject()
                    .put("name", file.name)
                    .put("modified", file.lastModified())
                    .put("text", text),
            )
        }
        return out
    }

    private fun backupFolder(context: Context): File {
        val shared = if (hasFiles()) {
            File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS),
                "Daybook",
            )
        } else {
            null
        }
        if (shared != null && (shared.isDirectory || shared.mkdirs())) return shared
        return File(context.getExternalFilesDir(null) ?: context.filesDir, "backups")
            .apply { mkdirs() }
    }

    /** Writes to a temporary file first, so a full phone never leaves half a backup. */
    fun saveBackup(context: Context, name: String, content: String): JSONObject {
        require(BACKUP_NAME.matches(name)) { "Unexpected backup name." }
        val folder = backupFolder(context)
        val part = File(folder, "$name.part")
        part.writeText(content, Charsets.UTF_8)
        val target = File(folder, name)
        if (target.exists()) target.delete()
        check(part.renameTo(target)) { "Could not finish the backup file." }
        folder.listFiles { file -> BACKUP_NAME.matches(file.name) }
            ?.sortedByDescending { it.name }?.drop(7)?.forEach { it.delete() }
        return JSONObject()
            .put("saved", true)
            .put("bytes", target.length())
            .put("shared", hasFiles())
    }

    fun listBackups(context: Context): JSONArray {
        val out = JSONArray()
        backupFolder(context).listFiles { file -> BACKUP_NAME.matches(file.name) }
            ?.sortedByDescending { it.name }
            ?.forEach { out.put(JSONObject().put("name", it.name).put("bytes", it.length())) }
        return out
    }

    fun readBackup(context: Context, name: String): String {
        require(BACKUP_NAME.matches(name)) { "Unexpected backup name." }
        return File(backupFolder(context), name).readText(Charsets.UTF_8)
    }

    /** The longest quiet stretch of each night, for days without watch data. */
    fun readNights(context: Context, days: Int): JSONArray {
        val out = JSONArray()
        if (!hasUsage(context)) return out
        val manager = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        for (back in 0 until days.coerceIn(1, 14)) {
            val morning = today.minusDays(back.toLong())
            val from = morning.minusDays(1).atTime(LocalTime.of(20, 0)).atZone(zone)
                .toInstant().toEpochMilli()
            val to = minOf(
                morning.atTime(LocalTime.of(14, 0)).atZone(zone).toInstant().toEpochMilli(),
                System.currentTimeMillis(),
            )
            if (to <= from) continue
            val events = manager.queryEvents(from, to) ?: continue
            val event = UsageEvents.Event()
            var offAt = 0L
            var bed = 0L
            var wake = 0L
            while (events.hasNextEvent()) {
                events.getNextEvent(event)
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) continue
                when (event.eventType) {
                    UsageEvents.Event.SCREEN_NON_INTERACTIVE -> offAt = event.timeStamp
                    // A notification can light the screen; unlocking means awake.
                    UsageEvents.Event.KEYGUARD_HIDDEN -> {
                        if (offAt > 0 && event.timeStamp - offAt > wake - bed) {
                            bed = offAt
                            wake = event.timeStamp
                        }
                        offAt = 0L
                    }
                }
            }
            val hours = (wake - bed) / 3_600_000.0
            if (hours in 3.0..14.0) {
                out.put(
                    JSONObject()
                        .put("date", morning.toString())
                        .put("bed", Instant.ofEpochMilli(bed).toString())
                        .put("wake", Instant.ofEpochMilli(wake).toString()),
                )
            }
        }
        return out
    }

    fun launcherApps(context: Context): JSONArray {
        val manager = context.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val out = JSONArray()
        manager.queryIntentActivities(intent, 0)
            .map { it.activityInfo.packageName to it.loadLabel(manager).toString() }
            .distinctBy { it.first }
            .filter { it.first != context.packageName }
            .sortedBy { it.second.lowercase() }
            .forEach { out.put(JSONObject().put("id", it.first).put("name", it.second)) }
        return out
    }

    private fun trackers(context: Context): List<String> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_TRACKERS, null)
            ?: return listOfNotNull(prefs.getString(KEY_TRACKER, null))
        val list = JSONArray(saved)
        return (0 until list.length()).map { list.getString(it) }
    }

    private fun saveTrackers(context: Context, uris: List<String>) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_TRACKER)
            .putString(KEY_TRACKERS, JSONArray(uris).toString()).apply()
    }

    fun rememberTracker(context: Context, uri: Uri) {
        context.contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )
        saveTrackers(context, (trackers(context) + uri.toString()).distinct().takeLast(MAX_TRACKERS))
    }

    fun forgetTracker(context: Context, id: String) {
        saveTrackers(context, trackers(context) - id)
        runCatching {
            context.contentResolver.releasePersistableUriPermission(
                Uri.parse(id),
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }
    }

    /** Every linked tracker. One that cannot be opened is reported, the others still come. */
    fun readTrackers(context: Context): JSONObject {
        val files = JSONArray()
        for (saved in trackers(context)) {
            val item = JSONObject().put("id", saved).put("name", "tracker")
            try {
                readTracker(context, Uri.parse(saved), item)
            } catch (ex: Exception) {
                item.put("error", ex.message ?: "It could not be opened.")
            }
            files.put(item)
        }
        return JSONObject().put("files", files)
    }

    /** Reads one job tracker you picked. Drive hands a Google Sheet over as a PDF, which the app reads cell by cell. */
    private fun readTracker(context: Context, uri: Uri, item: JSONObject) {
        val resolver = context.contentResolver
        var name = "tracker"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) name = it.getString(0) ?: name
        }
        item.put("name", name)
        val xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        val type = resolver.getType(uri)
        val stream = if (type == xlsx || type == "text/csv" || name.endsWith(".xlsx", true) || name.endsWith(".csv", true)) {
            resolver.openInputStream(uri)
        } else {
            // A Google Sheet has no file of its own; Drive says which formats it can make.
            val offered = resolver.getStreamTypes(uri, "*/*")?.toList().orEmpty()
            val format = listOf(xlsx, "text/csv", "application/pdf").firstOrNull { it in offered }
                ?: throw IllegalStateException("Drive cannot hand this file over as a table (type $type, offers ${offered.joinToString().ifEmpty { "nothing" }}).")
            name += when (format) {
                xlsx -> ".xlsx"
                "text/csv" -> ".csv"
                else -> ".pdf"
            }
            resolver.openTypedAssetFileDescriptor(uri, format, null)?.createInputStream()
        } ?: throw IllegalStateException("The tracker could not be opened.")
        val bytes = stream.use { input ->
            val buffer = java.io.ByteArrayOutputStream()
            val chunk = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(chunk)
                if (n < 0) break
                buffer.write(chunk, 0, n)
                check(buffer.size() <= MAX_TRACKER_BYTES) { "The tracker is larger than 10 MB." }
            }
            buffer.toByteArray()
        }
        item.put("name", name)
            .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    fun listenerComponent(context: Context) =
        ComponentName(context, DaybookNotificationListener::class.java)
}
