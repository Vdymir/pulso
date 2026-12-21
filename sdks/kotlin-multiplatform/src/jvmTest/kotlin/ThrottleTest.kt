import dev.pulso.shared.*
import kotlin.test.*
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource
import kotlinx.serialization.json.*

private val QUEUED = listOf("ingest", "feedback", "surveys/responses")

/** Fake server that throttles the queued uploads while [status] is not 200. */
private class ThrottlingServer(private val retryAfter: Long?, var status: Int = 429) {
    val bodies = mutableMapOf<String, MutableList<JsonObject>>()
    val clock = TestTimeSource()
    var state: String? = null

    fun count(route: String) = bodies[route]?.size ?: 0

    fun queued() = QUEUED.sumOf { count(it) }

    private fun JsonElement.id() = jsonObject.getValue("id").jsonPrimitive.content

    fun ids(route: String) =
        bodies.getValue(route).map { body -> body["events"]?.jsonArray?.map { it.id() } ?: listOf(body.id()) }

    fun client() =
        Pulso("https://example.invalid", "pk_throttle", "ios", state, { state = it }) { url, text ->
            val route = url.substringAfter("/v1/").substringBefore("?")
            val body = Json.parseToJsonElement(text).jsonObject
            bodies.getOrPut(route) { mutableListOf() }.add(body)
            when (route) {
                "flags" -> """{"flags":{}}"""
                "surveys" -> """{"surveys":[]}"""
                else -> {
                    if (status != 200) throw PulsoHttpException(status, retryAfter)
                    when (route) {
                        "ingest" -> {
                            val count = body.getValue("events").jsonArray.size
                            """{"accepted":$count,"rejected":0}"""
                        }
                        "surveys/responses" -> """{"accepted":true}"""
                        else -> """{"id":"${body.id()}"}"""
                    }
                }
            }
        }.also { it.clock = clock }

    fun elapse(seconds: Double) {
        clock += seconds.seconds
    }
}

class ThrottleTest {
    @Test
    fun pausesTheThreeQueuesAndResumesWithTheSameIds() {
        val server = ThrottlingServer(60)
        val sdk = server.client()
        sdk.track("first")
        assertFalse(sdk.flush())
        assertEquals(1, server.queued())

        repeat(10) { sdk.track("more") }
        assertFalse(sdk.flush())
        assertFalse(sdk.reportBug("hello"))
        assertFalse(sdk.completeSurvey("s1", emptyMap()))
        sdk.captureNativeCrash("Crash", 1_700_000_000_000)
        assertFalse(sdk.flush())
        assertEquals(1, server.queued())
        assertEquals(1, sdk.pendingFeedback)
        assertEquals(1, sdk.pendingSurveyResponses)
        assertContains(server.state!!, "native")
        val queued = sdk.pending

        // Flags and survey fetches are not limited.
        assertTrue(sdk.refreshFlags())
        sdk.surveys()
        assertEquals(1, server.count("flags"))
        assertEquals(1, server.count("surveys"))

        server.elapse(59.0)
        assertFalse(sdk.flush())
        assertEquals(1, server.queued())
        assertEquals(queued, sdk.pending)

        server.status = 200
        server.elapse(1.1)
        assertTrue(sdk.flush())
        assertEquals(0, sdk.pending)
        val batches = server.ids("ingest")
        assertEquals(batches[0], batches[1].take(batches[0].size))
        assertEquals(batches[1].size, batches[1].toSet().size)
        assertEquals(1, server.count("feedback"))
        assertEquals(1, server.count("surveys/responses"))
    }

    @Test
    fun feedbackAndSurveyOutcomesStartThePause() {
        for (route in listOf("feedback", "surveys/responses")) {
            val server = ThrottlingServer(60, 503)
            val sdk = server.client()
            if (route == "feedback") assertFalse(sdk.reportBug("hello"))
            else assertFalse(sdk.completeSurvey("s1", emptyMap()))
            // The outcome or message is queued; nothing else goes out, not even events.
            val before = server.queued()
            sdk.track("event")
            assertFalse(sdk.flush())
            assertEquals(before, server.queued())
            server.status = 200
            server.elapse(60.0)
            assertTrue(sdk.flush())
            val ids = server.ids(route)
            assertEquals(ids[ids.size - 2], ids.last())
        }
    }

    @Test
    fun ignoresMissingAndInvalidValues() {
        for ((value, status) in listOf(null to 429, 0L to 429, -5L to 429, 60L to 500)) {
            val server = ThrottlingServer(value, status)
            val sdk = server.client()
            sdk.track("event")
            assertFalse(sdk.flush())
            assertFalse(sdk.flush())
            assertEquals(2, server.queued(), "$value $status")
        }
    }

    @Test
    fun waitsOneHourAtMost() {
        for (value in listOf(86_400L, Long.MAX_VALUE)) {
            val server = ThrottlingServer(value)
            val sdk = server.client()
            sdk.track("event")
            assertFalse(sdk.flush())
            server.elapse(3599.0)
            assertFalse(sdk.flush())
            assertEquals(1, server.queued())
            server.elapse(1.1)
            assertFalse(sdk.flush())
            assertEquals(2, server.queued())
        }
    }

    @Test
    fun keepsTheExceptionConstructorForExistingHosts() {
        val old = PulsoHttpException::class.java.getConstructor(Int::class.javaPrimitiveType)
        assertNull(old.newInstance(503).retryAfter)
    }
}
