package app.daybook.personal

import android.content.Context
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingConfig
import com.google.ai.edge.litertlm.SpeculativeDecodingMode
import com.google.ai.edge.litertlm.ThinkingConfig
import java.io.File

/**
 * What Daybook needs from any program that runs a model on this phone.
 * To support another kind of model file, write one class like [LiteRtEngine]
 * and add it to [LocalModelEngines]; downloads, chat and settings stay the same.
 */
interface LocalModelEngine : AutoCloseable {
    /** Shown to the user, such as "GPU" or "CPU". */
    val backend: String

    /** One question, one answer. Stops when the coroutine is cancelled. */
    suspend fun ask(system: String, prompt: String, maxTokens: Int, onText: (String) -> Unit = {}): String
}

object LocalModelEngines {
    private val byExtension: Map<String, (Context, File) -> LocalModelEngine> = mapOf(
        "litertlm" to { context, file -> LiteRtEngine.start(context, file) },
    )

    fun supports(fileName: String): Boolean = fileName.substringAfterLast('.').lowercase() in byExtension

    fun start(context: Context, file: File): LocalModelEngine =
        (byExtension[file.extension.lowercase()] ?: throw IllegalStateException("unsupported: This kind of model file cannot run here."))
            .invoke(context, file)
}

/** Google's LiteRT-LM: https://github.com/google-ai-edge/LiteRT-LM */
class LiteRtEngine private constructor(
    private val engine: Engine,
    override val backend: String,
) : LocalModelEngine {

    override suspend fun ask(system: String, prompt: String, maxTokens: Int, onText: (String) -> Unit): String {
        val config = ConversationConfig(
            systemInstruction = Contents.of(system),
            // The same sentence should always get the same answer.
            samplerConfig = SamplerConfig(topK = 1, topP = 1.0, temperature = 0.0),
            maxOutputToken = maxTokens,
            thinkingConfig = ThinkingConfig(enableThinking = false),
        )
        val answer = StringBuilder()
        engine.createConversation(config).use { conversation ->
            conversation.sendMessageStream(prompt).collect { message ->
                answer.append(message.toString())
                onText(answer.toString())
            }
        }
        return answer.toString()
    }

    override fun close() = engine.close()

    companion object {
        private const val PREFS = "daybook_ai_start"
        private const val CONTEXT_TOKENS = 4096

        private class Way(val name: String, val backend: () -> Backend, val drafts: Boolean)

        private val WAYS = listOf(
            Way("GPU", { Backend.GPU() }, true),
            Way("GPU", { Backend.GPU() }, false),
            Way("CPU", { Backend.CPU() }, false),
        )

        /** Fastest way first. A way that crashed the app last time is skipped. */
        fun start(context: Context, file: File): LocalModelEngine {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val key = "${file.name}:${file.length()}"
            val crashed = prefs.getString("trying", null)
            if (crashed != null) {
                prefs.edit().remove("trying").putBoolean("bad:$crashed", true).commit()
            }
            var last: Throwable? = null
            for ((index, way) in WAYS.withIndex()) {
                val id = "$key:$index"
                if (prefs.getBoolean("bad:$id", false)) continue
                prefs.edit().putString("trying", id).commit()
                var engine: Engine? = null
                try {
                    engine = Engine(
                        EngineConfig(
                            modelPath = file.absolutePath,
                            backend = way.backend(),
                            maxNumTokens = CONTEXT_TOKENS,
                            cacheDir = context.cacheDir.path,
                            speculativeDecodingConfig = if (way.drafts) {
                                SpeculativeDecodingConfig(mode = SpeculativeDecodingMode.ON)
                            } else {
                                null
                            },
                        ),
                    )
                    engine.initialize()
                    return LiteRtEngine(engine, way.name)
                } catch (ex: Exception) {
                    last = ex
                    runCatching { engine?.close() }
                } finally {
                    prefs.edit().remove("trying").commit()
                }
            }
            throw IllegalStateException("load_failed: This phone could not start the model. ${last?.message?.take(160) ?: ""}".trim())
        }

        /** Lets a model that failed before be tried again. */
        fun forgetFailures(context: Context) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().commit()
        }
    }
}
