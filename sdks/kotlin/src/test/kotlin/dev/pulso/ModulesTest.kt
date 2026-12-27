package dev.pulso

import java.io.File
import java.net.URL
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.*
import org.json.JSONObject

class ModulesTest {
    private val requests = CopyOnWriteArrayList<Pair<String, JSONObject>>()
    private val send: Sender = { url: URL, text: String ->
        val body = JSONObject(text)
        val route = url.path.removePrefix("/v1/")
        requests.add(route to body)
        when (route) {
            "flags" -> """{"flags":{"paywall":"B"}}"""
            "feedback" -> JSONObject().put("id", body.getString("id")).toString()
            else -> """{"accepted":${body.getJSONArray("events").length()},"rejected":0}"""
        }
    }
    private val events
        get() =
            requests
                .filter { it.first == "ingest" }
                .flatMap { (_, body) -> body.getJSONArray("events").let { all -> List(all.length(), all::getJSONObject) } }

    private fun client(vararg modules: PulsoModule, dir: File = Files.createTempDirectory("pulso").toFile()) =
        Pulso("pk_modules", "https://example.invalid", dir, modules = modules.toSet(), send = send)

    private fun useEverything(sdk: Pulso) {
        sdk.identify("u1")
        sdk.track("checkout")
        sdk.screen("Home")
        sdk.metric("load", 12.0)
        sdk.addBreadcrumb("ui", "tap")
        sdk.captureMessage("oops")
        sdk.refreshFlags().get()
        sdk.reportBug("broken").get()
        sdk.surveys().get()
        sdk.background()
        sdk.flush().get()
    }

    @Test
    fun onlyErrorsSendsWhoHadThemAndNothingElse() {
        client(PulsoModule.ERRORS).use { sdk ->
            useEverything(sdk)
            assertEquals(listOf("error"), events.map { it.getString("kind") })
            val error = events.single()
            assertEquals("u1", error.getString("userId"))
            assertTrue(error.has("anonymousId"))
            assertEquals(1, error.getJSONArray("breadcrumbs").length())
            assertFalse(error.has("sessionId"))
            assertEquals(listOf("ingest"), requests.map { it.first })
            assertEquals(mapOf("analytics" to false, "crashes" to true, "performance" to false), sdk.consent().get())
        }
    }

    @Test
    fun sessionsAreOptIn() {
        client(PulsoModule.ERRORS, PulsoModule.SESSIONS).use { sdk ->
            useEverything(sdk)
            assertEquals(listOf("session_start", "identify", "error", "session_end"), events.map { it.getString("kind") })
            assertTrue(events[2].has("sessionId"))
        }
    }

    @Test
    fun flagsAndFeedbackDoNotNeedAnalytics() {
        client(PulsoModule.FLAGS, PulsoModule.FEEDBACK).use { sdk ->
            sdk.configureConsent(analytics = false)
            useEverything(sdk)
            assertEquals("B", sdk.flag("paywall").get())
            assertEquals(listOf("flags", "feedback"), requests.map { it.first })
            assertEquals("u1", requests[1].second.getString("userId"))
            assertFalse(requests[1].second.has("sessionId"))
        }
    }

    @Test
    fun aModuleAddedLaterFindsWhatThePersonGranted() {
        val dir = Files.createTempDirectory("pulso").toFile()
        client(PulsoModule.ERRORS, dir = dir).use { sdk ->
            sdk.configureConsent(crashes = true)
            sdk.consent().get()
        }
        client(*PulsoModule.entries.toTypedArray(), dir = dir).use { sdk ->
            assertEquals(mapOf("analytics" to true, "crashes" to true, "performance" to true), sdk.consent().get())
        }
    }
}
