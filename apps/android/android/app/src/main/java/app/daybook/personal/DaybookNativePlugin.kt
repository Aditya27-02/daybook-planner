package app.daybook.personal

import android.Manifest
import android.app.NotificationManager
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Build
import android.provider.Settings
import android.provider.AlarmClock
import androidx.activity.OnBackPressedCallback
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.health.connect.client.PermissionController
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Capacitor 9 plugin connecting Daybook's web layer to:
 * - Health Connect (steps, sleep, heart rate, exercise; incremental reads)
 * - Reboot-safe notifications with exact-alarm fallback
 * - Android Keystore key (backup excluded)
 * - Optional on-device LiteRT-LM model (ChatModel seam)
 */
@CapacitorPlugin(name = "DaybookNative")
class DaybookNativePlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var healthReader: HealthConnectReader
    private lateinit var llmRunner: LocalModelRunner
    private var pendingPermissionCall: PluginCall? = null
    private var permissionLauncher: ActivityResultLauncher<Set<String>>? = null
    private var pendingAlertsCall: PluginCall? = null
    private var alertsLauncher: ActivityResultLauncher<String>? = null
    private var pendingLocationCall: PluginCall? = null
    private var foregroundLocationLauncher: ActivityResultLauncher<Array<String>>? = null
    private var backgroundLocationLauncher: ActivityResultLauncher<String>? = null
    private var pendingGoogleAuthCall: PluginCall? = null
    private var googleAuthLauncher: ActivityResultLauncher<IntentSenderRequest>? = null
    private var pendingSheetsAuthCall: PluginCall? = null
    private var sheetsAuthLauncher: ActivityResultLauncher<IntentSenderRequest>? = null
    private var pendingMoneyLockCall: PluginCall? = null
    private var moneyLockLauncher: ActivityResultLauncher<Intent>? = null
    private var pendingModelFileCall: PluginCall? = null
    private var modelFileLauncher: ActivityResultLauncher<Array<String>>? = null

    override fun load() {
        healthReader = HealthConnectReader(context)
        llmRunner = LocalModelRunner(context)
        KeystoreHelper.ensureKeyExists()
        ReminderScheduler.ensureChannel(context)
        permissionLauncher = activity.registerForActivityResult(
            PermissionController.createRequestPermissionResultContract(),
        ) { granted ->
            val call = pendingPermissionCall ?: return@registerForActivityResult
            pendingPermissionCall = null
            val relevant = granted.intersect(healthReader.readPermissions)
            val state = when {
                relevant.isEmpty() -> "denied"
                relevant.containsAll(healthReader.readPermissions) -> "granted"
                else -> "partial"
            }
            if (state != "denied") {
                // Older versions read the watch every hour and used nothing of it.
                androidx.work.WorkManager.getInstance(context).cancelUniqueWork("daybook_read_health_connect")
            }
            val arr = JSArray()
            relevant.forEach { arr.put(it) }
            call.resolve(
                JSObject()
                    .put("granted", arr)
                    .put("permission", state),
            )
        }
        alertsLauncher = activity.registerForActivityResult(
            ActivityResultContracts.RequestPermission(),
        ) { granted ->
            val call = pendingAlertsCall ?: return@registerForActivityResult
            pendingAlertsCall = null
            if (!granted && call.getBoolean("openSettings", false) == true) openAlertSettings()
            call.resolve(alertsState())
        }
        activity.onBackPressedDispatcher.addCallback(
            activity,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    // The web page goes back to Today first; from there, leave the app.
                    bridge.webView.evaluateJavascript(
                        "Boolean(window.daybookBack && window.daybookBack())",
                    ) { handled ->
                        if (handled != "true") activity.moveTaskToBack(true)
                    }
                }
            },
        )
        foregroundLocationLauncher = activity.registerForActivityResult(
            ActivityResultContracts.RequestMultiplePermissions(),
        ) { result ->
            val call = pendingLocationCall ?: return@registerForActivityResult
            pendingLocationCall = null
            val granted =
                result[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
                    result[Manifest.permission.ACCESS_COARSE_LOCATION] == true
            call.resolve(JSObject().put("permission", if (granted) "granted" else "denied"))
        }
        backgroundLocationLauncher = activity.registerForActivityResult(
            ActivityResultContracts.RequestPermission(),
        ) { granted ->
            val call = pendingLocationCall ?: return@registerForActivityResult
            pendingLocationCall = null
            call.resolve(JSObject().put("permission", if (granted) "granted" else "denied"))
        }
        googleAuthLauncher = activity.registerForActivityResult(
            ActivityResultContracts.StartIntentSenderForResult(),
        ) { activityResult ->
            val call = pendingGoogleAuthCall ?: return@registerForActivityResult
            pendingGoogleAuthCall = null
            try {
                val result = Identity.getAuthorizationClient(context)
                    .getAuthorizationResultFromIntent(activityResult.data)
                val token = result.accessToken
                if (token.isNullOrBlank()) {
                    call.resolve(
                        JSObject()
                            .put("provider", "none")
                            .put("connected", false)
                            .put("errorCode", "permission_denied"),
                    )
                    return@registerForActivityResult
                }
                val secret = JSONObject().put("accessToken", token).toString()
                EmailHelper.saveSecret(context, "google", "Google account", secret)
                call.resolve(JSObject(EmailHelper.statusJson(context).toString()))
            } catch (_: ApiException) {
                call.resolve(
                    JSObject()
                        .put("provider", "none")
                        .put("connected", false)
                        .put("errorCode", "permission_denied"),
                )
            }
        }
        moneyLockLauncher = activity.registerForActivityResult(
            ActivityResultContracts.StartActivityForResult(),
        ) { activityResult ->
            val call = pendingMoneyLockCall ?: return@registerForActivityResult
            pendingMoneyLockCall = null
            if (activityResult.resultCode == Activity.RESULT_OK) {
                call.resolve(JSObject().put("authenticated", true))
            } else {
                call.resolve(
                    JSObject()
                        .put("authenticated", false)
                        .put("errorCode", "cancelled"),
                )
            }
        }
        sheetsAuthLauncher = activity.registerForActivityResult(
            ActivityResultContracts.StartIntentSenderForResult(),
        ) { activityResult ->
            val call = pendingSheetsAuthCall ?: return@registerForActivityResult
            pendingSheetsAuthCall = null
            try {
                val result = Identity.getAuthorizationClient(context)
                    .getAuthorizationResultFromIntent(activityResult.data)
                val token = result.accessToken
                if (token.isNullOrBlank()) {
                    call.resolve(
                        JSObject()
                            .put("connected", false)
                            .put("errorCode", "permission_denied"),
                    )
                    return@registerForActivityResult
                }
                SheetsHelper.saveToken(context, token)
                call.resolve(JSObject().put("connected", true))
            } catch (_: ApiException) {
                call.resolve(
                    JSObject()
                        .put("connected", false)
                        .put("errorCode", "permission_denied"),
                )
            }
        }
        modelFileLauncher = activity.registerForActivityResult(
            ActivityResultContracts.OpenDocument(),
        ) { uri: Uri? ->
            val call = pendingModelFileCall ?: return@registerForActivityResult
            pendingModelFileCall = null
            if (uri == null) {
                call.resolve(aiState())
                return@registerForActivityResult
            }
            scope.launch {
                val known = call.getArray("catalog")
                val catalog = (0 until (known?.length() ?: 0)).mapNotNull { ModelStore.readSpec(known?.optJSONObject(it)) }
                llmRunner.release()
                ModelStore.copyPicked(context, uri, catalog)
                call.resolve(aiState())
            }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    private fun alertsState(): JSObject = JSObject().put(
        "permission",
        if (NotificationManagerCompat.from(context).areNotificationsEnabled()) "granted" else "denied",
    )

    private fun openAlertSettings() {
        try {
            activity.startActivity(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
            )
        } catch (_: Exception) {
            // The app still explains where to turn alerts on.
        }
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        val launcher = alertsLauncher
        val needsPrompt = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) != PackageManager.PERMISSION_GRANTED
        if (!needsPrompt || launcher == null || pendingAlertsCall != null) {
            val state = alertsState()
            if (state.getString("permission") != "granted" &&
                call.getBoolean("openSettings", false) == true
            ) {
                openAlertSettings()
            }
            call.resolve(state)
            return
        }
        pendingAlertsCall = call
        activity.runOnUiThread { launcher.launch(Manifest.permission.POST_NOTIFICATIONS) }
    }

    @PluginMethod
    fun showReminder(call: PluginCall) {
        val id = call.getInt("id") ?: 0
        val title = call.getString("title") ?: "Daybook reminder"
        call.resolve(
            JSObject().put(
                "shown",
                id > 0 && ReminderScheduler.showOnce(context, id, title, call.getString("kind") ?: ""),
            ),
        )
    }

    /** Whether an ordinary reminder would be heard right now. */
    @PluginMethod
    fun getSoundState(call: PluginCall) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val manager = context.getSystemService(NotificationManager::class.java)
        val quiet = manager?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL
        val reason = when {
            audio.ringerMode == AudioManager.RINGER_MODE_SILENT -> "silent"
            audio.ringerMode == AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
            quiet != NotificationManager.INTERRUPTION_FILTER_ALL &&
                quiet != NotificationManager.INTERRUPTION_FILTER_UNKNOWN -> "dnd"
            audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION) == 0 -> "volume"
            else -> null
        }
        call.resolve(
            JSObject().put("silent", reason != null).put("reason", reason ?: JSONObject.NULL),
        )
    }

    /** Opens the clock app with the time filled in; you confirm it there. */
    @PluginMethod
    fun openAlarmClock(call: PluginCall) {
        val opened = try {
            activity.startActivity(
                Intent(AlarmClock.ACTION_SET_ALARM)
                    .putExtra(AlarmClock.EXTRA_HOUR, call.getInt("hour") ?: 7)
                    .putExtra(AlarmClock.EXTRA_MINUTES, call.getInt("minute") ?: 0)
                    .putExtra(AlarmClock.EXTRA_MESSAGE, call.getString("label") ?: "Daybook")
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, false),
            )
            true
        } catch (_: Exception) {
            false
        }
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun checkHealthConnectAvailability(call: PluginCall) {
        val (status, bgAvailable) = healthReader.availabilityStatus()
        call.resolve(
            JSObject()
                .put("status", status)
                .put("backgroundReadAvailable", bgAvailable),
        )
    }

    @PluginMethod
    fun getHealthPermissions(call: PluginCall) {
        scope.launch {
            val (granted, state) = healthReader.grantedPermissionState()
            val arr = JSArray()
            granted.forEach { arr.put(it) }
            call.resolve(
                JSObject()
                    .put("granted", arr)
                    .put("permission", state),
            )
        }
    }

    @PluginMethod
    fun requestHealthPermissions(call: PluginCall) {
        val (status, _) = healthReader.availabilityStatus()
        if (status != "available") {
            call.resolve(
                JSObject()
                    .put("granted", JSArray())
                    .put("permission", "unavailable"),
            )
            return
        }
        val launcher = permissionLauncher
        if (launcher == null) {
            call.reject("Permission launcher is not ready.")
            return
        }
        if (pendingPermissionCall != null) {
            call.reject("A permission request is already open.")
            return
        }
        pendingPermissionCall = call
        activity.runOnUiThread {
            try {
                launcher.launch(healthReader.readPermissions)
            } catch (ex: Exception) {
                pendingPermissionCall = null
                call.reject(ex.message ?: "Could not open Health Connect permissions.")
            }
        }
    }

    @PluginMethod
    fun readWatchHealth(call: PluginCall) {
        val tokens = call.getObject("changesTokens")
        scope.launch {
            try {
                val snapshot = healthReader.readSnapshot(tokens)
                call.resolve(snapshot)
            } catch (ex: Exception) {
                call.reject(ex.message ?: "Could not read Health Connect data.")
            }
        }
    }

    @PluginMethod
    fun checkExactAlarmPermission(call: PluginCall) {
        call.resolve(
            JSObject().put("canScheduleExact", ReminderScheduler.canScheduleExact(context)),
        )
    }

    @PluginMethod
    fun openExactAlarmSettings(call: PluginCall) {
        call.resolve(
            JSObject().put("opened", ReminderScheduler.openExactAlarmSettings(context)),
        )
    }

    @PluginMethod
    fun scheduleNotification(call: PluginCall) {
        val id = call.getInt("id") ?: 0
        val title = call.getString("title") ?: "Daybook reminder"
        val triggerAt = call.getLong("triggerAtMs") ?: System.currentTimeMillis() + 1000L
        if (id <= 0) {
            call.reject("Invalid notification id.")
            return
        }
        val mode = ReminderScheduler.schedule(context, id, title, triggerAt)
        call.resolve(JSObject().put("scheduled", true).put("mode", mode))
    }

    @PluginMethod
    fun cancelNotification(call: PluginCall) {
        val id = call.getInt("id") ?: 0
        if (id > 0) {
            ReminderScheduler.cancel(context, id)
        }
        call.resolve(JSObject().put("cancelled", id > 0))
    }

    @PluginMethod
    fun syncScheduledReminders(call: PluginCall) {
        val reminders = call.getArray("reminders") ?: JSArray()
        val (count, mode) = ReminderScheduler.syncAll(context, reminders)
        call.resolve(
            JSObject()
                .put("scheduledCount", count)
                .put("mode", mode),
        )
    }

    @PluginMethod
    fun getKeystoreStatus(call: PluginCall) {
        val ready = KeystoreHelper.ensureKeyExists()
        call.resolve(
            JSObject()
                .put("ready", ready)
                .put("backupExcluded", true)
                .put("alias", KeystoreHelper.KEY_ALIAS),
        )
    }

    @PluginMethod
    fun getLlmStatus(call: PluginCall) {
        val file = ModelStore.activeModel(context)
        val sizeMb = file?.let { Math.round((it.length() / (1024.0 * 1024.0)) * 10.0) / 10.0 }
        call.resolve(
            JSObject()
                .put("available", true)
                .put("modelInstalled", file != null)
                .put("modelName", file?.name ?: JSObject.NULL)
                .put("modelSizeMb", sizeMb ?: JSObject.NULL)
                .put("backend", llmRunner.backend ?: ""),
        )
    }

    @PluginMethod
    fun parseWithLlm(call: PluginCall) {
        val prompt = call.getString("prompt")
        if (prompt.isNullOrBlank()) {
            call.reject("Text is empty.")
            return
        }
        scope.launch {
            try {
                val system = call.getString("system")
                val patient = call.getBoolean("patient") ?: false
                val answer = if (system == null) {
                    llmRunner.ask(prompt, patient = patient)
                } else {
                    val stream = call.getString("stream")
                    var shownAt = 0L
                    llmRunner.ask(prompt, system, (call.getInt("maxTokens") ?: 400).coerceIn(8, 1200), patient) { soFar ->
                        val now = System.currentTimeMillis()
                        if (stream != null && now - shownAt > 120) {
                            shownAt = now
                            notifyListeners("aiText", JSObject().put("id", stream).put("text", soFar))
                        }
                    }
                }
                call.resolve(
                    JSObject()
                        .put("output", answer.text)
                        .put("backend", answer.backend)
                        .put("loadMs", answer.loadMs)
                        .put("answerMs", answer.answerMs),
                )
            } catch (ex: Exception) {
                call.reject(ex.message ?: "On-device model failed; use built-in rules.")
            }
        }
    }

    private fun aiState(): JSObject = JSObject(ModelStore.state(context, llmRunner.backend).toString())

    @PluginMethod
    fun getLocalAiState(call: PluginCall) = call.resolve(aiState())

    /** The app sends the model's details, so a new model needs no new Android code. */
    @PluginMethod
    fun startModelDownload(call: PluginCall) {
        val spec = ModelStore.readSpec(call.getObject("spec"))
        if (spec == null) {
            call.reject("That model cannot be downloaded safely.")
            return
        }
        beginDownload(spec, call.getBoolean("wifiOnly") ?: true)
        call.resolve(aiState())
    }

    private fun beginDownload(spec: ModelStore.Spec, wifiOnly: Boolean) {
        val kept = ModelStore.partFile(context, spec.fileName).length()
        if (!ModelStore.hasEnoughSpace(context, spec.sizeBytes, kept)) {
            ModelStore.saveTransfer(
                context, "error", spec, kept, wifiOnly, "no_space", "Not enough free storage on this phone.",
            )
            return
        }
        ModelStore.saveTransfer(context, "downloading", spec, kept, wifiOnly)
        ModelDownloadWorker.enqueue(context, spec, wifiOnly)
    }

    @PluginMethod
    fun pauseModelDownload(call: PluginCall) {
        val spec = ModelStore.currentSpec(context)
        ModelDownloadWorker.pause(context)
        if (spec != null) {
            val kept = ModelStore.partFile(context, spec.fileName).length()
            ModelStore.saveTransfer(context, "paused", spec, kept, ModelStore.wifiOnly(context))
        }
        call.resolve(aiState())
    }

    @PluginMethod
    fun resumeModelDownload(call: PluginCall) {
        val spec = ModelStore.currentSpec(context)
        if (spec == null) {
            call.reject("No paused download to resume.")
            return
        }
        beginDownload(spec, call.getBoolean("wifiOnly") ?: ModelStore.wifiOnly(context))
        call.resolve(aiState())
    }

    @PluginMethod
    fun cancelModelDownload(call: PluginCall) {
        ModelDownloadWorker.cancel(context)
        call.resolve(aiState())
    }

    /** Switches Chat to another model on this phone. */
    @PluginMethod
    fun useLocalModel(call: PluginCall) {
        val fileName = call.getString("fileName") ?: ""
        scope.launch {
            llmRunner.release()
            if (ModelStore.use(context, fileName)) call.resolve(aiState()) else call.reject("That model is not on this phone.")
        }
    }

    @PluginMethod
    fun removeLocalModel(call: PluginCall) {
        val fileName = call.getString("fileName")
        scope.launch {
            llmRunner.release()
            ModelStore.remove(context, fileName)
            call.resolve(aiState())
        }
    }

    @PluginMethod
    fun pickLocalModelFile(call: PluginCall) {
        val launcher = modelFileLauncher
        if (launcher == null || pendingModelFileCall != null) {
            call.reject("File picker is not ready.")
            return
        }
        pendingModelFileCall = call
        activity.runOnUiThread {
            try {
                launcher.launch(arrayOf("*/*"))
            } catch (ex: Exception) {
                pendingModelFileCall = null
                call.reject(ex.message ?: "Could not open file picker.")
            }
        }
    }

    @PluginMethod
    fun setChatOpen(call: PluginCall) {
        val open = call.getBoolean("open") ?: false
        llmRunner.setChatOpen(open)
        call.resolve(JSObject().put("ok", true))
    }

    @PluginMethod
    fun getLocationPermissions(call: PluginCall) {
        val fg = if (GeofenceHelper.hasForegroundLocation(context)) "granted" else "denied"
        val bg = if (GeofenceHelper.hasBackgroundLocation(context)) "granted" else "denied"
        call.resolve(
            JSObject()
                .put("foreground", fg)
                .put("background", bg),
        )
    }

    @PluginMethod
    fun requestForegroundLocation(call: PluginCall) {
        if (GeofenceHelper.hasForegroundLocation(context)) {
            call.resolve(JSObject().put("permission", "granted"))
            return
        }
        val launcher = foregroundLocationLauncher
        if (launcher == null || pendingLocationCall != null) {
            call.reject("Location permission launcher is not ready.")
            return
        }
        pendingLocationCall = call
        activity.runOnUiThread {
            launcher.launch(
                arrayOf(
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION,
                ),
            )
        }
    }

    @PluginMethod
    fun requestBackgroundLocation(call: PluginCall) {
        if (!GeofenceHelper.hasForegroundLocation(context)) {
            call.resolve(JSObject().put("permission", "denied"))
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || GeofenceHelper.hasBackgroundLocation(context)) {
            call.resolve(JSObject().put("permission", "granted"))
            return
        }
        val launcher = backgroundLocationLauncher
        if (launcher == null || pendingLocationCall != null) {
            call.reject("Background permission launcher is not ready.")
            return
        }
        pendingLocationCall = call
        activity.runOnUiThread {
            launcher.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        }
    }

    @PluginMethod
    fun syncGeofences(call: PluginCall) {
        val places = call.getArray("places") ?: JSArray()
        val count = GeofenceHelper.syncPlaces(context, places)
        call.resolve(JSObject().put("registeredCount", count))
    }

    @PluginMethod
    fun clearGeofences(call: PluginCall) {
        GeofenceHelper.clearAll(context)
        call.resolve(JSObject().put("cleared", true))
    }

    @PluginMethod
    fun getEmailConnectionStatus(call: PluginCall) {
        call.resolve(JSObject(EmailHelper.statusJson(context).toString()))
    }

    @PluginMethod
    fun connectGoogleEmail(call: PluginCall) {
        if (BuildConfig.GOOGLE_OAUTH_CLIENT_ID.isBlank()) {
            call.resolve(
                JSObject()
                    .put("provider", "none")
                    .put("connected", false)
                    .put("errorCode", "not_configured"),
            )
            return
        }
        val launcher = googleAuthLauncher
        if (launcher == null || pendingGoogleAuthCall != null) {
            call.reject("Google sign-in launcher is not ready.")
            return
        }
        val request = AuthorizationRequest.builder()
            .setRequestedScopes(listOf(Scope(EmailHelper.GMAIL_READONLY_SCOPE)))
            .build()
        pendingGoogleAuthCall = call
        Identity.getAuthorizationClient(activity)
            .authorize(request)
            .addOnSuccessListener { result ->
                if (result.hasResolution()) {
                    val pendingIntent = result.pendingIntent
                    if (pendingIntent == null) {
                        pendingGoogleAuthCall = null
                        call.resolve(
                            JSObject()
                                .put("provider", "none")
                                .put("connected", false)
                                .put("errorCode", "permission_denied"),
                        )
                        return@addOnSuccessListener
                    }
                    launcher.launch(
                        IntentSenderRequest.Builder(pendingIntent.intentSender).build(),
                    )
                } else {
                    pendingGoogleAuthCall = null
                    val token = result.accessToken
                    if (token.isNullOrBlank()) {
                        call.resolve(
                            JSObject()
                                .put("provider", "none")
                                .put("connected", false)
                                .put("errorCode", "permission_denied"),
                        )
                        return@addOnSuccessListener
                    }
                    val secret = JSONObject().put("accessToken", token).toString()
                    EmailHelper.saveSecret(context, "google", "Google account", secret)
                    call.resolve(JSObject(EmailHelper.statusJson(context).toString()))
                }
            }
            .addOnFailureListener {
                pendingGoogleAuthCall = null
                call.resolve(
                    JSObject()
                        .put("provider", "none")
                        .put("connected", false)
                        .put("errorCode", "permission_denied"),
                )
            }
    }

    @PluginMethod
    fun connectImapEmail(call: PluginCall) {
        val host = call.getString("host")?.trim() ?: ""
        val port = call.getInt("port") ?: 993
        val username = call.getString("username")?.trim() ?: ""
        val password = EmailHelper.tidyPassword(host, call.getString("password") ?: "")
        if (host.isBlank() || username.isBlank() || password.isBlank() || port !in 1..65535) {
            call.resolve(
                JSObject()
                    .put("provider", "none")
                    .put("connected", false)
                    .put("errorCode", "wrong_password"),
            )
            return
        }
        scope.launch {
            val err = EmailHelper.verifyImapLogin(host, port, username, password)
            if (err != null) {
                call.resolve(
                    JSObject()
                        .put("provider", "none")
                        .put("connected", false)
                        .put("errorCode", err),
                )
                return@launch
            }
            val secret = JSONObject()
                .put("host", host)
                .put("port", port)
                .put("username", username)
                .put("password", password)
                .toString()
            EmailHelper.saveSecret(context, "imap", username, secret)
            call.resolve(JSObject(EmailHelper.statusJson(context).toString()))
        }
    }

    @PluginMethod
    fun disconnectEmail(call: PluginCall) {
        val secret = EmailHelper.readSecret(context)
        val token = secret?.optString("accessToken", "")
        if (!token.isNullOrBlank()) {
            try {
                Identity.getAuthorizationClient(activity)
                    .clearToken(ClearTokenRequest.builder().setToken(token).build())
            } catch (_: Exception) {
                // Local secret is still removed below.
            }
        }
        EmailHelper.clearAll(context)
        call.resolve(JSObject().put("disconnected", true))
    }

    @PluginMethod
    fun searchEmail(call: PluginCall) {
        val query = call.getString("query")?.trim() ?: ""
        val maxResults = call.getInt("maxResults") ?: 5
        val status = EmailHelper.statusJson(context)
        val provider = status.optString("provider", "none")
        val secret = EmailHelper.readSecret(context)
        if (!status.optBoolean("connected", false) || secret == null) {
            call.resolve(
                JSObject()
                    .put("ok", false)
                    .put("errorCode", if (secret == null) "not_connected" else "auth_expired"),
            )
            return
        }
        scope.launch {
            val (err, messages) = if (provider == "google") {
                val token = secret.optString("accessToken", "")
                if (token.isBlank()) {
                    "auth_expired" to JSONArray()
                } else {
                    EmailHelper.searchGmailReadOnly(token, query, maxResults)
                }
            } else {
                EmailHelper.searchImapReadOnly(
                    secret.optString("host"),
                    secret.optInt("port", 993),
                    secret.optString("username"),
                    secret.optString("password"),
                    query,
                    maxResults,
                )
            }
            if (err != null) {
                if (err == "auth_expired" && provider == "google") {
                    val stale = secret.optString("accessToken", "")
                    if (stale.isNotBlank()) {
                        try {
                            Identity.getAuthorizationClient(activity)
                                .clearToken(ClearTokenRequest.builder().setToken(stale).build())
                        } catch (_: Exception) {
                            // Ignore cache clear failure.
                        }
                    }
                }
                call.resolve(JSObject().put("ok", false).put("errorCode", err))
                return@launch
            }
            call.resolve(
                JSObject()
                    .put("ok", true)
                    .put("messages", JSArray(messages.toString())),
            )
        }
    }

    @PluginMethod
    fun consumeSharedText(call: PluginCall) {
        val text = MainActivity.consumeSharedText()
        call.resolve(JSObject().put("text", text ?: JSObject.NULL))
    }

    @PluginMethod
    fun sendLightsOffNotification(call: PluginCall) {
        val title = call.getString("title") ?: LightsNotificationHelper.DEFAULT_TITLE
        val body = call.getString("body") ?: LightsNotificationHelper.DEFAULT_BODY
        val channelId = call.getString("channelId") ?: LightsNotificationHelper.CHANNEL_ID
        val sent = LightsNotificationHelper.sendLightsOffSignal(context, title, body, channelId)
        call.resolve(
            JSObject()
                .put("sent", sent)
                .put("signalId", "lights-${System.currentTimeMillis()}"),
        )
    }

    @PluginMethod
    fun connectGoogleSheets(call: PluginCall) {
        if (BuildConfig.GOOGLE_OAUTH_CLIENT_ID.isBlank()) {
            call.resolve(
                JSObject()
                    .put("connected", false)
                    .put("errorCode", "not_configured"),
            )
            return
        }
        val launcher = sheetsAuthLauncher
        if (launcher == null || pendingSheetsAuthCall != null) {
            call.reject("Google Sheets sign-in launcher is not ready.")
            return
        }
        val request = AuthorizationRequest.builder()
            .setRequestedScopes(listOf(Scope(SheetsHelper.SHEETS_READONLY_SCOPE)))
            .build()
        pendingSheetsAuthCall = call
        Identity.getAuthorizationClient(activity)
            .authorize(request)
            .addOnSuccessListener { result ->
                if (result.hasResolution()) {
                    val pendingIntent = result.pendingIntent
                    if (pendingIntent == null) {
                        pendingSheetsAuthCall = null
                        call.resolve(
                            JSObject()
                                .put("connected", false)
                                .put("errorCode", "permission_denied"),
                        )
                        return@addOnSuccessListener
                    }
                    launcher.launch(
                        IntentSenderRequest.Builder(pendingIntent.intentSender).build(),
                    )
                } else {
                    pendingSheetsAuthCall = null
                    val token = result.accessToken
                    if (token.isNullOrBlank()) {
                        call.resolve(
                            JSObject()
                                .put("connected", false)
                                .put("errorCode", "permission_denied"),
                        )
                        return@addOnSuccessListener
                    }
                    SheetsHelper.saveToken(context, token)
                    call.resolve(JSObject().put("connected", true))
                }
            }
            .addOnFailureListener {
                pendingSheetsAuthCall = null
                call.resolve(
                    JSObject()
                        .put("connected", false)
                        .put("errorCode", "permission_denied"),
                )
            }
    }

    @PluginMethod
    fun readGoogleSheet(call: PluginCall) {
        val spreadsheetId = call.getString("spreadsheetId")?.trim() ?: ""
        val sheetName = call.getString("sheetName")?.trim()
        if (spreadsheetId.isBlank()) {
            call.resolve(JSObject().put("ok", false).put("errorCode", "not_found"))
            return
        }
        val token = SheetsHelper.readToken(context)
        if (token.isNullOrBlank()) {
            call.resolve(JSObject().put("ok", false).put("errorCode", "auth_expired"))
            return
        }
        scope.launch {
            try {
                val res = SheetsHelper.readSpreadsheetReadOnly(token, spreadsheetId, sheetName)
                if (res.optString("errorCode") == "auth_expired") {
                    try {
                        Identity.getAuthorizationClient(activity)
                            .clearToken(ClearTokenRequest.builder().setToken(token).build())
                    } catch (_: Exception) {
                        // Ignore cache clear failure.
                    }
                    SheetsHelper.clearToken(context)
                }
                call.resolve(JSObject(res.toString()))
            } catch (_: java.net.UnknownHostException) {
                call.resolve(JSObject().put("ok", false).put("errorCode", "offline"))
            } catch (_: Exception) {
                call.resolve(JSObject().put("ok", false).put("errorCode", "network_error"))
            }
        }
    }

    @PluginMethod
    fun recognizeReceiptText(call: PluginCall) {
        val base64Image = call.getString("base64Image") ?: ""
        if (base64Image.isBlank()) {
            call.resolve(
                JSObject()
                    .put("ok", false)
                    .put("message", "No receipt image was provided."),
            )
            return
        }
        MoneyHelper.recognizeReceiptBase64(base64Image) { ok, textOrError ->
            if (ok) {
                call.resolve(JSObject().put("ok", true).put("text", textOrError))
            } else {
                call.resolve(JSObject().put("ok", false).put("message", textOrError))
            }
        }
    }

    @PluginMethod
    fun authenticateMoneyLock(call: PluginCall) {
        val title = call.getString("title") ?: "Unlock Money"
        val subtitle = call.getString("subtitle") ?: "Confirm with fingerprint, face, or PIN."
        if (pendingMoneyLockCall != null) {
            call.resolve(
                JSObject()
                    .put("authenticated", false)
                    .put("errorCode", "failed"),
            )
            return
        }
        pendingMoneyLockCall = call
        activity.runOnUiThread {
            MoneyHelper.authenticateDeviceCredential(
                activity = activity,
                title = title,
                subtitle = subtitle,
                onComplete = { authenticated, errorCode ->
                    val activeCall = pendingMoneyLockCall ?: return@authenticateDeviceCredential
                    pendingMoneyLockCall = null
                    val obj = JSObject().put("authenticated", authenticated)
                    if (errorCode != null) obj.put("errorCode", errorCode)
                    activeCall.resolve(obj)
                },
                onLegacyIntent = { intent ->
                    val launcher = moneyLockLauncher
                    if (launcher == null) {
                        val activeCall = pendingMoneyLockCall ?: return@authenticateDeviceCredential
                        pendingMoneyLockCall = null
                        activeCall.resolve(
                            JSObject()
                                .put("authenticated", false)
                                .put("errorCode", "unavailable"),
                        )
                    } else {
                        launcher.launch(intent)
                    }
                },
            )
        }
    }
}
