package app.daybook.personal

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream

/**
 * The few IMAP commands a read-only search needs. It works on plain streams, so
 * it can be tested without a mail server. Mailboxes are opened with EXAMINE and
 * mails are read with BODY.PEEK, so nothing is ever changed or marked as read.
 */
class ImapClient(input: InputStream, private val output: OutputStream) {
    class Answer(val ok: Boolean, val text: String, val lines: List<Line>)
    class Line(val text: String, val literals: List<ByteArray>)
    class Mail(val uid: String, val raw: ByteArray)

    private val input = BufferedInputStream(input)
    private var count = 0

    init {
        readLine()
    }

    /** Null when signed in, otherwise what went wrong. */
    fun login(username: String, password: String): String? {
        val answer = command("LOGIN ", username.toByteArray(), " ", password.toByteArray())
        return when {
            answer.ok -> null
            answer.text.contains("application-specific", true) -> "needs_app_password"
            else -> "wrong_password"
        }
    }

    fun logout() {
        runCatching { command("LOGOUT") }
    }

    /** Newest first. */
    fun search(query: String, limit: Int, gmail: Boolean): List<Mail>? {
        val box = (if (gmail) allMail() else null) ?: "\"INBOX\""
        if (!command("EXAMINE $box").ok) return null
        val parts = mutableListOf<Any>("UID SEARCH CHARSET UTF-8")
        if (gmail) {
            parts += " X-GM-RAW "
            parts += query.toByteArray()
        } else {
            for (word in query.split(Regex("\\s+")).filter { it.isNotBlank() }) {
                parts += " TEXT "
                parts += word.toByteArray()
            }
        }
        val found = command(*parts.toTypedArray())
        if (!found.ok) return null
        val uids = found.lines
            .filter { it.text.startsWith("* SEARCH", true) }
            .flatMap { it.text.drop("* SEARCH".length).trim().split(" ") }
            .filter { uid -> uid.isNotEmpty() && uid.all { it.isDigit() } }
        return uids.takeLast(limit).reversed().mapNotNull { uid ->
            command("UID FETCH $uid (BODY.PEEK[]<0.$MAX_MAIL_BYTES>)").lines
                .firstOrNull { it.literals.isNotEmpty() }
                ?.let { Mail(uid, it.literals.first()) }
        }
    }

    /** Gmail names its "All Mail" folder in your language, but always marks it. */
    private fun allMail(): String? =
        command("LIST \"\" \"*\"").lines
            .firstOrNull { it.text.contains("\\All", false) }
            ?.let { Regex("\"(?:[^\"\\\\]|\\\\.)*\"\\s*$").find(it.text)?.value?.trim() }

    /** Text is sent as it is; bytes are sent as a literal, so nothing in them can be read as a command. */
    private fun command(vararg parts: Any): Answer {
        count += 1
        val tag = "d$count"
        write("$tag ")
        for (part in parts) {
            if (part is ByteArray) {
                write("{${part.size}}\r\n")
                output.flush()
                val line = readLine()
                if (!line.startsWith("+")) return Answer(false, line, emptyList())
                output.write(part)
            } else {
                write(part.toString())
            }
        }
        write("\r\n")
        output.flush()
        val lines = mutableListOf<Line>()
        while (true) {
            val line = readWithLiterals()
            if (line.text.startsWith("$tag ")) {
                val rest = line.text.drop(tag.length + 1)
                return Answer(rest.startsWith("OK", true), rest, lines)
            }
            lines += line
        }
    }

    private fun write(text: String) = output.write(text.toByteArray())

    private fun readWithLiterals(): Line {
        val text = StringBuilder()
        val literals = mutableListOf<ByteArray>()
        while (true) {
            val part = readLine()
            text.append(part)
            val size = Regex("\\{(\\d+)\\}$").find(part)?.groupValues?.get(1)?.toIntOrNull()
                ?: return Line(text.toString(), literals)
            if (size > MAX_LITERAL_BYTES) throw java.io.IOException("The mail server sent too much.")
            val bytes = ByteArray(size)
            var have = 0
            while (have < size) {
                val got = input.read(bytes, have, size - have)
                if (got < 0) throw EOFException()
                have += got
            }
            literals += bytes
        }
    }

    private fun readLine(): String {
        val line = ByteArrayOutputStream()
        while (true) {
            val next = input.read()
            if (next < 0) throw EOFException()
            if (next == '\n'.code) break
            if (next != '\r'.code) line.write(next)
            if (line.size() > MAX_LITERAL_BYTES) throw java.io.IOException("The mail server sent too much.")
        }
        return String(line.toByteArray(), Charsets.ISO_8859_1)
    }

    companion object {
        const val MAX_MAIL_BYTES = 200_000
        private const val MAX_LITERAL_BYTES = 1_000_000
    }
}
