package app.daybook.personal

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** Phone data you allowed: calendar, chosen notifications, nights, backups. */
@CapacitorPlugin(name = "DaybookPhone")
class DaybookPhonePlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var pendingCalendar: PluginCall? = null
    private var calendarLauncher: ActivityResultLauncher<String>? = null
    private var pendingSteps: PluginCall? = null
    private var stepsLauncher: ActivityResultLauncher<String>? = null
    private var photoLauncher: ActivityResultLauncher<String>? = null
    private var pendingTracker: PluginCall? = null
    private var trackerLauncher: ActivityResultLauncher<Array<String>>? = null

    @Volatile private var fold: FoldingFeature? = null

    override fun load() {
        // Foldable phones say where they bend and whether they stand half open.
        scope.launch(Dispatchers.Main) {
            runCatching {
                WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).collect { info ->
                    fold = info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull()
                    bridge.triggerWindowJSEvent("daybook-fold")
                }
            }
        }
        calendarLauncher = activity.registerForActivityResult(
            ActivityResultContracts.RequestPermission(),
        ) { granted ->
            pendingCalendar?.resolve(JSObject().put("granted", granted))
            pendingCalendar = null
        }
        stepsLauncher = activity.registerForActivityResult(
            ActivityResultContracts.RequestPermission(),
        ) {
            val call = pendingSteps ?: return@registerForActivityResult
            pendingSteps = null
            startSteps(call)
        }
        photoLauncher = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) { }
        trackerLauncher = activity.registerForActivityResult(
            ActivityResultContracts.OpenMultipleDocuments(),
        ) { uris: List<Uri> ->
            val call = pendingTracker ?: return@registerForActivityResult
            pendingTracker = null
            answer(call) {
                uris.forEach { PhoneDataHelper.rememberTracker(context, it) }
                JSObject(PhoneDataHelper.readTrackers(context).toString())
            }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    private fun answer(call: PluginCall, work: () -> JSObject) {
        scope.launch {
            try {
                call.resolve(work())
            } catch (ex: Exception) {
                call.reject(ex.message ?: "The phone did not allow this.")
            }
        }
    }

    /** Today's and tomorrow's lines for the home screen. */
    @PluginMethod
    fun setWidget(call: PluginCall) = answer(call) {
        DayWidget.save(context, call.getArray("steps") ?: JSArray())
        JSObject().put("placed", DayWidget.isPlaced(context))
    }

    /** Android asks you before anything appears on the home screen. */
    @PluginMethod
    fun addWidget(call: PluginCall) = answer(call) { JSObject().put("asked", DayWidget.ask(context)) }

    @PluginMethod
    fun takeOpenScreen(call: PluginCall) = answer(call) {
        JSObject().put("screen", MainActivity.consumeOpenScreen() ?: JSObject.NULL)
    }

    @PluginMethod
    fun status(call: PluginCall) = answer(call) {
        JSObject(PhoneDataHelper.status(context).toString())
    }

    /** Opens the one settings page where you can fix the named point. */
    /** Android 12 makes a set of colours from the wallpaper; older phones have none. */
    /** The bend in the page's own pixels; nothing on a screen without one. */
    @PluginMethod
    fun getFold(call: PluginCall) = answer(call) {
        val bend = fold ?: return@answer JSObject()
        val corner = IntArray(2)
        bridge.webView.getLocationInWindow(corner)
        val density = context.resources.displayMetrics.density.toDouble()
        val upright = bend.orientation == FoldingFeature.Orientation.VERTICAL
        val offset = if (upright) corner[0] else corner[1]
        val start = if (upright) bend.bounds.left else bend.bounds.top
        val end = if (upright) bend.bounds.right else bend.bounds.bottom
        JSObject().put(
            "fold",
            JSObject()
                .put("axis", if (upright) "vertical" else "horizontal")
                .put("start", (start - offset) / density)
                .put("end", (end - offset) / density)
                .put("half", bend.state == FoldingFeature.State.HALF_OPENED),
        )
    }

    @PluginMethod
    fun getColours(call: PluginCall) = answer(call) {
        val shades = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            null
        } else {
            val names = mapOf(
                "a100" to android.R.color.system_accent1_100,
                "a200" to android.R.color.system_accent1_200,
                "a500" to android.R.color.system_accent1_500,
                "a600" to android.R.color.system_accent1_600,
                "a700" to android.R.color.system_accent1_700,
                "a900" to android.R.color.system_accent1_900,
                "n10" to android.R.color.system_neutral1_10,
                "n50" to android.R.color.system_neutral1_50,
                "n100" to android.R.color.system_neutral1_100,
                "n800" to android.R.color.system_neutral1_800,
                "n900" to android.R.color.system_neutral1_900,
                "m100" to android.R.color.system_neutral2_100,
                "m200" to android.R.color.system_neutral2_200,
                "m400" to android.R.color.system_neutral2_400,
                "m500" to android.R.color.system_neutral2_500,
                "m600" to android.R.color.system_neutral2_600,
                "m700" to android.R.color.system_neutral2_700,
            )
            JSObject().also { out ->
                for ((name, id) in names) out.put(name, String.format("#%06x", 0xFFFFFF and context.getColor(id)))
            }
        }
        JSObject().put("shades", shades ?: JSObject.NULL)
    }

    @PluginMethod
    fun openSetting(call: PluginCall) {
        val app = Uri.parse("package:${context.packageName}")
        val choices = when (call.getString("which")) {
            "locationOn" -> listOf(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
            "battery" -> listOf(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            "alerts" -> listOf(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
            )
            "files" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                listOf(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app))
            } else {
                emptyList()
            }
            "samsungHealth" -> listOfNotNull(
                context.packageManager.getLaunchIntentForPackage("com.sec.android.app.shealth"),
            )
            "healthConnect" -> listOf(
                Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"),
                Intent("androidx.health.ACTION_HEALTH_CONNECT_SETTINGS"),
            )
            "usage" -> listOf(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
            "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                listOf(
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                        Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        PhoneDataHelper.listenerComponent(context).flattenToString(),
                    ),
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS),
                )
            } else {
                listOf(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
            else -> emptyList()
        } + Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app)
        val opened = choices.any { intent ->
            try {
                activity.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun requestCalendar(call: PluginCall) {
        val launcher = calendarLauncher
        if (PhoneDataHelper.hasCalendar(context) || launcher == null) {
            call.resolve(JSObject().put("granted", PhoneDataHelper.hasCalendar(context)))
            return
        }
        pendingCalendar?.resolve(JSObject().put("granted", false))
        pendingCalendar = call
        activity.runOnUiThread { launcher.launch(Manifest.permission.READ_CALENDAR) }
    }

    private fun startSteps(call: PluginCall) = answer(call) {
        PhoneSteps.start(context)
        PhoneSteps.read(context)
    }

    @PluginMethod
    fun readPhoneSteps(call: PluginCall) = answer(call) { PhoneSteps.read(context) }

    /** Android asks you first whether Daybook may count steps. */
    @PluginMethod
    fun countPhoneSteps(call: PluginCall) {
        val launcher = stepsLauncher
        if (PhoneSteps.allowed(context) || launcher == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            startSteps(call)
            return
        }
        pendingSteps?.reject("Asked again.")
        pendingSteps = call
        activity.runOnUiThread { launcher.launch(Manifest.permission.ACTIVITY_RECOGNITION) }
    }

    @PluginMethod
    fun readCalendar(call: PluginCall) = answer(call) {
        val from = call.getLong("fromMs") ?: System.currentTimeMillis()
        val to = call.getLong("toMs") ?: (from + 30L * 86_400_000L)
        JSObject().put("allowed", PhoneDataHelper.hasCalendar(context))
            .put("events", PhoneDataHelper.readCalendar(context, from, to))
    }

    /** Stays, places of camera photos and an exported Timeline, each only when wanted. */
    @PluginMethod
    fun readVisits(call: PluginCall) = answer(call) {
        val since = call.getLong("sinceMs") ?: 0L
        val timeline = VisitStore.timelineFile()?.takeIf {
            PhoneDataHelper.hasFiles() && it.lastModified() > (call.getLong("timelineSinceMs") ?: 0L)
        }
        JSObject().put("on", VisitStore.isOn(context))
            .put("stays", VisitStore.read(context))
            .put("photosAllowed", PhoneDataHelper.hasFiles() && VisitStore.mayReadPhotoPlaces(context))
            .put(
                "photos",
                if (PhoneDataHelper.hasFiles()) VisitStore.photoPlaces(since, call.getInt("photoLimit") ?: 1500) else JSArray(),
            )
            .put("timelineAt", timeline?.lastModified() ?: 0L)
            .put("timeline", timeline?.let { VisitStore.readTimeline(it, System.currentTimeMillis() - 400L * 86_400_000L) } ?: JSArray())
    }

    @PluginMethod
    fun setPlaceLearning(call: PluginCall) = answer(call) {
        VisitStore.setOn(context, call.getBoolean("on") ?: false)
        JSObject().put("on", VisitStore.isOn(context))
    }

    @PluginMethod
    fun clearVisits(call: PluginCall) = answer(call) {
        VisitStore.clear(context)
        JSObject().put("cleared", true)
    }

    @PluginMethod
    fun requestPhotoPlaces(call: PluginCall) {
        activity.runOnUiThread {
            photoLauncher?.launch(Manifest.permission.ACCESS_MEDIA_LOCATION)
            call.resolve()
        }
    }

    @PluginMethod
    fun readCalendarFiles(call: PluginCall) = answer(call) {
        JSObject().put("files", PhoneDataHelper.readCalendarFiles(call.getLong("sinceMs") ?: 0L))
    }

    @PluginMethod
    fun readSignals(call: PluginCall) = answer(call) {
        JSObject().put("signals", SignalStore.read(context))
    }

    @PluginMethod
    fun clearSignals(call: PluginCall) = answer(call) {
        val ids = call.getArray("ids") ?: JSArray()
        SignalStore.remove(context, (0 until ids.length()).map { ids.optString(it) }.toSet())
        JSObject().put("cleared", true)
    }

    @PluginMethod
    fun setSignalApps(call: PluginCall) = answer(call) {
        val apps = call.getArray("apps") ?: JSArray()
        SignalStore.setChosenApps(context, (0 until apps.length()).map { apps.optString(it) }.toSet())
        JSObject().put("saved", true)
    }

    @PluginMethod
    fun listApps(call: PluginCall) = answer(call) {
        JSObject().put("apps", PhoneDataHelper.launcherApps(context))
    }

    @PluginMethod
    fun readNights(call: PluginCall) = answer(call) {
        JSObject().put("nights", PhoneDataHelper.readNights(context, call.getInt("days") ?: 7))
    }

    @PluginMethod
    fun saveBackup(call: PluginCall) = answer(call) {
        val name = call.getString("name").orEmpty()
        val content = call.getString("content").orEmpty()
        require(content.isNotEmpty()) { "The backup is empty." }
        JSObject(PhoneDataHelper.saveBackup(context, name, content).toString())
    }

    @PluginMethod
    fun listBackups(call: PluginCall) = answer(call) {
        JSObject().put("backups", PhoneDataHelper.listBackups(context))
    }

    @PluginMethod
    fun readBackup(call: PluginCall) = answer(call) {
        JSObject().put("content", PhoneDataHelper.readBackup(context, call.getString("name").orEmpty()))
    }

    @PluginMethod
    fun pickTracker(call: PluginCall) {
        val launcher = trackerLauncher
        if (launcher == null || pendingTracker != null) {
            call.reject("The file picker is not ready.")
            return
        }
        pendingTracker = call
        activity.runOnUiThread {
            try {
                launcher.launch(arrayOf("*/*"))
            } catch (ex: Exception) {
                pendingTracker = null
                call.reject(ex.message ?: "Could not open the file picker.")
            }
        }
    }

    @PluginMethod
    fun readTracker(call: PluginCall) = answer(call) {
        JSObject(PhoneDataHelper.readTrackers(context).toString())
    }

    @PluginMethod
    fun forgetTracker(call: PluginCall) = answer(call) {
        PhoneDataHelper.forgetTracker(context, call.getString("id") ?: "")
        JSObject().put("forgotten", true)
    }
}
