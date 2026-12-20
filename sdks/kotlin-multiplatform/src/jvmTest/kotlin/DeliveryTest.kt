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
                        check(count == 14)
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
        sdk.setTracePropagationTargets(listOf("https://api.example.invalid"))
        val load = sdk.startScreenLoad("Home")
        val request = sdk.startRequest("get", "https://api.example.invalid/items/42?token=private", load)
        assertEquals(mapOf("traceparent" to "00-${load.traceId}-${request.span.spanId}-01"), request.headers)
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://other.invalid/x").headers)
        request.end(200)
        load.end()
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
    fun tracing() {
        val sdk = Pulso("https://example.invalid", "pk_trace", "android", debug = true) { _, _ -> error("offline") }
        sdk.setTracePropagationTargets(listOf("https://API.example.invalid:443"))
        val root = sdk.beginSpan("checkout", buildJsonObject { put("step", "pay") })
        assertTrue(Regex("00-[0-9a-f]{32}-[0-9a-f]{16}-01").matches(root.traceparent))
        val child = root.child("db.query")
        child.end("error")
        child.end()
        root.end()
        val request = sdk.startRequest("POST", "https://api.example.invalid/users/123?email=a@b.invalid#x", root)
        assertEquals(setOf("traceparent"), request.headers.keys)
        request.end(0)
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://api.example.invalid.evil.invalid/").headers)
        assertEquals(emptyMap(), sdk.startRequest("GET", "http://api.example.invalid/").headers)
        val spans =
            sdk.inspect().getValue("events").jsonArray.map { it.jsonObject }.filter {
                it["kind"]?.jsonPrimitive?.content == "perf"
            }
        assertEquals(listOf("db.query", "checkout", "http.request"), spans.map { it["name"]!!.jsonPrimitive.content })
        assertEquals(root.spanId, spans[0]["parentSpanId"]?.jsonPrimitive?.content)
        assertEquals("error", spans[0]["status"]?.jsonPrimitive?.content)
        assertNull(spans[1]["parentSpanId"])
        assertEquals("/users/:id", spans[2]["attrs"]!!.jsonObject["path"]?.jsonPrimitive?.content)
        assertEquals("error", spans[2]["status"]?.jsonPrimitive?.content)
        assertFalse(spans.toString().contains("a@b.invalid"))

        sdk.configureConsent(performance = false)
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://api.example.invalid/x").headers)
        sdk.configureConsent(performance = true)
        val late = sdk.beginSpan("late")
        sdk.close()
        late.end()
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://api.example.invalid/x").headers)
        // Consent changes clear the inspector, so anything here was recorded without consent or after close.
        val after = sdk.inspect().getValue("events").jsonArray
        assertEquals(0, after.count { it.jsonObject["kind"]?.jsonPrimitive?.content == "perf" })
    }
}
