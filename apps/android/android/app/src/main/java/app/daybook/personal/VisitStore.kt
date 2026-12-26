package app.daybook.personal

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.ExifInterface
import android.os.Build
import android.os.Environment
import android.util.Base64
import android.util.JsonReader
import android.util.JsonToken
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.Tasks
import java.io.File
import java.io.InputStream
import java.io.InputStreamReader
import java.text.SimpleDateFormat
import java.time.OffsetDateTime
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Where you usually are, so "Aldi" can mean your Aldi. Kept encrypted on this
 * phone, left out of cloud backups, and never sent anywhere from here.
 */
object VisitStore {
    private const val PREFS = "daybook_visits"
    private const val WORK = "daybook-visits"
    private const val MAX_STAYS = 2000
    private const val KEEP_MS = 400L * 86_400_000L
    private const val SAME_PLACE_METERS = 120f
    private const val SAME_STAY_MS = 50L * 60_000L

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun isOn(context: Context) = prefs(context).getBoolean("on", false)

    fun setOn(context: Context, on: Boolean) {
        prefs(context).edit().putBoolean("on", on).apply()
        val work = WorkManager.getInstance(context)
        if (on) {
            work.enqueueUniquePeriodicWork(
                WORK,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<VisitWorker>(15, TimeUnit.MINUTES).build(),
            )
        } else {
            work.cancelUniqueWork(WORK)
        }
    }

    @Synchronized
    fun read(context: Context): JSONArray {
        val iv = prefs(context).getString("iv", null) ?: return JSONArray()
        val data = prefs(context).getString("data", null) ?: return JSONArray()
        return try {
            JSONArray(
                String(
                    KeystoreHelper.decrypt(Base64.decode(iv, Base64.NO_WRAP), Base64.decode(data, Base64.NO_WRAP)),
                    Charsets.UTF_8,
                ),
            )
        } catch (_: Exception) {
            JSONArray()
        }
    }

    @Synchronized
    private fun write(context: Context, stays: JSONArray) {
        val (iv, data) = KeystoreHelper.encrypt(stays.toString().toByteArray(Charsets.UTF_8))
        prefs(context).edit()
            .putString("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString("data", Base64.encodeToString(data, Base64.NO_WRAP))
            .commit()
    }

    fun clear(context: Context) = prefs(context).edit().remove("iv").remove("data").apply()

    /** Staying in one place makes one entry longer instead of adding new ones. */
    @Synchronized
    fun add(context: Context, lat: Double, lng: Double, at: Long, paid: Boolean) {
        val stays = read(context)
        val last = stays.optJSONObject(stays.length() - 1)
        val apart = FloatArray(1)
        if (last != null) {
            android.location.Location.distanceBetween(last.getDouble("lat"), last.getDouble("lng"), lat, lng, apart)
        }
        if (last != null && apart[0] < SAME_PLACE_METERS && at - last.getLong("to") < SAME_STAY_MS) {
            last.put("to", maxOf(at, last.getLong("to")))
            if (paid) last.put("paid", at)
            write(context, stays)
            return
        }
        val kept = JSONArray()
        val from = maxOf(0, stays.length() - MAX_STAYS + 1)
        for (i in from until stays.length()) {
            val stay = stays.getJSONObject(i)
            if (at - stay.getLong("to") < KEEP_MS) kept.put(stay)
        }
        val next = JSONObject().put("lat", lat).put("lng", lng).put("from", at).put("to", at)
        if (paid) next.put("paid", at)
        write(context, kept.put(next))
    }

    private fun mayLocate(context: Context) =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
            (
                Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
                    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==
                    PackageManager.PERMISSION_GRANTED
                )

    /** Blocks for a few seconds; call it away from the main thread. */
    @SuppressLint("MissingPermission")
    fun noteNow(context: Context, paid: Boolean) {
        if (!isOn(context) || !mayLocate(context)) return
        val request = CurrentLocationRequest.Builder()
            .setPriority(if (paid) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY)
            .setMaxUpdateAgeMillis(if (paid) 60_000 else 5 * 60_000)
            .setDurationMillis(20_000)
            .build()
        val found = try {
            Tasks.await(
                LocationServices.getFusedLocationProviderClient(context).getCurrentLocation(request, null),
                25,
                TimeUnit.SECONDS,
            )
        } catch (_: Exception) {
            null
        } ?: return
        if (found.accuracy <= 150f) add(context, found.latitude, found.longitude, System.currentTimeMillis(), paid)
    }

    fun mayReadPhotoPlaces(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_MEDIA_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** Only where and when a camera photo was taken. The picture itself is not opened. */
    fun photoPlaces(sinceMs: Long, limit: Int): JSONArray {
        val out = JSONArray()
        val camera = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM), "Camera")
        val files = camera.listFiles { file ->
            file.lastModified() > sinceMs && file.extension.lowercase() in setOf("jpg", "jpeg", "heic")
        }.orEmpty().sortedByDescending { it.lastModified() }.take(limit)
        val clock = SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US)
        for (file in files) {
            try {
                val exif = ExifInterface(file.path)
                val at = FloatArray(2)
                if (!exif.getLatLong(at) || (at[0] == 0f && at[1] == 0f)) continue
                val taken = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
                    ?.let { runCatching { clock.parse(it)?.time }.getOrNull() } ?: file.lastModified()
                out.put(JSONObject().put("lat", at[0].toDouble()).put("lng", at[1].toDouble()).put("from", taken).put("to", taken))
            } catch (_: Exception) {
                // A photo that cannot be read simply does not count.
            }
        }
        return out
    }

    /** The newest Google Maps Timeline export in Downloads or Documents, if there is one. */
    fun timelineFile(): File? = listOf(Environment.DIRECTORY_DOWNLOADS, Environment.DIRECTORY_DOCUMENTS)
        .flatMap { Environment.getExternalStoragePublicDirectory(it).listFiles().orEmpty().toList() }
        .filter { it.isFile && Regex("(?i)^(?:timeline|zeitachse|location[-_ ]?history).*\\.json$").matches(it.name) }
        .maxByOrNull { it.lastModified() }

    fun readTimeline(file: File, sinceMs: Long): JSONArray = file.inputStream().use { readTimeline(it, sinceMs) }

    /** The file can be very large, so it is read piece by piece and only visits are kept. */
    fun readTimeline(input: InputStream, sinceMs: Long): JSONArray {
        val out = JSONArray()
        JsonReader(InputStreamReader(input, Charsets.UTF_8)).use { reader ->
            if (reader.peek() == JsonToken.BEGIN_ARRAY) {
                readSegments(reader, sinceMs, out)
            } else {
                reader.beginObject()
                while (reader.hasNext()) {
                    if (reader.nextName() == "semanticSegments") readSegments(reader, sinceMs, out) else reader.skipValue()
                }
            }
        }
        return out
    }

    private fun readSegments(reader: JsonReader, sinceMs: Long, out: JSONArray) {
        reader.beginArray()
        while (reader.hasNext()) {
            var from = 0L
            var to = 0L
            val found = arrayOfNulls<String>(2)
            reader.beginObject()
            while (reader.hasNext()) {
                when (reader.nextName()) {
                    "startTime" -> from = time(reader.nextString())
                    "endTime" -> to = time(reader.nextString())
                    "visit" -> readVisit(reader, found)
                    else -> reader.skipValue()
                }
            }
            reader.endObject()
            val point = found[0]?.let { Regex("-?\\d+\\.\\d+").findAll(it).map { n -> n.value.toDouble() }.toList() }
            if (point != null && point.size == 2 && to > sinceMs && from > 0 && out.length() < 20_000) {
                out.put(
                    JSONObject().put("lat", point[0]).put("lng", point[1]).put("from", from).put("to", to)
                        .put("type", found[1] ?: ""),
                )
            }
        }
        reader.endArray()
    }

    /** visit → topCandidate → placeLocation → latLng, or the iPhone form with a plain string. */
    private fun readVisit(reader: JsonReader, found: Array<String?>) {
        reader.beginObject()
        while (reader.hasNext()) {
            val name = reader.nextName()
            when {
                name == "topCandidate" || (name == "placeLocation" && reader.peek() == JsonToken.BEGIN_OBJECT) -> readVisit(reader, found)
                name == "latLng" || name == "placeLocation" -> found[0] = reader.nextString()
                name == "semanticType" -> found[1] = reader.nextString()
                else -> reader.skipValue()
            }
        }
        reader.endObject()
    }

    private fun time(value: String): Long = runCatching { OffsetDateTime.parse(value).toInstant().toEpochMilli() }.getOrDefault(0L)
}

/** Looks where the phone is about every quarter of an hour, without waking the GPS. */
class VisitWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        VisitStore.noteNow(applicationContext, paid = false)
        Result.success()
    }
}
