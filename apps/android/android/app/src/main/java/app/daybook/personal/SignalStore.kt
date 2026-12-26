package app.daybook.personal

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Encrypted, backup-excluded waiting list between the listener and the app. */
object SignalStore {
    private const val PREFS = "daybook_phone"
    private const val KEY_APPS = "apps"
    private const val KEY_IV = "queue_iv"
    private const val KEY_DATA = "queue_data"
    private const val MAX = 60
    private const val KEEP_MS = 3 * 86_400_000L

    val SECRET = Regex(
        "\\b(?:TAN|PIN|OTP|passcode|password|passwort|kennwort|einmalcode|sicherheitscode|" +
            "verification code|security code|bestätigungscode|freigabecode|login code)\\b",
        RegexOption.IGNORE_CASE,
    )

    /** Banks end payment messages with "Never share your OTP or PIN". That warning is not a code. */
    private val WARNING = Regex(
        "\\b(?:never|do not|don't|please do not)\\s+(?:ever\\s+)?(?:share|disclose|tell|give)\\b[^.!\\n\\d]{0,80}+(?!\\d)",
        RegexOption.IGNORE_CASE,
    )

    fun hasSecret(text: String) = SECRET.containsMatchIn(text.replace(WARNING, " "))

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun chosenApps(context: Context): Set<String> =
        prefs(context).getStringSet(KEY_APPS, emptySet()) ?: emptySet()

    fun setChosenApps(context: Context, apps: Set<String>) {
        prefs(context).edit().putStringSet(KEY_APPS, apps).apply()
    }

    @Synchronized
    fun read(context: Context): JSONArray {
        val iv = prefs(context).getString(KEY_IV, null) ?: return JSONArray()
        val data = prefs(context).getString(KEY_DATA, null) ?: return JSONArray()
        return try {
            JSONArray(
                String(
                    KeystoreHelper.decrypt(
                        Base64.decode(iv, Base64.NO_WRAP),
                        Base64.decode(data, Base64.NO_WRAP),
                    ),
                    Charsets.UTF_8,
                ),
            )
        } catch (_: Exception) {
            JSONArray()
        }
    }

    @Synchronized
    private fun write(context: Context, items: JSONArray) {
        val (iv, data) = KeystoreHelper.encrypt(items.toString().toByteArray(Charsets.UTF_8))
        prefs(context).edit()
            .putString(KEY_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(KEY_DATA, Base64.encodeToString(data, Base64.NO_WRAP))
            .commit()
    }

    @Synchronized
    fun add(context: Context, app: String, title: String, text: String, at: Long) {
        val day = at / 86_400_000L
        val id = MessageDigest.getInstance("SHA-256")
            .digest("$app|$title|$text|$day".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }.take(24)
        val now = System.currentTimeMillis()
        val old = read(context)
        val kept = (0 until old.length()).mapNotNull { old.optJSONObject(it) }
            .filter { now - it.optLong("at") < KEEP_MS }
        // Apps often post the same notification again when it is updated.
        if (kept.any { it.optString("id") == id }) return
        val next = JSONArray()
        kept.takeLast(MAX - 1).forEach { next.put(it) }
        next.put(
            JSONObject().put("id", id).put("app", app).put("title", title)
                .put("text", text).put("at", at),
        )
        write(context, next)
    }

    @Synchronized
    fun remove(context: Context, ids: Set<String>) {
        val old = read(context)
        val next = JSONArray()
        for (i in 0 until old.length()) {
            val item = old.optJSONObject(i) ?: continue
            if (item.optString("id") !in ids) next.put(item)
        }
        write(context, next)
    }
}
