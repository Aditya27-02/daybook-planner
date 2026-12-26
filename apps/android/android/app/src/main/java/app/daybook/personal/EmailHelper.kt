package app.daybook.personal

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.net.URLEncoder
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * Stores email tokens and IMAP app passwords encrypted via Android Keystore
 * inside backup-excluded SharedPreferences (`daybook_email_secrets.xml`).
 * Never synced, never logged, and never persisted to WebView storage.
 *
 * Official docs:
 * - https://developer.android.com/identity/authorization
 * - https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
 */
object EmailHelper {
    const val GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
    private const val PREFS = "daybook_email_secrets"
    private const val KEY_PROVIDER = "provider"
    private const val KEY_HINT = "hint"
    private const val KEY_CONNECTED_AT = "connected_at"
    private const val KEY_SECRET_IV = "secret_iv"
    private const val KEY_SECRET_DATA = "secret_data"
    private const val RECONNECT_MS = 6.5 * 86_400_000L

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun saveSecret(
        context: Context,
        provider: String,
        hint: String,
        secretJson: String,
    ) {
        val (iv, ciphertext) = KeystoreHelper.encrypt(secretJson.toByteArray(Charsets.UTF_8))
        prefs(context).edit()
            .putString(KEY_PROVIDER, provider)
            .putString(KEY_HINT, hint)
            .putString(KEY_CONNECTED_AT, java.time.Instant.now().toString())
            .putString(KEY_SECRET_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(KEY_SECRET_DATA, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .apply()
    }

    fun readSecret(context: Context): JSONObject? {
        val p = prefs(context)
        val ivB64 = p.getString(KEY_SECRET_IV, null) ?: return null
        val dataB64 = p.getString(KEY_SECRET_DATA, null) ?: return null
        return try {
            val iv = Base64.decode(ivB64, Base64.NO_WRAP)
            val data = Base64.decode(dataB64, Base64.NO_WRAP)
            JSONObject(String(KeystoreHelper.decrypt(iv, data), Charsets.UTF_8))
        } catch (_: Exception) {
            null
        }
    }

    fun clearAll(context: Context) {
        prefs(context).edit().clear().apply()
    }

    fun statusJson(context: Context): JSONObject {
        val p = prefs(context)
        val provider = p.getString(KEY_PROVIDER, "none") ?: "none"
        val connectedAt = p.getString(KEY_CONNECTED_AT, null)
        val hint = p.getString(KEY_HINT, null)
        val secret = readSecret(context)
        val connected = provider != "none" && secret != null
        val out = JSONObject()
            .put("provider", if (connected) provider else "none")
            .put("connected", connected)
            .put("googleReady", BuildConfig.GOOGLE_OAUTH_CLIENT_ID.isNotBlank())
        if (hint != null && connected) out.put("accountHint", hint)
        if (connectedAt != null && connected) {
            out.put("connectedAt", connectedAt)
            if (provider == "google") {
                try {
                    val ageMs =
                        System.currentTimeMillis() - java.time.Instant.parse(connectedAt).toEpochMilli()
                    if (ageMs >= RECONNECT_MS) {
                        out.put("needsReconnect", true)
                    }
                } catch (_: Exception) {
                    // Ignore malformed timestamp.
                }
            }
        }
        return out
    }

    /** Read-only Gmail REST search using `gmail.readonly`. Uses HTTP GET only
     *  so messages are never modified or marked as read, and keeps no copies. */
    fun searchGmailReadOnly(
        accessToken: String,
        query: String,
        maxResults: Int = 5,
    ): Pair<String?, JSONArray> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val limit = maxResults.coerceIn(1, 10)
        val listUrl =
            URL("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=$limit&q=$encoded")
        val listConn = (listUrl.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Authorization", "Bearer $accessToken")
        }
        val listCode = listConn.responseCode
        if (listCode == 401) {
            return "auth_expired" to JSONArray()
        }
        if (listCode == 403) {
            return "permission_denied" to JSONArray()
        }
        if (listCode !in 200..299) {
            return "network_error" to JSONArray()
        }
        val listBody = listConn.inputStream.bufferedReader().use { it.readText() }
        val ids = JSONObject(listBody).optJSONArray("messages") ?: JSONArray()
        val messages = JSONArray()
        for (i in 0 until minOf(ids.length(), limit)) {
            val id = ids.optJSONObject(i)?.optString("id") ?: continue
            val msgUrl =
                URL("https://gmail.googleapis.com/gmail/v1/users/me/messages/$id?format=full")
            val msgConn = (msgUrl.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 10_000
                setRequestProperty("Authorization", "Bearer $accessToken")
            }
            if (msgConn.responseCode !in 200..299) continue
            val raw = msgConn.inputStream.bufferedReader().use { it.readText() }
            val parsed = parseGmailMessage(id, JSONObject(raw))
            messages.put(parsed)
        }
        return null to messages
    }

    private fun parseGmailMessage(id: String, msg: JSONObject): JSONObject {
        val payload = msg.optJSONObject("payload")
        val headers = payload?.optJSONArray("headers") ?: JSONArray()
        var subject = ""
        var from = ""
        var date = ""
        for (i in 0 until headers.length()) {
            val h = headers.optJSONObject(i) ?: continue
            when (h.optString("name").lowercase()) {
                "subject" -> subject = h.optString("value")
                "from" -> from = h.optString("value")
                "date" -> date = h.optString("value")
            }
        }
        val body = extractPlainText(payload) ?: msg.optString("snippet", "")
        return JSONObject()
            .put("id", id)
            .put("subject", subject.take(500))
            .put("from", from.take(300))
            .put("date", date.take(100))
            .put("body", body.take(100_000))
            .put("source", "gmail")
    }

    private fun extractPlainText(part: JSONObject?): String? {
        if (part == null) return null
        val mime = part.optString("mimeType")
        val bodyData = part.optJSONObject("body")?.optString("data")
        if (mime == "text/plain" && !bodyData.isNullOrBlank()) {
            return try {
                val decoded = Base64.decode(bodyData, Base64.URL_SAFE or Base64.NO_WRAP)
                String(decoded, Charsets.UTF_8)
            } catch (_: Exception) {
                null
            }
        }
        val parts = part.optJSONArray("parts") ?: return null
        for (i in 0 until parts.length()) {
            val found = extractPlainText(parts.optJSONObject(i))
            if (!found.isNullOrBlank()) return found
        }
        return null
    }

    private fun isGmail(host: String) = host.endsWith("gmail.com", true) || host.endsWith("googlemail.com", true)

    /** Google shows an app password in groups of four; the spaces do not belong to it. */
    fun tidyPassword(host: String, password: String): String =
        if (isGmail(host)) password.filterNot { it.isWhitespace() } else password

    private fun <T> withServer(host: String, port: Int, work: (ImapClient) -> T): T {
        val plain = Socket()
        plain.connect(InetSocketAddress(host, port), 10_000)
        val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
        return (factory.createSocket(plain, host, port, true) as SSLSocket).use { socket ->
            // Without this, any server with some valid certificate could collect the password.
            socket.sslParameters = socket.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            socket.soTimeout = 15_000
            socket.startHandshake()
            work(ImapClient(socket.inputStream, socket.outputStream))
        }
    }

    /** Null when the sign-in works, otherwise an error code. */
    fun verifyImapLogin(host: String, port: Int, username: String, password: String): String? = try {
        withServer(host, port) { client -> client.login(username, password).also { client.logout() } }
    } catch (_: java.net.UnknownHostException) {
        "offline"
    } catch (_: java.io.IOException) {
        "network_error"
    }

    /** Finds mails and hands them over undecoded: the app reads them, no copy is kept. */
    fun searchImapReadOnly(
        host: String,
        port: Int,
        username: String,
        password: String,
        query: String,
        maxResults: Int = 5,
    ): Pair<String?, JSONArray> = try {
        withServer(host, port) { client ->
            val problem = client.login(username, password)
            val mails = if (problem == null) client.search(query, maxResults.coerceIn(1, 10), isGmail(host)) else null
            client.logout()
            val out = JSONArray()
            mails?.forEach {
                out.put(
                    JSONObject().put("id", "imap-${it.uid}").put("source", "imap")
                        .put("raw", String(it.raw, Charsets.ISO_8859_1)),
                )
            }
            (problem ?: if (mails == null) "network_error" else null) to out
        }
    } catch (_: java.net.UnknownHostException) {
        "offline" to JSONArray()
    } catch (_: java.io.IOException) {
        "network_error" to JSONArray()
    }
}
