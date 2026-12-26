package app.daybook.personal

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent

/**
 * Handles Android geofence enter/exit transitions for saved Daybook places.
 * Sends at most one notification per visit; leaving clears the visit flag.
 */
class GeofenceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return
        val triggering = event.triggeringGeofences ?: return
        val transition = event.geofenceTransition
        for (fence in triggering) {
            val placeId = fence.requestId
            when (transition) {
                Geofence.GEOFENCE_TRANSITION_ENTER -> {
                    val items = GeofenceHelper.openItemsForId(context, placeId)
                    // Nothing on the list for this place: stay quiet.
                    if (items.isNotEmpty() && GeofenceHelper.markEnter(context, placeId)) {
                        val label = GeofenceHelper.placeLabelForId(context, placeId)
                        ReminderScheduler.showNotification(
                            context,
                            (placeId.hashCode() and 0x3fffffff) + 1000,
                            "At $label",
                            items.joinToString(", "),
                        )
                    }
                }
                Geofence.GEOFENCE_TRANSITION_EXIT -> {
                    GeofenceHelper.markExit(context, placeId)
                }
            }
        }
    }
}
