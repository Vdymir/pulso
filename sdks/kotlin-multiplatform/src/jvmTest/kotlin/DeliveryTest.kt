import dev.pulso.shared.*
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

    class FakeExit(val reason: Int, val timestamp: Long, val processName: String)

    class FakeManager(private val exits: List<FakeExit>) {
        fun getHistoricalProcessExitReasons(pkg: String, pid: Int, max: Int) = exits
    }

    @Test
    fun refusesSecretsAndPlainHttp() {
        fun create(endpoint: String, key: String) = Pulso(endpoint, key, "android", null, {}) { _, _ -> error("never sent") }
        for (key in listOf("sk_live_x", "pat_0123456789", "rcw_0123456789", "Bearer rcw_x", ""))
            assertFailsWith<IllegalArgumentException> { create("https://example.invalid", key) }
        for (endpoint in listOf("http://example.invalid", "http://localhost.example.invalid", "https://user@example.invalid", "ftp://x"))
            assertFailsWith<IllegalArgumentException> { create(endpoint, "pk_demo") }
        for (endpoint in listOf("https://example.invalid/pulso", "http://localhost:4318", "http://10.0.2.2:4318/"))
            create(endpoint, "pk_demo").close()
    }

    class FakeContext(private val exits: List<FakeExit>) {
        fun getPackageName() = "dev.app"

        fun getSystemService(name: String): Any? = FakeManager(exits)
    }

    @Test
    fun nativeDiagnostics() {
        var state: String? = null
        fun create() =
            Pulso("https://example.invalid", "pk_native", "android", state, { state = it }, debug = true) { _, _ ->
                error("offline")
            }
        val context = FakeContext(listOf(FakeExit(5, 100, "dev.app"), FakeExit(4, 150, "dev.app")))
        val sdk = create()
        assertEquals(0, AndroidDiagnostics.exitCrashes(context).size)
        assertEquals(2, sdk.captureNativeCrashes(AndroidDiagnostics.exitCrashes(context, sdk = 30)))
        val uninstall = sdk.installCrashHandler()
        Thread.getDefaultUncaughtExceptionHandler().uncaughtException(Thread.currentThread(), IllegalStateException("boom"))
        uninstall()
        val next = create()
        assertEquals(1, next.captureNativeCrashes(listOf(NativeCrash("AndroidCrash", 150), NativeCrash("AndroidCrash", 200))))
        assertTrue("IllegalStateException" in state!!)
        assertEquals(4, next.pending)
        next.configureConsent(crashes = false)
        assertEquals(0, next.captureNativeCrashes(listOf(NativeCrash("AndroidCrash", 300))))
    }

    @Test
    fun campaign() {
        assertEquals(
            mapOf("source" to "newsletter", "medium" to "email"),
            PulsoCampaign.fromUrl("myapp://open?utm_source=%20newsletter%20&utm_medium=email&utm_term=a%3Db&token=secret#x")
                ?.props(),
        )
        assertEquals("Café Forum", PulsoCampaign.fromUrl("https://example.invalid/?utm_source=Caf%C3%A9+Forum")?.source)
        assertNull(PulsoCampaign.fromUrl("https://example.invalid/?utm_term=shoes"))
        assertNull(PulsoCampaign.fromUrl("https://example.invalid/?utm_source=%zz"))
        assertEquals(
            mapOf("medium" to "cpc"),
            PulsoCampaign(source = "https://ads.example.invalid", medium = "cpc", content = "me@example.invalid").props(),
        )

        val sent = mutableListOf<JsonObject>()
        val sdk =
            Pulso("https://example.invalid", "pk_demo", "android", null, {}) { _, body ->
                val events = Json.parseToJsonElement(body).jsonObject.getValue("events").jsonArray
                sent += events.map { it.jsonObject }
                """{"accepted":${events.size},"rejected":0}"""
            }
        sdk.setSuperProperties(buildJsonObject { put("plan", "pro") })
        sdk.trackCampaign(PulsoCampaign(source = "ads", medium = "cpc", campaign = "spring"))
        sdk.trackCampaign(PulsoCampaign(term = "only-term"))
        assertTrue(sdk.flush())
        val opens = sent.filter { it["name"]?.jsonPrimitive?.content == "campaign_open" }
        assertEquals(1, opens.size)
        assertEquals(
            buildJsonObject {
                put("source", "ads")
                put("medium", "cpc")
                put("campaign", "spring")
            },
            opens[0]["props"],
        )
        assertNotNull(opens[0]["sessionId"])
        sdk.setConsent(false)
        sdk.trackCampaign(PulsoCampaign(source = "ads"))
        assertEquals(0, sdk.pending)
    }
}
