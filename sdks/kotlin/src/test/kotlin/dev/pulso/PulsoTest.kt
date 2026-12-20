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

    class FakeExit(val reason: Int, val timestamp: Long, val processName: String)

    class FakeManager(private val exits: List<FakeExit>) {
        fun getHistoricalProcessExitReasons(pkg: String, pid: Int, max: Int) = exits
    }

    class FakeContext(private val exits: List<FakeExit>) {
        fun getPackageName() = "dev.app"

        fun getSystemService(name: String): Any? = if (name == "activity") FakeManager(exits) else null
    }

    @Test
    fun nativeDiagnostics() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val context =
            FakeContext(
                listOf(
                    FakeExit(5, 100, "dev.app"),
                    FakeExit(4, 150, "dev.app"),
                    FakeExit(6, 160, "dev.app"),
                    FakeExit(5, 170, "dev.app:remote"),
                )
            )
        assertEquals(emptyList(), AndroidDiagnostics.exitCrashes(context, sdk = 29))
        assertEquals(
            listOf("AndroidNativeCrash", "AndroidCrash"),
            AndroidDiagnostics.exitCrashes(context, sdk = 30).map { it.type },
        )
        val sdk = Pulso("pk_native", "https://example.invalid", dir, debug = true) { _, _ -> error("offline") }
        assertEquals(1, sdk.captureNativeCrashes(AndroidDiagnostics.exitCrashes(context, false, 30)).get())
        val uninstall = sdk.installCrashHandler()
        assertEquals(0, sdk.collectNativeCrashes(context).get())
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        runCatching { handler.uncaughtException(Thread.currentThread(), IllegalStateException("boom")) }
        uninstall()
        sdk.close()
        val next = Pulso("pk_native", "https://example.invalid", dir, debug = true) { _, _ -> error("offline") }
        val errors = next.recentErrors().get()
        assertEquals(1, errors.length())
        assertEquals("IllegalStateException", errors.getJSONObject(0).getString("type"))
        assertTrue(errors.getJSONObject(0).getBoolean("fatal"))
        assertFalse(File(dir, "pulso-pk_native.crash").exists())
        assertEquals(1, next.captureNativeCrashes(listOf(NativeCrash("AndroidCrash", 100), NativeCrash("AndroidCrash", 200))).get())
        next.close()
        dir.deleteRecursively()
    }

    @Test
    fun campaign() {
        assertEquals(
            mapOf("source" to "newsletter", "medium" to "email"),
            PulsoCampaign.fromUrl("myapp://open?utm_source=%20newsletter%20&utm_medium=email&utm_term=a%3Db&token=secret")
                ?.props(),
        )
        assertNull(PulsoCampaign.fromUrl("https://example.invalid/?utm_term=shoes"))
        assertNull(PulsoCampaign.fromUrl("::not a url::"))
        assertEquals(
            mapOf("medium" to "cpc"),
            PulsoCampaign(source = "https://ads.example.invalid", medium = "cpc", content = "me@example.invalid").props(),
        )
        assertEquals(100, PulsoCampaign(source = "x".repeat(150)).props()?.get("source")?.length)

        val dir = Files.createTempDirectory("pulso").toFile()
        val sent = mutableListOf<JSONObject>()
        val sdk =
            Pulso("pk_demo", "https://example.invalid", dir) { _, body ->
                val events = JSONObject(body).getJSONArray("events")
                repeat(events.length()) { sent += events.getJSONObject(it) }
                """{"accepted":${events.length()},"rejected":0}"""
            }
        sdk.setSuperProperties(mapOf("plan" to "pro"))
        sdk.trackCampaign(PulsoCampaign(source = "ads", medium = "cpc", campaign = "spring"))
        sdk.trackCampaign(PulsoCampaign(term = "only-term"))
        assertTrue(sdk.flush().get())
        val opens = sent.filter { it.optString("name") == "campaign_open" }
        assertEquals(1, opens.size)
        assertEquals(
            mapOf("source" to "ads", "medium" to "cpc", "campaign" to "spring"),
            opens[0].getJSONObject("props").toMap(),
        )
        assertTrue(opens[0].has("sessionId"))
        sdk.setConsent(false)
        sdk.trackCampaign(PulsoCampaign(source = "ads"))
        assertEquals(0, sdk.inspect().get().getInt("pending"))
        sdk.close()
        dir.deleteRecursively()
    }
}
