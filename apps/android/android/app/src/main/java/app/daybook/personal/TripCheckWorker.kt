package app.daybook.personal

import android.content.Context
import android.os.Build
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * Looks a planned train up again shortly before you leave, with the app closed.
 * It speaks up only when the train is late, cancelled or cannot be checked.
 * Sends the two points of the journey to the free timetable, nothing else.
 */
class TripCheckWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val id = inputData.getInt("id", 0)
        val title = inputData.getString("title") ?: "Your trip"
        val trip = try {
            JSONObject(inputData.getString("payload") ?: "")
        } catch (_: Exception) {
            return@withContext Result.failure()
        }
        val url = trip.optString("url")
        if (id <= 0 || !url.startsWith(TIMETABLE)) return@withContext Result.failure()
        val message = try {
            describeChange(
                JSONObject(fetch(url)).optJSONArray("itineraries") ?: JSONArray(),
                trip.optString("line"),
                trip.optString("scheduled"),
                trip.optJSONArray("later") ?: JSONArray(),
            )
        } catch (_: Exception) {
            if (runAttemptCount < 1) return@withContext Result.retry()
            if (!trip.optBoolean("last")) return@withContext Result.success()
            "I could not check ${trip.optString("line")} for delays. Look it up before you go."
        }
        if (message != null) {
            ReminderScheduler.showNotification(
                applicationContext,
                id,
                title,
                message,
                ring = trip.optBoolean("ring"),
            )
        }
        Result.success()
    }

    private fun fetch(address: String): String {
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 20_000
        connection.setRequestProperty("User-Agent", "Daybook/1.0")
        return try {
            check(connection.responseCode == 200)
            connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val TIMETABLE = "https://api.transitous.org/"

        fun enqueue(context: Context, id: Int, title: String, payload: String) {
            val request = OneTimeWorkRequestBuilder<TripCheckWorker>()
                .setInputData(workDataOf("id" to id, "title" to title, "payload" to payload))
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
                )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            }
            WorkManager.getInstance(context)
                .enqueueUniqueWork("daybook_trip_$id", ExistingWorkPolicy.REPLACE, request.build())
        }

        private fun clock(at: Instant): String =
            DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault()).format(at)

        private fun rides(trip: JSONObject): List<JSONObject> {
            val legs = trip.optJSONArray("legs") ?: return emptyList()
            return (0 until legs.length()).mapNotNull { legs.optJSONObject(it) }
                .filter { it.optString("mode") != "WALK" }
        }

        /** Trains in India only have a number. */
        private fun said(line: String) = if (Regex("\\d{4,6}").matches(line)) "Train $line" else line

        private fun lineOf(leg: JSONObject): String =
            leg.optString("displayName").ifEmpty { leg.optString("routeShortName") }.ifEmpty { "Train" }

        private fun planned(leg: JSONObject): Instant =
            Instant.parse(leg.optString("scheduledStartTime").ifEmpty { leg.getString("startTime") })

        /** null when the train runs as planned. */
        fun describeChange(trips: JSONArray, line: String, scheduled: String, later: JSONArray = JSONArray()): String? {
            val wanted = Instant.parse(scheduled)
            val all = (0 until trips.length()).mapNotNull { trips.optJSONObject(it) }
                .map { rides(it) }.filter { it.isNotEmpty() }
            check(all.isNotEmpty()) { "Empty timetable" }
            val same = all.filter { lineOf(it[0]) == line && planned(it[0]) == wanted }
            // The rides after the first one, such as the RE7 after an S-Bahn from home.
            val rest = (0 until later.length()).mapNotNull { later.optJSONObject(it) }
                .map { it.optString("line") to Instant.parse(it.optString("scheduled")) }
            fun has(legs: List<JSONObject>, ride: Pair<String, Instant>) =
                legs.any { lineOf(it) == ride.first && planned(it) == ride.second }
            val runs = same.filter { legs -> legs.none { it.optBoolean("cancelled") } }
            val running = runs.maxByOrNull { legs -> rest.count { has(legs, it) } }
            if (running != null) {
                val gone = rest.firstOrNull { !has(running, it) }
                if (gone != null) {
                    return "${gone.first} at ${clock(gone.second)} is late, cancelled or cannot be reached. Look at your trip before you go."
                }
                val wantedRides = listOf(line to wanted) + rest
                val (ride, late) = wantedRides.map { ride ->
                    val leg = running.first { lineOf(it) == ride.first && planned(it) == ride.second }
                    leg to (Instant.parse(leg.getString("startTime")).epochSecond - ride.second.epochSecond) / 60
                }.maxByOrNull { it.second }!!
                val now = Instant.parse(ride.getString("startTime"))
                return if (late >= 5) {
                    "${said(lineOf(ride))} is about $late minutes late: now ${clock(now)} instead of ${clock(planned(ride))}."
                } else {
                    null
                }
            }
            val next = all.firstOrNull { legs ->
                legs.none { it.optBoolean("cancelled") } &&
                    Instant.parse(legs[0].getString("startTime")).isAfter(Instant.now())
            }
            val instead = next?.let {
                " Next: ${said(lineOf(it[0]))} at ${clock(Instant.parse(it[0].getString("startTime")))} from " +
                    "${it[0].optJSONObject("from")?.optString("name") ?: "the station"}."
            } ?: ""
            return if (same.isNotEmpty()) {
                "${said(line)} at ${clock(wanted)} is cancelled.$instead"
            } else {
                "${said(line)} at ${clock(wanted)} no longer shows up in the timetable.$instead"
            }
        }
    }
}
