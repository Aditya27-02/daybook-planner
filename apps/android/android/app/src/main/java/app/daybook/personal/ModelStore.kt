package app.daybook.personal

import android.app.ActivityManager
import android.content.Context
import android.net.Uri
import android.os.StatFs
import android.provider.OpenableColumns
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.URI
import java.security.MessageDigest
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

/**
 * AI model files in private storage (excluded from Android backup): which ones
 * are here, which one answers, and how a download is going. The list of models
 * on offer is not kept here: the app sends the details of the one to fetch.
 */
object ModelStore {
    private const val PREFS_NAME = "daybook_ai_model"
    private const val MIN_HEADROOM_BYTES = 256L * 1024L * 1024L
    private const val MAX_MODEL_BYTES = 12L * 1024L * 1024L * 1024L
    const val MAX_REDIRECTS = 6

    /** Details of one model file, sent by the app and checked here. */
    data class Spec(
        val id: String,
        val name: String,
        val fileName: String,
        val licence: String,
        val url: String,
        val sizeBytes: Long,
        val sha256: String,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("id", id).put("name", name).put("fileName", fileName).put("licence", licence)
            .put("url", url).put("sizeBytes", sizeBytes).put("sha256", sha256)
    }

    /** Null unless every detail is safe: only a pinned Hugging Face file with a fingerprint. */
    fun readSpec(json: JSONObject?): Spec? {
        if (json == null) return null
        val spec = Spec(
            id = json.optString("id").take(300),
            name = json.optString("name").take(120),
            fileName = json.optString("fileName"),
            licence = json.optString("licence").take(60),
            url = json.optString("url"),
            sizeBytes = json.optLong("sizeBytes"),
            sha256 = json.optString("sha256").lowercase(),
        )
        val address = runCatching { URI(spec.url) }.getOrNull() ?: return null
        val safe = spec.id.isNotBlank() && spec.name.isNotBlank() &&
            Regex("[A-Za-z0-9][\\w.-]{0,150}").matches(spec.fileName) &&
            LocalModelEngines.supports(spec.fileName) &&
            address.scheme == "https" && address.host == "huggingface.co" &&
            address.userInfo == null && address.port == -1 &&
            Regex(".*/resolve/[0-9a-f]{40}/.*").matches(spec.url) &&
            spec.sizeBytes in 1..MAX_MODEL_BYTES &&
            Regex("[0-9a-f]{64}").matches(spec.sha256)
        return if (safe) spec else null
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun modelsDir(context: Context): File = File(context.filesDir, "models").apply { mkdirs() }

    fun partFile(context: Context, fileName: String): File = File(modelsDir(context), "$fileName.part")

    // --- Installed models ---

    private fun details(context: Context): JSONObject =
        runCatching { JSONObject(prefs(context).getString("installed", null) ?: "{}") }.getOrDefault(JSONObject())

    private fun files(context: Context): List<File> =
        modelsDir(context).listFiles()
            ?.filter { it.isFile && it.length() > 0L && LocalModelEngines.supports(it.name) }
            ?.sortedBy { it.name }
            ?: emptyList()

    fun activeModel(context: Context): File? {
        val all = files(context)
        val chosen = prefs(context).getString("active", null)
        return all.firstOrNull { it.name == chosen } ?: all.firstOrNull()
    }

    fun use(context: Context, fileName: String): Boolean {
        if (files(context).none { it.name == fileName }) return false
        LiteRtEngine.forgetFailures(context)
        prefs(context).edit().putString("active", fileName).commit()
        return true
    }

    fun remove(context: Context, fileName: String?) {
        val known = details(context)
        files(context).filter { fileName == null || it.name == fileName }.forEach {
            it.delete()
            known.remove(it.name)
        }
        // The engine keeps prepared copies beside the model; they are useless without it.
        context.cacheDir.listFiles()?.filter { it.isFile && it.name.contains(".litertlm") }?.forEach {
            if (fileName == null || it.name.contains(fileName)) it.delete()
        }
        prefs(context).edit().putString("installed", known.toString()).commit()
    }

    /** Moves a finished file into place and starts using it. Older models stay. */
    fun install(context: Context, part: File, fileName: String, id: String, name: String, licence: String?, verified: Boolean) {
        val target = File(modelsDir(context), fileName)
        if (target.exists()) target.delete()
        if (!part.renameTo(target)) {
            part.delete()
            throw IllegalStateException("Could not save the model file in private storage.")
        }
        val known = details(context).put(
            fileName,
            JSONObject().put("id", id).put("name", name).put("licence", licence ?: JSONObject.NULL).put("verified", verified),
        )
        LiteRtEngine.forgetFailures(context)
        prefs(context).edit().putString("installed", known.toString()).putString("active", fileName).commit()
        clearTransfer(context)
    }

    // --- Storage and checks ---

    private fun freeBytes(context: Context): Long =
        runCatching { StatFs(modelsDir(context).absolutePath).availableBytes }.getOrDefault(0L)

    fun hasEnoughSpace(context: Context, requiredBytes: Long, alreadyWritten: Long = 0L): Boolean =
        freeBytes(context) >= (requiredBytes - alreadyWritten).coerceAtLeast(0L) + MIN_HEADROOM_BYTES

    fun deletePartialFiles(context: Context) {
        modelsDir(context).listFiles()?.filter { it.isFile && it.name.endsWith(".part") }?.forEach { it.delete() }
    }

    /** Null when correct, otherwise "size_mismatch" or "hash_mismatch". */
    fun verifyFile(file: File, spec: Spec): String? {
        if (!file.exists() || file.length() != spec.sizeBytes) return "size_mismatch"
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(1024 * 1024)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        val actual = digest.digest().joinToString("") { byte -> "%02x".format(byte) }
        return if (actual == spec.sha256) null else "hash_mismatch"
    }

    // --- The download or copy in progress ---

    fun setStopReason(context: Context, reason: String?) {
        prefs(context).edit().putString("stop_reason", reason).commit()
    }

    fun getStopReason(context: Context): String? = prefs(context).getString("stop_reason", null)

    fun currentSpec(context: Context): Spec? =
        readSpec(runCatching { JSONObject(prefs(context).getString("spec", null) ?: "") }.getOrNull())

    fun saveTransfer(
        context: Context,
        phase: String,
        spec: Spec?,
        bytes: Long,
        wifiOnly: Boolean,
        errorCode: String? = null,
        errorMessage: String? = null,
        name: String? = null,
    ) {
        prefs(context).edit()
            .putString("phase", phase)
            .putString("spec", spec?.toJson()?.toString())
            .putString("name", spec?.name ?: name)
            .putLong("bytes", bytes)
            .putBoolean("wifi_only", wifiOnly)
            .putString("error_code", errorCode)
            .putString("error_message", errorMessage)
            .putString("updated_at", Instant.now().toString())
            .apply()
    }

    fun clearTransfer(context: Context) {
        prefs(context).edit()
            .remove("phase").remove("spec").remove("name").remove("bytes")
            .remove("error_code").remove("error_message")
            .commit()
    }

    fun wifiOnly(context: Context): Boolean = prefs(context).getBoolean("wifi_only", true)

    fun state(context: Context, backend: String?): JSONObject {
        val prefs = prefs(context)
        val known = details(context)
        val active = activeModel(context)
        val installed = JSONArray()
        for (file in files(context)) {
            val info = known.optJSONObject(file.name)
            installed.put(
                JSONObject()
                    .put("fileName", file.name)
                    .put("modelId", info?.optString("id") ?: "custom")
                    .put("name", info?.optString("name") ?: file.name)
                    .put("licence", info?.opt("licence") ?: JSONObject.NULL)
                    .put("sizeBytes", file.length())
                    .put("verified", info?.optBoolean("verified") ?: false)
                    .put("active", file.name == active?.name),
            )
        }
        val memory = ActivityManager.MemoryInfo().also {
            context.getSystemService(ActivityManager::class.java)?.getMemoryInfo(it)
        }
        val phase = prefs.getString("phase", null) ?: if (active != null) "installed" else "not_installed"
        val spec = currentSpec(context)
        val info = active?.let { known.optJSONObject(it.name) }
        val settled = phase == "installed"
        return JSONObject()
            .put("phase", phase)
            .put("modelId", if (settled) info?.optString("id") ?: "custom" else spec?.id ?: JSONObject.NULL)
            .put("modelName", if (settled) info?.optString("name") ?: active?.name else prefs.getString("name", null) ?: JSONObject.NULL)
            .put("fileName", (if (settled) active?.name else spec?.fileName) ?: JSONObject.NULL)
            .put("licence", (if (settled) info?.opt("licence") else spec?.licence) ?: JSONObject.NULL)
            .put("source", if (spec != null) "download" else JSONObject.NULL)
            .put("bytesDownloaded", if (settled) active?.length() ?: 0L else prefs.getLong("bytes", 0L))
            .put("totalBytes", if (settled) active?.length() ?: 0L else spec?.sizeBytes ?: 0L)
            .put("freeBytes", freeBytes(context))
            .put("memoryBytes", memory.totalMem)
            .put("wifiOnly", wifiOnly(context))
            .put("backend", backend ?: JSONObject.NULL)
            .put("verifiedSha256", settled && info?.optBoolean("verified") == true)
            .put("installed", installed)
            .apply {
                prefs.getString("error_code", null)?.let { put("errorCode", it) }
                prefs.getString("error_message", null)?.let { put("errorMessage", it) }
                prefs.getString("updated_at", null)?.let { put("updatedAt", it) }
            }
    }

    /** Copies a model file the user picked. Known files are checked by fingerprint. */
    fun copyPicked(context: Context, uri: Uri, catalog: List<Spec>) {
        val wifiOnly = wifiOnly(context)
        var shownName = "custom-model.litertlm"
        var size = 0L
        runCatching {
            context.contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    if (!cursor.isNull(0)) shownName = cursor.getString(0)
                    if (!cursor.isNull(1)) size = cursor.getLong(1)
                }
            }
        }
        val fileName = shownName.replace(Regex("[^a-zA-Z0-9._-]"), "_").trimStart('.', '-', '_').takeLast(150)
        fun fail(code: String, message: String) =
            saveTransfer(context, "error", null, 0L, wifiOnly, code, message, name = shownName)
        if (!LocalModelEngines.supports(fileName)) {
            fail("invalid_file", "Choose a .litertlm model file.")
            return
        }
        val spec = catalog.firstOrNull { it.fileName.equals(fileName, ignoreCase = true) }
            ?: catalog.firstOrNull { size > 0L && it.sizeBytes == size }
        if (!hasEnoughSpace(context, spec?.sizeBytes ?: size)) {
            fail("no_space", "Not enough free storage to copy that model file.")
            return
        }
        val target = spec?.fileName ?: fileName
        val part = partFile(context, target)
        saveTransfer(context, "verifying", null, 0L, wifiOnly, name = spec?.name ?: shownName)
        try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("Could not open the selected file.")
            val copied = stream.use { input -> FileOutputStream(part, false).use { input.copyTo(it, 256 * 1024) } }
            if (copied <= 0L) throw IllegalStateException("The selected file is empty.")
            val wrong = spec?.let { verifyFile(part, it) }
            if (spec != null && wrong != null) {
                part.delete()
                fail(wrong, "That file is not the original ${spec.name}. The copy was deleted.")
                return
            }
            install(context, part, target, spec?.id ?: "custom", spec?.name ?: shownName, spec?.licence, spec != null)
        } catch (ex: Exception) {
            part.delete()
            fail("invalid_file", ex.message ?: "Could not copy the selected model file.")
        }
    }
}
