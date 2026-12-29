package dev.pulso.shared

import kotlin.test.*
import kotlinx.serialization.json.*

class RedactionTest {
    private fun clean(text: String) = redact(JsonPrimitive(text)).jsonPrimitive.content

    @Test
    fun emailsAfterAnotherOneOrAWordThatIsNotOne() {
        assertEquals("[email][email] x@y [email]", clean("a@b.com1@example.com x@y z@example.com"))
        assertEquals("<[email]>, a@[email]", clean("<Ana.B+c@mail.example.co.uk>, a@b@c.io"))
    }

    @Test
    fun longWordsAreReadOnce() {
        val word = "a".repeat(600_000) + " @"
        val started = System.nanoTime()
        assertEquals(word, clean(word))
        assertTrue(System.nanoTime() - started < 5_000_000_000)
    }
}
