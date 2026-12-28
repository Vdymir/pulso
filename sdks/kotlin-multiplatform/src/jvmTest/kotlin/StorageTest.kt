import dev.pulso.shared.*
import kotlin.test.*
import kotlinx.serialization.json.*

/** What the host stores always matches the queue, although each event is encoded only once. */
class StorageTest {
    private var state: String? = null
    private var online = false

    private fun client() =
        Pulso("https://example.invalid", "pk_storage", "ios", state, { state = it }) { _, _ ->
            check(online)
            """{"accepted":50,"rejected":0}"""
        }

    private fun assertSaved(sdk: Pulso, count: Int) {
        assertEquals(count, sdk.pending)
        val text = assertNotNull(state)
        // The same text as encoding the whole state at once, with the events last.
        assertEquals(Json.parseToJsonElement(text).toString(), text)
        assertTrue(text.endsWith(",\"events\":" + JsonArray(sdk.events) + "}"))
    }

    @Test
    fun savedQueueMatchesTheQueueAfterEveryChange() {
        val first = client()
        repeat(60) {
            first.track(
                "view",
                buildJsonObject {
                    put("position", it)
                    put("label", "ñ \"🎉\" \\ /")
                    put("email", "a@b.co")
                },
            )
        }
        first.captureMessage("write to a@b.co")
        assertSaved(first, 62)
        assertFalse("a@b.co" in state!!)

        val second = client()
        second.track("after restart")
        assertSaved(second, 64)
        online = true
        assertTrue(second.flush())
        assertSaved(second, 14)
        second.setConsent(false)
        assertSaved(second, 0)
    }

    @Test
    fun dropsEventsFromTheMiddleOfTheQueue() {
        val sdk = client()
        repeat(3) {
            sdk.metric("load", 1.0)
            sdk.track("view")
        }
        sdk.configureConsent(performance = false)
        assertSaved(sdk, 4)
        sdk.track("view")
        assertSaved(sdk, 5)
    }

    @Test
    fun dropsTheOldestEventsFromTheState() {
        val sdk = client()
        repeat(1010) { sdk.track("view", buildJsonObject { put("position", it) }) }
        assertSaved(sdk, 1000)
        assertEquals(JsonPrimitive(10), sdk.events.first().getValue("props").jsonObject["position"])
    }
}
