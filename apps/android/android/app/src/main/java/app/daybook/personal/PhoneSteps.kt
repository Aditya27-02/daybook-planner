package app.daybook.personal

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.fitness.FitnessLocal
import com.google.android.gms.fitness.LocalRecordingClient
import com.google.android.gms.fitness.data.LocalDataType
import com.google.android.gms.fitness.result.LocalDataReadResponse
import com.google.android.gms.fitness.request.LocalDataReadRequest
import com.google.android.gms.tasks.Tasks
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/**
 * Steps counted by this phone, for days the watch sends none.
 * Google Play services counts on the device: no account, nothing leaves the phone,
 * and it goes on while Daybook is closed.
 * https://developer.android.com/health-and-fitness/recording-api
 */
object PhoneSteps {
    private const val SINCE = "since"
    private const val DISTANCE = "distance_asked"

    /** Slower than this is standing or shuffling about, not a walk. */
    private const val WALKING_STEPS_A_MINUTE = 50
    private fun prefs(context: Context) = context.getSharedPreferences("daybook_phone_steps", Context.MODE_PRIVATE)

    fun allowed(context: Context): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        context.checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

    private fun supported(context: Context): Boolean =
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_SENSOR_STEP_COUNTER) &&
            GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(
                context,
                LocalRecordingClient.LOCAL_RECORDING_CLIENT_MIN_VERSION_CODE,
            ) == ConnectionResult.SUCCESS

    /** Starts counting once. Starting again could drop what was counted, so it is not repeated. */
    fun start(context: Context) {
        if (!allowed(context) || !supported(context) || prefs(context).contains(SINCE)) return
        Tasks.await(
            FitnessLocal.getLocalRecordingClient(context).subscribe(LocalDataType.TYPE_STEP_COUNT_DELTA),
            20,
            TimeUnit.SECONDS,
        )
        prefs(context).edit().putLong(SINCE, System.currentTimeMillis()).apply()
    }

    /** Asked once a day at most until it works; some phones cannot measure it. */
    private fun startDistance(context: Context) {
        val asked = prefs(context).getLong(DISTANCE, 0L)
        if (asked < 0L || System.currentTimeMillis() - asked < 86_400_000L) return
        prefs(context).edit().putLong(DISTANCE, System.currentTimeMillis()).apply()
        Tasks.await(
            FitnessLocal.getLocalRecordingClient(context).subscribe(LocalDataType.TYPE_DISTANCE_DELTA),
            20,
            TimeUnit.SECONDS,
        )
        prefs(context).edit().putLong(DISTANCE, -1L).apply()
    }

    private fun load(context: Context, type: LocalDataType, from: Long, to: Long, unit: TimeUnit): LocalDataReadResponse =
        Tasks.await(
            FitnessLocal.getLocalRecordingClient(context).readData(
                LocalDataReadRequest.Builder()
                    .aggregate(type)
                    .bucketByTime(1, unit)
                    .setTimeRange(from, maxOf(to, from + 1000), TimeUnit.MILLISECONDS)
                    .build(),
            ),
            20,
            TimeUnit.SECONDS,
        )

    /** Extras must never cost you the step count itself. */
    private fun extra(work: () -> Unit) {
        try {
            work()
        } catch (_: Exception) {
            // Left out of the answer: unknown, not zero.
        }
    }

    /** `steps` stays null while nothing was counted today: unknown is not zero. */
    fun read(context: Context): JSObject {
        val since = prefs(context).getLong(SINCE, 0L)
        val now = System.currentTimeMillis()
        val answer = JSObject().put("steps", JSObject.NULL).put("readAt", now).put("since", since)
        if (!supported(context)) return answer.put("state", "unavailable")
        if (!allowed(context) || since == 0L) return answer.put("state", "off")
        val morning = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val response = load(context, LocalDataType.TYPE_STEP_COUNT_DELTA, morning, now, TimeUnit.DAYS)
        val counts = response.buckets.flatMap { it.dataSets }.flatMap { it.dataPoints }
            .flatMap { point -> point.dataType.fields.map { point.getValue(it).asInt() } }
        if (counts.isNotEmpty()) answer.put("steps", counts.sum())
        extra {
            val minutes = load(context, LocalDataType.TYPE_STEP_COUNT_DELTA, morning, now, TimeUnit.MINUTES).buckets.count { bucket ->
                bucket.dataSets.flatMap { it.dataPoints }
                    .sumOf { point -> point.dataType.fields.sumOf { point.getValue(it).asInt() } } >= WALKING_STEPS_A_MINUTE
            }
            if (minutes > 0) answer.put("walkMinutes", minutes)
        }
        extra {
            val zone = ZoneId.systemDefault()
            val from = LocalDate.now().minusDays(6).atStartOfDay(zone).toInstant().toEpochMilli()
            val days = JSArray()
            for (bucket in load(context, LocalDataType.TYPE_STEP_COUNT_DELTA, from, now, TimeUnit.DAYS).buckets) {
                val steps = bucket.dataSets.flatMap { it.dataPoints }
                    .sumOf { point -> point.dataType.fields.sumOf { point.getValue(it).asInt() } }
                // Noon of the bucket's day, so that a clock change does not move it to the day before.
                val day = Instant.ofEpochMilli(bucket.getStartTime(TimeUnit.MILLISECONDS) + 43_200_000L).atZone(zone).toLocalDate()
                if (steps > 0) days.put(JSObject().put("date", day.toString()).put("steps", steps))
            }
            answer.put("days", days)
        }
        extra {
            startDistance(context)
            val meters = load(context, LocalDataType.TYPE_DISTANCE_DELTA, morning, now, TimeUnit.DAYS).buckets
                .flatMap { it.dataSets }.flatMap { it.dataPoints }
                .sumOf { point -> point.dataType.fields.sumOf { point.getValue(it).asFloat().toDouble() } }
            if (meters > 0) answer.put("meters", Math.round(meters))
        }
        return answer.put("state", "on")
    }
}
