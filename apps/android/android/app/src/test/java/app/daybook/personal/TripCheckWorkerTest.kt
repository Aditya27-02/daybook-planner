package app.daybook.personal

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A made-up timetable: an S-Bahn from home, then the RE7. */
class TripCheckWorkerTest {
    private val later = JSONArray("""[{"line":"RE7","scheduled":"2099-01-05T10:20:00.000Z"}]""")

    private fun leg(line: String, planned: String, now: String = planned, cancelled: Boolean = false) =
        """{"mode":"RAIL","displayName":"$line","scheduledStartTime":"2099-01-05T${planned}:00Z",
            "startTime":"2099-01-05T${now}:00Z","cancelled":$cancelled,"from":{"name":"Stop"}}"""

    private fun change(vararg legs: String) = TripCheckWorker.describeChange(
        JSONArray("""[{"legs":[{"mode":"WALK"},${legs.joinToString(",")}]}]"""), "S1", "2099-01-05T10:00:00.000Z", later,
    )

    @Test
    fun staysQuietWhenEveryRideIsOnTime() {
        assertNull(change(leg("S1", "10:00"), leg("RE7", "10:20")))
        assertNull(change(leg("S1", "10:00", "10:02"), leg("RE7", "10:20", "10:24")))
    }

    @Test
    fun tellsADelayOfTheSecondTrain() {
        val said = change(leg("S1", "10:00"), leg("RE7", "10:20", "10:35"))!!
        assertTrue(said, said.startsWith("RE7 is about 15 minutes late"))
    }

    @Test
    fun tellsWhenTheSecondTrainIsNoLongerPartOfTheTrip() {
        val said = change(leg("S1", "10:00"), leg("RE7", "11:20"))!!
        assertTrue(said, said.startsWith("RE7 at ") && said.contains("Look at your trip"))
    }

    @Test
    fun stillTellsAboutTheFirstTrain() {
        assertTrue(change(leg("S1", "10:00", "10:09"), leg("RE7", "10:20"))!!.startsWith("S1 is about 9 minutes late"))
        assertTrue(change(leg("S1", "10:00", cancelled = true), leg("RE7", "10:20"))!!.contains("is cancelled"))
        assertEquals(true, change(leg("S1", "10:30"), leg("RE7", "11:20"))!!.contains("no longer shows up"))
    }
}
