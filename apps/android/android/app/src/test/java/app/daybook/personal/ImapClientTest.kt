package app.daybook.personal

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A made-up mail server: everything it will say is prepared, and what the app sends is kept. */
class ImapClientTest {
    private val sent = ByteArrayOutputStream()
    private fun client(vararg lines: String) =
        ImapClient(ByteArrayInputStream(lines.joinToString("").toByteArray(Charsets.ISO_8859_1)), sent)

    @Test
    fun signsInAndNamesTheProblem() {
        assertNull(client("* OK hi\r\n", "+ go\r\n", "+ go\r\n", "* CAPABILITY X\r\n", "d1 OK done\r\n").login("me@example.com", "abcd"))
        assertEquals("d1 LOGIN {14}\r\nme@example.com {4}\r\nabcd\r\n", sent.toString())
        assertEquals("needs_app_password", client("* OK hi\r\n", "+ go\r\n", "+ go\r\n", "d1 NO [ALERT] Application-specific password required: https://example.com (Failure)\r\n").login("a", "b"))
        assertEquals("wrong_password", client("* OK hi\r\n", "+ go\r\n", "+ go\r\n", "d1 NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n").login("a", "b"))
    }

    @Test
    fun searchesAllMailNewestFirstWithoutMarkingAnything() {
        val first = "Subject: Eins\r\n\r\nd3 OK is only text {5}\r\n"
        val second = "Subject: Zwei\r\n\r\n)\r\n"
        val mails = client(
            "* OK hi\r\n",
            "* LIST (\\HasNoChildren) \"/\" \"INBOX\"\r\n",
            "* LIST (\\All \\HasNoChildren) \"/\" \"[Gmail]/Alle Nachrichten\"\r\n", "d1 OK\r\n",
            "* 9 EXISTS\r\n", "d2 OK [READ-ONLY]\r\n",
            "+ go\r\n", "* SEARCH 3 7 12\r\n", "d3 OK\r\n",
            "* 9 FETCH (UID 12 BODY[]<0> {${second.length}}\r\n", second, ")\r\n", "d4 OK\r\n",
            "* 8 FETCH (UID 7 BODY[]<0> {${first.length}}\r\n", first, ")\r\n", "d5 OK\r\n",
        ).search("Gespräch \"x\"\r\nd9 DELETE", 2, true)!!
        assertEquals(listOf("12", "7"), mails.map { it.uid })
        assertEquals(first, String(mails[1].raw, Charsets.ISO_8859_1))
        val said = sent.toString()
        assertTrue(said, said.contains("EXAMINE \"[Gmail]/Alle Nachrichten\""))
        assertTrue(said, said.contains("BODY.PEEK[]"))
        // The words travel as counted bytes, so they cannot become a command.
        assertTrue(said, said.contains("X-GM-RAW {${"Gespräch \"x\"\r\nd9 DELETE".toByteArray().size}}\r\n"))
    }

    @Test
    fun otherProvidersSearchTheInboxWordByWord() {
        val none = client("* OK hi\r\n", "d1 OK\r\n", "+\r\n", "+\r\n", "* SEARCH\r\n", "d2 OK\r\n").search("Bosch interview", 5, false)
        assertEquals(0, none!!.size)
        assertTrue(sent.toString().contains("EXAMINE \"INBOX\""))
        assertTrue(sent.toString().contains("TEXT {5}\r\nBosch TEXT {9}\r\ninterview"))
    }
}
