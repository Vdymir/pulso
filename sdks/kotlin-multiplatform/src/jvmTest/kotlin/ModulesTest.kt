import dev.pulso.shared.*
import kotlin.test.*
import kotlinx.serialization.json.*

class ModulesTest {
    private val requests = mutableListOf<Pair<String, JsonObject>>()
    private var state: String? = null
    private val events
        get() = requests.flatMap { (_, body) -> body["events"]?.jsonArray?.map { it.jsonObject }.orEmpty() }

    private fun client(vararg modules: PulsoModule) =
        Pulso(
            "https://example.invalid",
            "pk_modules",
            "ios",
            state,
            { state = it },
            modules = modules.toSet(),
            post = { url, text ->
                val route = url.substringAfter("/v1/").substringBefore("?")
                val body = Json.parseToJsonElement(text).jsonObject
                requests.add(route to body)
                when (route) {
                    "flags" -> """{"flags":{"paywall":"B"}}"""
                    "feedback" -> """{"id":${body["id"]}}"""
                    else -> """{"accepted":${body.getValue("events").jsonArray.size},"rejected":0}"""
                }
            },
        )

    private fun JsonObject.text(key: String) = get(key)?.jsonPrimitive?.content

    private fun useEverything(sdk: Pulso) {
        sdk.identify("u1")
        sdk.track("checkout")
        sdk.screen("Home")
        sdk.metric("load", 12.0)
        sdk.addBreadcrumb("ui", "tap")
        sdk.captureMessage("oops")
        sdk.refreshFlags()
        sdk.reportBug("broken")
        sdk.surveys()
        sdk.background()
    }

    @Test
    fun onlyErrorsSendsWhoHadThemAndNothingElse() {
        val sdk = client(PulsoModule.ERRORS)
        useEverything(sdk)
        val error = events.single()
        assertEquals("error", error.text("kind"))
        assertEquals("u1", error.text("userId"))
        assertNotNull(error["anonymousId"])
        assertEquals(1, error.getValue("breadcrumbs").jsonArray.size)
        assertNull(error["sessionId"])
        assertEquals(listOf("ingest"), requests.map { it.first })
        assertEquals(mapOf("analytics" to false, "crashes" to true, "performance" to false), sdk.consent)
        // The person is the same one after a restart.
        assertEquals(sdk.anonymousId, client(PulsoModule.ERRORS).anonymousId)
    }

    @Test
    fun sessionsAreOptIn() {
        useEverything(client(PulsoModule.ERRORS, PulsoModule.SESSIONS))
        assertEquals(listOf("session_start", "identify", "error", "session_end"), events.map { it.text("kind") })
        assertNotNull(events[2]["sessionId"])
    }

    @Test
    fun flagsAndFeedbackDoNotNeedAnalytics() {
        val sdk = client(PulsoModule.FLAGS, PulsoModule.FEEDBACK)
        sdk.configureConsent(analytics = false)
        useEverything(sdk)
        assertEquals(JsonPrimitive("B"), sdk.flag("paywall"))
        assertEquals(listOf("flags", "feedback"), requests.map { it.first })
        assertEquals("u1", requests[1].second.text("userId"))
        assertNull(requests[1].second["sessionId"])
    }

    @Test
    fun aModuleAddedLaterFindsWhatThePersonGranted() {
        client(PulsoModule.ERRORS).configureConsent(crashes = true)
        val all = client(*PulsoModule.entries.toTypedArray())
        assertEquals(mapOf("analytics" to true, "crashes" to true, "performance" to true), all.consent)
        // Declining analytics forgets the person, and an app that drops its analytics can still start.
        all.configureConsent(analytics = false)
        assertNotNull(client(PulsoModule.ERRORS).anonymousId)
    }
}
