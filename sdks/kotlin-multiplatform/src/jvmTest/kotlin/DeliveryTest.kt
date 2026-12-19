import dev.pulso.shared.Pulso
import java.io.File
import kotlin.test.*
import kotlinx.serialization.json.*

class DeliveryTest {
    @Test
    fun parity() {
        var state: String? = null
        fun create(offline: Boolean) =
            Pulso(
                "https://example.invalid",
                "pk_demo",
                "android",
                state,
                { state = it },
                debug = true,
            ) { url, body ->
                when {
                    "/flags?" in url -> """{"flags":{"test":"A"}}"""
                    "/feedback?" in url -> if (offline) error("offline") else body
                    else -> {
                        val count =
                            Json.parseToJsonElement(body)
                                .jsonObject
                                .getValue("events")
                                .jsonArray
                                .size
                        check(count == 12)
                        System.getenv("PULSO_CAPTURE")?.let { File(it + ".parity").writeText(body) }
                        """{"accepted":$count,"rejected":0}"""
                    }
                }
            }
        val sdk = create(true)
        sdk.identify("tester")
        sdk.setSuperProperties(buildJsonObject { put("plan", "pro") })
        sdk.screen("Home?token=private", buildJsonObject { put("password", "hidden") })
        sdk.addBreadcrumb("ui", "tap")
        sdk.captureMessage("oops")
        sdk.captureNativeCrash("Crash", 1700000000000)
        sdk.screenDuration("Home", 42.0)
        sdk.markAppReady()
        sdk.markAppReady()
        assertTrue(sdk.refreshFlags())
        sdk.simulateFlag("test", JsonPrimitive("B"))
        assertNull(sdk.experiment("test"))
        sdk.simulateFlag("test")
        assertEquals("A", sdk.experiment("test"))
        sdk.experiment("test")
        sdk.updateSubscription("rc", listOf("pro"))
        sdk.updateSubscription("rc", listOf("pro"))
        assertEquals(42, sdk.commerce("purchase", "pro") { 42 })
        assertTrue(sdk.flush())
        assertFalse(sdk.reportBug("offline"))
        assertEquals(1, sdk.pendingFeedback)
        sdk.close()
        val restored = create(false)
        assertTrue(restored.flush())
        assertEquals(0, restored.pendingFeedback)
        restored.setConsent(false)
        assertTrue(restored.flush())
        restored.close()
        val disabled = create(false)
        disabled.identify("hidden")
        disabled.track("hidden")
        assertEquals(0, disabled.pending)
        disabled.configureConsent(crashes = true)
        disabled.captureMessage("detached")
        assertFalse(disabled.recentErrors.single().containsKey("sessionId"))
        disabled.close()
    }

    @Test
    fun restoreAndRetry() {
        var state: String? = null
        fun client(send: (String, String) -> String) =
            Pulso("https://example.invalid", "pk_demo", "android", state, { state = it }, send)
        val offline = client { _, _ -> error("offline") }
        offline.identify("test")
        offline.track(
            "purchase_completed",
            buildJsonObject {
                put("product", "premium")
                put("price", 9.99)
            },
        )
        assertFalse(offline.flush())
        val online = client { url, body ->
            assertEquals("https://example.invalid/v1/ingest?key=pk_demo", url)
            System.getenv("PULSO_CAPTURE")?.let { File(it).writeText(body) }
            """{"accepted":3,"rejected":0}"""
        }
        assertEquals(3, online.pending)
        assertTrue(online.flush())
        assertEquals(0, online.pending)
        online.screen("Home")
        online.setConsent(false)
        val disabled = client { _, _ -> error("unexpected call") }
        disabled.track("ignored")
        assertEquals(0, disabled.pending)
        assertFalse(state!!.contains("test"))
    }
}
