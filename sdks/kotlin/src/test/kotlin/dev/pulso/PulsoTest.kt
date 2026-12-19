package dev.pulso

import java.io.File
import java.nio.file.Files
import kotlin.test.*
import org.json.JSONObject

class PulsoTest {
    @Test
    fun parity() {
        val dir = Files.createTempDirectory("pulso").toFile()
        fun create(offline: Boolean) =
            Pulso("pk_demo", "https://example.invalid", dir, debug = true) { url, body ->
                when (url.path) {
                    "/v1/flags" -> """{"flags":{"test":"A"}}"""
                    "/v1/feedback" -> if (offline) error("offline") else body
                    else -> {
                        val count = JSONObject(body).getJSONArray("events").length()
                        check(count == 12)
                        System.getenv("PULSO_CAPTURE")?.let { File(it + ".parity").writeText(body) }
                        """{"accepted":$count,"rejected":0}"""
                    }
                }
            }
        val sdk = create(true)
        sdk.identify("tester")
        sdk.setSuperProperties(mapOf("plan" to "pro"))
        sdk.screen("Home?token=private", mapOf("password" to "hidden"))
        sdk.addBreadcrumb("ui", "tap")
        sdk.captureMessage("oops")
        sdk.captureNativeCrash("Crash", 1700000000000)
        sdk.screenDuration("Home", 42.0)
        sdk.markAppReady()
        sdk.markAppReady()
        assertTrue(sdk.refreshFlags().get())
        sdk.simulateFlag("test", "B")
        assertNull(sdk.experiment("test").get())
        sdk.simulateFlag("test")
        assertEquals("A", sdk.experiment("test").get())
        sdk.experiment("test")
        sdk.updateSubscription("rc", listOf("pro"))
        sdk.updateSubscription("rc", listOf("pro"))
        assertEquals(42, sdk.commerce("purchase", "pro") { 42 })
        assertTrue(sdk.flush().get())
        assertFalse(sdk.reportBug("offline").get())
        assertEquals(1, sdk.pendingFeedback().get())
        sdk.close()
        val restored = create(false)
        assertTrue(restored.flush().get())
        assertEquals(0, restored.pendingFeedback().get())
        restored.setConsent(false)
        assertTrue(restored.flush().get())
        restored.close()
        val disabled = create(false)
        disabled.identify("hidden")
        disabled.track("hidden")
        assertEquals(0, disabled.inspect().get().getInt("pending"))
        disabled.configureConsent(crashes = true)
        disabled.captureMessage("detached")
        assertFalse(disabled.recentErrors().get().getJSONObject(0).has("sessionId"))
        disabled.close()
        dir.deleteRecursively()
    }

    @Test
    fun restoresAfterFailure() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val first = Pulso("pk_test", "https://example.invalid", dir) { _, _ -> error("offline") }
        first.track("purchase_completed", mapOf("product" to "premium", "price" to 9.99))
        assertFalse(first.flush().get())
        first.close()
        val next =
            Pulso("pk_test", "https://example.invalid", dir) { url, body ->
                check(url.path == "/v1/ingest")
                check(JSONObject(body).getJSONArray("events").length() == 2)
                System.getenv("PULSO_CAPTURE")?.let { File(it).writeText(body) }
                """{"accepted":2,"rejected":0}"""
            }
        assertTrue(next.flush().get())
        next.close()
        dir.deleteRecursively()
    }
}
