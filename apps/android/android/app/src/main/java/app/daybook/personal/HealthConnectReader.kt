package app.daybook.personal

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * Incremental Health Connect reader for steps, sleep, heart rate, and exercise.
 * Missing data is always returned as JSONObject.NULL (unknown), never zero.
 * Docs:
 * - https://developer.android.com/health-and-fitness/health-connect/read-data
 * - https://developer.android.com/health-and-fitness/health-connect/sync-data
 */
class HealthConnectReader(private val context: Context) {

    /** A failed read is said, never shown as "no reading". */
    private var failed: String? = null

    private fun note(what: String, error: Exception) {
        if (error is kotlinx.coroutines.CancellationException) throw error
        failed = "$what could not be read from Health Connect (${error.javaClass.simpleName})."
    }

    /** Whether Samsung Health put anything into Health Connect in 30 days. */
    private suspend fun samsungSends(client: HealthConnectClient, now: Instant): Boolean? = try {
        val samsung = setOf(DataOrigin("com.sec.android.app.shealth"))
        val range = TimeRangeFilter.between(now.minus(Duration.ofDays(30)), now)
        client.readRecords(ReadRecordsRequest(StepsRecord::class, range, samsung, pageSize = 1)).records.isNotEmpty() ||
            client.readRecords(ReadRecordsRequest(SleepSessionRecord::class, range, samsung, pageSize = 1)).records.isNotEmpty() ||
            client.readRecords(ReadRecordsRequest(HeartRateRecord::class, range, samsung, pageSize = 1)).records.isNotEmpty()
    } catch (error: Exception) {
        if (error is kotlinx.coroutines.CancellationException) throw error
        null
    }

    /** Which apps gave each reading in 30 days. A sum is asked for, so this stays quick with thousands of readings. */
    private suspend fun sources(client: HealthConnectClient, granted: Set<String>, now: Instant): JSObject {
        val range = TimeRangeFilter.between(now.minus(Duration.ofDays(30)), now)
        val kinds = listOf(
            Triple("steps", StepsRecord::class, StepsRecord.COUNT_TOTAL),
            Triple("sleep", SleepSessionRecord::class, SleepSessionRecord.SLEEP_DURATION_TOTAL),
            Triple("heartRate", HeartRateRecord::class, HeartRateRecord.MEASUREMENTS_COUNT),
            Triple("exercise", ExerciseSessionRecord::class, ExerciseSessionRecord.EXERCISE_DURATION_TOTAL),
        )
        val out = JSObject()
        for ((name, record, metric) in kinds) {
            if (!granted.contains(HealthPermission.getReadPermission(record))) continue
            try {
                val found = client.aggregate(AggregateRequest(metrics = setOf(metric), timeRangeFilter = range))
                out.put(name, JSArray(found.dataOrigins.map { it.packageName }.sorted()))
            } catch (error: Exception) {
                // Left out: the screen then says nothing about this reading.
                if (error is kotlinx.coroutines.CancellationException) throw error
            }
        }
        return out
    }

    private val tokenPrefs by lazy {
        context.getSharedPreferences("daybook_health_tokens", Context.MODE_PRIVATE)
    }

    val readPermissions: Set<String> = setOf(
        HealthPermission.getReadPermission(StepsRecord::class),
        HealthPermission.getReadPermission(SleepSessionRecord::class),
        HealthPermission.getReadPermission(HeartRateRecord::class),
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
    )

    fun availabilityStatus(): Pair<String, Boolean> {
        return when (HealthConnectClient.getSdkStatus(context)) {
            HealthConnectClient.SDK_AVAILABLE -> {
                val client = HealthConnectClient.getOrCreate(context)
                val bgAvailable =
                    client.features.getFeatureStatus(
                        HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND,
                    ) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
                "available" to bgAvailable
            }
            HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
                "update_required" to false
            else -> "unavailable" to false
        }
    }

    suspend fun grantedPermissionState(): Pair<List<String>, String> {
        if (HealthConnectClient.getSdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) {
            return emptyList<String>() to "unavailable"
        }
        val client = HealthConnectClient.getOrCreate(context)
        val granted = client.permissionController.getGrantedPermissions()
            .intersect(readPermissions)
        val state = when {
            granted.isEmpty() -> "denied"
            granted.containsAll(readPermissions) -> "granted"
            else -> "partial"
        }
        return granted.toList() to state
    }

    suspend fun readSnapshot(incomingTokens: JSObject?): JSObject {
        val now = Instant.now()
        val startOfToday = now.atZone(ZoneId.systemDefault())
            .toLocalDate()
            .atStartOfDay(ZoneId.systemDefault())
            .toInstant()
        val lookbackStart = now.minus(Duration.ofDays(2))

        val (grantedList, permissionState) = grantedPermissionState()
        val grantedSet = grantedList.toSet()

        val result = JSObject()
        result.put("permission", permissionState)
        result.put("lastSyncAt", now.toString())

        if (permissionState == "denied" || permissionState == "unavailable") {
            result.put("steps", emptyMetric())
            result.put("heartRateBpm", emptyMetric())
            result.put("exerciseMinutes", emptyMetric())
            result.put("sleep", JSObject.NULL)
            return result
        }

        val client = HealthConnectClient.getOrCreate(context)
        failed = null
        val nextTokens = JSObject()

        // Steps (use aggregate() to avoid double counting across watch and phone).
        if (grantedSet.contains(HealthPermission.getReadPermission(StepsRecord::class))) {
            result.put("steps", readStepsToday(client, startOfToday, now))
            nextTokens.put("steps", refreshChangesToken(client, "steps", StepsRecord::class, incomingTokens))
        } else {
            result.put("steps", emptyMetric())
        }

        // Sleep (latest session ending in the last 48h).
        if (grantedSet.contains(HealthPermission.getReadPermission(SleepSessionRecord::class))) {
            result.put("sleep", readLatestSleep(client, lookbackStart, now))
            nextTokens.put("sleep", refreshChangesToken(client, "sleep", SleepSessionRecord::class, incomingTokens))
        } else {
            result.put("sleep", JSObject.NULL)
        }

        // Heart rate (latest sample in the last 48h).
        if (grantedSet.contains(HealthPermission.getReadPermission(HeartRateRecord::class))) {
            result.put("heartRateBpm", readLatestHeartRate(client, lookbackStart, now))
            nextTokens.put("heartRate", refreshChangesToken(client, "heartRate", HeartRateRecord::class, incomingTokens))
        } else {
            result.put("heartRateBpm", emptyMetric())
        }

        // Exercise (sum today's sessions in minutes; missing stays null).
        if (grantedSet.contains(HealthPermission.getReadPermission(ExerciseSessionRecord::class))) {
            result.put("exerciseMinutes", readExerciseToday(client, startOfToday, now))
            nextTokens.put("exercise", refreshChangesToken(client, "exercise", ExerciseSessionRecord::class, incomingTokens))
        } else {
            result.put("exerciseMinutes", emptyMetric())
        }

        result.put("lastChangesTokens", nextTokens)
        failed?.let { result.put("error", it) }
        result.put("sources", sources(client, grantedSet, now))
        if (permissionState == "granted") samsungSends(client, now)?.let { result.put("samsungSends", it) }
        return result
    }

    private suspend fun readStepsToday(
        client: HealthConnectClient,
        startOfToday: Instant,
        now: Instant,
    ): JSObject {
        return try {
            val response = client.aggregate(
                AggregateRequest(
                    metrics = setOf(StepsRecord.COUNT_TOTAL),
                    timeRangeFilter = TimeRangeFilter.between(startOfToday, now),
                ),
            )
            val total = response[StepsRecord.COUNT_TOTAL]
            if (total == null) {
                emptyMetric()
            } else {
                JSObject()
                    .put("value", total)
                    .put("recordedAt", now.toString())
                    .put("source", "health_connect")
            }
        } catch (error: Exception) {
            note("Steps", error)
            emptyMetric()
        }
    }

    private suspend fun readLatestSleep(
        client: HealthConnectClient,
        start: Instant,
        end: Instant,
    ): Any {
        return try {
            var latest: SleepSessionRecord? = null
            var pageToken: String? = null
            do {
                val response = client.readRecords(
                    ReadRecordsRequest(
                        recordType = SleepSessionRecord::class,
                        timeRangeFilter = TimeRangeFilter.between(start, end),
                        pageToken = pageToken,
                    ),
                )
                for (record in response.records) {
                    if (latest == null || record.endTime.isAfter(latest.endTime)) {
                        latest = record
                    }
                }
                pageToken = response.pageToken
            } while (!pageToken.isNullOrEmpty())

            if (latest == null) {
                JSObject.NULL
            } else {
                JSObject()
                    .put("id", latest.metadata.id)
                    .put("startTime", latest.startTime.toString())
                    .put("endTime", latest.endTime.toString())
                    .put("recordedAt", latest.metadata.lastModifiedTime.toString())
            }
        } catch (error: Exception) {
            note("Sleep", error)
            JSObject.NULL
        }
    }

    private suspend fun readLatestHeartRate(
        client: HealthConnectClient,
        start: Instant,
        end: Instant,
    ): JSObject {
        return try {
            var latestTime: Instant? = null
            var latestBpm: Long? = null
            var pageToken: String? = null
            do {
                val response = client.readRecords(
                    ReadRecordsRequest(
                        recordType = HeartRateRecord::class,
                        timeRangeFilter = TimeRangeFilter.between(start, end),
                        pageToken = pageToken,
                    ),
                )
                for (record in response.records) {
                    for (sample in record.samples) {
                        if (latestTime == null || sample.time.isAfter(latestTime)) {
                            latestTime = sample.time
                            latestBpm = sample.beatsPerMinute
                        }
                    }
                }
                pageToken = response.pageToken
            } while (!pageToken.isNullOrEmpty())

            if (latestBpm == null || latestTime == null) {
                emptyMetric()
            } else {
                JSObject()
                    .put("value", latestBpm)
                    .put("recordedAt", latestTime.toString())
                    .put("source", "health_connect")
            }
        } catch (error: Exception) {
            note("Heart rate", error)
            emptyMetric()
        }
    }

    private suspend fun readExerciseToday(
        client: HealthConnectClient,
        start: Instant,
        end: Instant,
    ): JSObject {
        return try {
            var totalMinutes = 0L
            var latestEnd: Instant? = null
            var found = false
            var pageToken: String? = null
            do {
                val response = client.readRecords(
                    ReadRecordsRequest(
                        recordType = ExerciseSessionRecord::class,
                        timeRangeFilter = TimeRangeFilter.between(start, end),
                        pageToken = pageToken,
                    ),
                )
                for (record in response.records) {
                    found = true
                    totalMinutes += ChronoUnit.MINUTES.between(record.startTime, record.endTime)
                    if (latestEnd == null || record.endTime.isAfter(latestEnd)) {
                        latestEnd = record.endTime
                    }
                }
                pageToken = response.pageToken
            } while (!pageToken.isNullOrEmpty())

            if (!found || latestEnd == null) {
                emptyMetric()
            } else {
                JSObject()
                    .put("value", totalMinutes)
                    .put("recordedAt", latestEnd.toString())
                    .put("source", "health_connect")
            }
        } catch (error: Exception) {
            note("Exercise", error)
            emptyMetric()
        }
    }

    private suspend fun refreshChangesToken(
        client: HealthConnectClient,
        key: String,
        recordType: kotlin.reflect.KClass<out androidx.health.connect.client.records.Record>,
        incomingTokens: JSObject?,
    ): String {
        val existing = incomingTokens?.optString(key)?.takeIf { it.isNotBlank() }
            ?: tokenPrefs.getString(key, null)
        if (!existing.isNullOrBlank()) {
            try {
                var token: String = existing
                var expired = false
                do {
                    val response = client.getChanges(token)
                    if (response.changesTokenExpired) {
                        expired = true
                        break
                    }
                    // Only the cursor moves here; the queries above read the current values.
                    token = response.nextChangesToken
                } while (response.hasMore)
                if (!expired) {
                    tokenPrefs.edit().putString(key, token).apply()
                    return token
                }
            } catch (_: Exception) {
                // Fall through and obtain a fresh Changes token.
            }
        }
        val fresh = client.getChangesToken(ChangesTokenRequest(recordTypes = setOf(recordType)))
        tokenPrefs.edit().putString(key, fresh).apply()
        return fresh
    }

    private fun emptyMetric(): JSObject {
        return JSObject()
            .put("value", JSObject.NULL)
            .put("recordedAt", JSObject.NULL)
    }
}
