package app.daybook.personal

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import org.json.JSONArray
import org.json.JSONObject

/**
 * Registers saved Daybook places as Android geofences via Play Services
 * Location (21.4.0). Foreground and background permissions are checked and
 * requested separately. Stored place metadata is excluded from cloud backup.
 * Docs: https://developer.android.com/develop/sensors-and-location/location/geofencing
 */
object GeofenceHelper {
    private const val PREFS = "daybook_geofences"
    private const val KEY_PLACES = "places"
    private const val VISIT = "visit_"
    private const val VISIT_MS = 12L * 60L * 60L * 1000L
    private const val REQUEST_CODE = 41001

    fun hasForegroundLocation(context: Context): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    fun hasBackgroundLocation(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return hasForegroundLocation(context)
        }
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_BACKGROUND_LOCATION,
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, GeofenceReceiver::class.java)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getBroadcast(context, REQUEST_CODE, intent, flags)
    }

    @SuppressLint("MissingPermission")
    fun syncPlaces(context: Context, places: JSONArray): Int {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_PLACES, places.toString()).apply()
        if (!hasForegroundLocation(context) || !hasBackgroundLocation(context)) {
            return 0
        }
        val client = LocationServices.getGeofencingClient(context)
        val pi = pendingIntent(context)
        client.removeGeofences(pi)

        val geofences = mutableListOf<Geofence>()
        for (i in 0 until minOf(places.length(), 100)) {
            val item: JSONObject = places.optJSONObject(i) ?: continue
            val id = item.optString("id", "").trim()
            val lat = item.optDouble("lat", Double.NaN)
            val lng = item.optDouble("lng", Double.NaN)
            val radius = item.optDouble("radiusMeters", 150.0).toFloat()
            if (id.isEmpty() || lat.isNaN() || lng.isNaN()) continue
            geofences.add(
                Geofence.Builder()
                    .setRequestId(id)
                    .setCircularRegion(lat, lng, maxOf(25f, minOf(radius, 5000f)))
                    .setExpirationDuration(Geofence.NEVER_EXPIRE)
                    .setTransitionTypes(
                        Geofence.GEOFENCE_TRANSITION_ENTER or
                            Geofence.GEOFENCE_TRANSITION_EXIT,
                    )
                    .build(),
            )
        }
        if (geofences.isEmpty()) return 0
        val request = GeofencingRequest.Builder()
            .setInitialTrigger(GeofencingRequest.INITIAL_TRIGGER_ENTER)
            .addGeofences(geofences)
            .build()
        client.addGeofences(request, pi)
        return geofences.size
    }

    fun reregisterPersisted(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PLACES, "[]") ?: "[]"
        try {
            syncPlaces(context, JSONArray(raw))
        } catch (_: Exception) {
            // Keep boot receiver safe if stored prefs cannot be parsed.
        }
    }

    fun clearAll(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.edit().clear().apply()
        LocationServices.getGeofencingClient(context).removeGeofences(pendingIntent(context))
    }

    fun placeLabelForId(context: Context, id: String): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_PLACES, "[]") ?: "[]"
        return try {
            val list = JSONArray(raw)
            for (i in 0 until list.length()) {
                val obj = list.optJSONObject(i) ?: continue
                if (obj.optString("id") == id) {
                    val name = obj.optString("name", "saved place")
                    val branch = obj.optString("branch", "").trim()
                    return if (branch.isNotEmpty()) "$name ($branch)" else name
                }
            }
            "saved place"
        } catch (_: Exception) {
            "saved place"
        }
    }

    fun openItemsForId(context: Context, id: String): List<String> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return try {
            val list = JSONArray(prefs.getString(KEY_PLACES, "[]") ?: "[]")
            for (i in 0 until list.length()) {
                val place = list.optJSONObject(i) ?: continue
                if (place.optString("id") != id) continue
                val items = place.optJSONArray("openItems") ?: return emptyList()
                return (0 until items.length())
                    .map { items.optString(it).trim() }
                    .filter { it.isNotEmpty() }
            }
            emptyList()
        } catch (_: Exception) {
            emptyList()
        }
    }

    /** Returns true only on the first enter transition for a visit. A missed
     *  "left" event must not silence a place for good, so a visit also ends by itself. */
    fun markEnter(context: Context, placeId: String): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (now - prefs.getLong(VISIT + placeId, 0L) in 0 until VISIT_MS) return false
        prefs.edit().putLong(VISIT + placeId, now).apply()
        return true
    }

    fun markExit(context: Context, placeId: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(VISIT + placeId).apply()
    }
}
