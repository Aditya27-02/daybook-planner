package app.daybook.personal

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Read-only Google Sheets helper (scope `spreadsheets.readonly` only).
 * Stores OAuth access tokens encrypted via Android Keystore inside
 * backup-excluded SharedPreferences (`daybook_sheets_secrets.xml`).
 * Never writes to sheets, never logs tokens, and never syncs credentials.
 *
 * Official docs:
 * - https://developer.android.com/identity/authorization
 * - https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get
 */
object SheetsHelper {
    const val SHEETS_READONLY_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly"
    private const val PREFS = "daybook_sheets_secrets"
    private const val KEY_IV = "token_iv"
    private const val KEY_DATA = "token_data"

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun saveToken(context: Context, token: String) {
        val (iv, ciphertext) = KeystoreHelper.encrypt(token.toByteArray(Charsets.UTF_8))
        prefs(context).edit()
            .putString(KEY_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
            .putString(KEY_DATA, Base64.encodeToString(ciphertext, Base64.NO_WRAP))
            .apply()
    }

    fun readToken(context: Context): String? {
        val p = prefs(context)
        val ivB64 = p.getString(KEY_IV, null) ?: return null
        val dataB64 = p.getString(KEY_DATA, null) ?: return null
        return try {
            val iv = Base64.decode(ivB64, Base64.NO_WRAP)
            val data = Base64.decode(dataB64, Base64.NO_WRAP)
            String(KeystoreHelper.decrypt(iv, data), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun clearToken(context: Context) {
        prefs(context).edit().clear().apply()
    }

    /** Fetches spreadsheet metadata and cell values using HTTP GET only. */
    fun readSpreadsheetReadOnly(
        accessToken: String,
        spreadsheetId: String,
        requestedSheet: String? = null,
    ): JSONObject {
        val safeId = URLEncoder.encode(spreadsheetId, "UTF-8")
        val metaUrl =
            URL("https://sheets.googleapis.com/v4/spreadsheets/$safeId?fields=properties.title,sheets.properties.title")
        val metaConn = (metaUrl.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Authorization", "Bearer $accessToken")
        }
        val metaCode = metaConn.responseCode
        if (metaCode == 401) return errorJson("auth_expired")
        if (metaCode == 403) return errorJson("permission_denied")
        if (metaCode == 404) return errorJson("not_found")
        if (metaCode !in 200..299) return errorJson("network_error")

        val metaBody = JSONObject(metaConn.inputStream.bufferedReader().use { it.readText() })
        val title = metaBody.optJSONObject("properties")?.optString("title") ?: "Google Sheet"
        val sheetsArr = metaBody.optJSONArray("sheets") ?: JSONArray()
        val sheetNames = JSONArray()
        var firstSheet = ""
        for (i in 0 until sheetsArr.length()) {
            val sheetTitle = sheetsArr.optJSONObject(i)
                ?.optJSONObject("properties")
                ?.optString("title")
                ?: continue
            if (sheetTitle.isNotBlank()) {
                sheetNames.put(sheetTitle)
                if (firstSheet.isEmpty()) firstSheet = sheetTitle
            }
        }
        val selectedSheet =
            if (!requestedSheet.isNullOrBlank()) requestedSheet else firstSheet
        if (selectedSheet.isBlank()) return errorJson("not_found")

        val escapedRange = "'${selectedSheet.replace("'", "''")}'!A1:Z5001"
        val encodedRange = URLEncoder.encode(escapedRange, "UTF-8")
        val valuesUrl =
            URL("https://sheets.googleapis.com/v4/spreadsheets/$safeId/values/$encodedRange")
        val valuesConn = (valuesUrl.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 20_000
            setRequestProperty("Authorization", "Bearer $accessToken")
        }
        val valuesCode = valuesConn.responseCode
        if (valuesCode == 401) return errorJson("auth_expired")
        if (valuesCode == 403) return errorJson("permission_denied")
        if (valuesCode == 404) return errorJson("not_found")
        if (valuesCode !in 200..299) return errorJson("network_error")

        val valuesBody = JSONObject(valuesConn.inputStream.bufferedReader().use { it.readText() })
        val rows = valuesBody.optJSONArray("values") ?: JSONArray()
        return JSONObject()
            .put("ok", true)
            .put("title", title)
            .put("sheetNames", sheetNames)
            .put("selectedSheet", selectedSheet)
            .put("rows", rows)
    }

    private fun errorJson(code: String): JSONObject =
        JSONObject().put("ok", false).put("errorCode", code)
}
