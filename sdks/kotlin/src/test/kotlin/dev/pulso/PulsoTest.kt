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
            Pulso("pk_demo", "https://example.invalid", dir, debug = true, deployment = PARITY_DEPLOYMENT) { url, body ->
                when (url.path) {
                    "/v1/flags" -> """{"flags":{"test":"A"}}"""
                    "/v1/feedback" -> if (offline) error("offline") else body
                    else -> {
                        val count = JSONObject(body).getJSONArray("events").length()
                        check(count == 14)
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
        sdk.appLaunch = AppLaunch(1500.0)
        sdk.markAppReady()
        sdk.markAppReady()
        sdk.setTracePropagationTargets(listOf("https://api.example.invalid"))
        val load = sdk.startScreenLoad("Home")
        val request = sdk.startRequest("get", "https://api.example.invalid/items/42?token=private", load)
        assertEquals(mapOf("traceparent" to "00-${load.traceId}-${request.span.spanId}-01"), request.headers)
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://other.invalid/x").headers)
        request.end(200)
        load.end()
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

    class FakeExit(
        val reason: Int,
        val timestamp: Long,
        val processName: String,
        private val summary: ByteArray? = null,
        private val trace: String? = null,
        private val bytes: ByteArray? = null,
    ) {
        fun getProcessStateSummary() = summary

        fun getDescription() = if (reason == 6) "Input dispatching timed out" else null

        fun getTraceInputStream() = (bytes ?: trace?.toByteArray())?.inputStream()
    }

    class FakeManager(private val exits: List<FakeExit>) {
        var summary: ByteArray? = null

        fun getHistoricalProcessExitReasons(pkg: String, pid: Int, max: Int) = exits

        fun setProcessStateSummary(bytes: ByteArray) {
            summary = bytes
        }
    }

    class FakeContext(private val exits: List<FakeExit>) {
        val manager = FakeManager(exits)

        fun getPackageName() = "dev.app"

        fun getSystemService(name: String): Any? = if (name == "activity") manager else null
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
        val jvm = AndroidDiagnostics.exitCrashes(context, sdk = 30).single { it.type == "AndroidCrash" }
        assertEquals("JVM crash", jvm.message)
        assertEquals(null, jvm.stack)
        assertEquals(emptyList(), AndroidDiagnostics.exitCrashes(context, sdk = 29))
        assertEquals(
            listOf("AndroidNativeCrash", "AndroidCrash", "ANR"),
            AndroidDiagnostics.exitCrashes(context, sdk = 30).map { it.type },
        )
        val sdk = Pulso("pk_native", "https://example.invalid", dir, debug = true) { _, _ -> error("offline") }
        assertEquals(2, sdk.captureNativeCrashes(AndroidDiagnostics.exitCrashes(context, false, 30)).get())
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

    private val anrTrace =
        """
        ----- pid 4242 at 2026-12-19 10:00:00 -----
        "Signal Catcher" daemon prio=10 tid=2 Runnable
          at dalvik.system.VMStack.getThreadStackTrace(Native method)

        "main" prio=5 tid=1 Blocked
          | group="main" sCount=1
          at dev.pulso.sample.b.a(SourceFile:5)
          - waiting to lock <0x0a1b2c3d> (a java.lang.Object)
          at dev.pulso.sample.Main.main(SourceFile:1)

        "RenderThread" prio=7 tid=12 Native
          native: #00 pc 000a1b2c  /apex/com.android.runtime/lib64/bionic/libc.so (syscall+28)
        """
            .trimIndent()

    /** Real tombstones from an Android 15 emulator, shared by the Android SDK tests. */
    private fun tombstone(name: String) = File("../../protocol/fixtures/tombstones/$name.pb").readBytes()

    @Test
    fun nativeCrashExitsKeepOnlyTheCrashingThreadOfTheirTombstone() {
        val library = "dbfdf43ad8cb33430e9a822e9146121d2cce4a4f"
        val libc = "1b9fecf834d610f77e641f026ca7269b"
        val context =
            FakeContext(
                listOf(
                    FakeExit(5, 400, "dev.app", AndroidDiagnostics.summary("1.4.0", "42"), bytes = tombstone("segv")),
                    FakeExit(5, 300, "dev.app", bytes = tombstone("abort")),
                    FakeExit(5, 200, "dev.app", bytes = byteArrayOf(0x0a, 0x7f, 0x01)),
                    FakeExit(5, 100, "dev.app"),
                )
            )
        val (segv, abort, broken, missing) = AndroidDiagnostics.exitCrashes(context, sdk = 31)
        assertEquals("SIGSEGV (SEGV_MAPERR): null pointer dereference", segv.message)
        // The offsets the server resolves with the library's symbols: rel_pc is already adjusted.
        assertEquals(
            listOf(
                "  at libcheckout.so + 0x604 {$library} (charge+12)",
                "  at libcheckout.so + 0x628 {$library} (pay+20)",
                "  at libcheckout.so + 0x664 {$library} (checkout+40)",
                "  at libc.so + 0x552cc {$libc} (__libc_init+116)",
            ),
            segv.stack!!.lines(),
        )
        assertEquals("1.4.0" to "42", segv.version to segv.build)
        assertEquals("SIGABRT (SI_QUEUE): Abort message: 'checkout: negative total'", abort.message)
        assertEquals("  at libc.so + 0x5b6d4 {$libc} (abort+168)", abort.stack!!.lines().first())
        assertTrue("  at checkout-abort + 0x7c0 {97302b8e331dbde81159a6a0b523586503ac09e2} (validate+20)" in abort.stack!!)
        // Only frames of the crashing thread: no paths, registers, memory, maps, other threads or build fingerprint.
        for (report in listOf(segv, abort))
            for (secret in listOf("/data/", "/apex/", "x0", "[anon", "google/sdk_gphone", "dev/__properties__"))
                assertFalse(secret in report.stack!! || secret in report.message, secret)
        // A malformed or missing tombstone still reports the crash, without a stack.
        assertEquals("Native crash" to null, broken.message to broken.stack)
        assertEquals("Native crash" to null, missing.message to missing.stack)
        // A tombstone cut anywhere never throws, and keeps the frames read before the cut.
        val bytes = tombstone("segv")
        for (size in 0..bytes.size step 7) Tombstone.read(bytes.copyOf(size))
        assertNull(Tombstone.read(ByteArray(0)))
    }

    @Test
    fun anrExitsKeepTheMainThreadAndTheirOwnBuild() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val context =
            FakeContext(
                listOf(
                    FakeExit(6, 300, "dev.app", AndroidDiagnostics.summary("1.3.0", "41"), anrTrace),
                    FakeExit(4, 200, "dev.app"),
                )
            )
        val reports = AndroidDiagnostics.exitCrashes(context, sdk = 30)
        val anr = reports.first { it.type == "ANR" }
        assertEquals("Application Not Responding: Input dispatching timed out", anr.message)
        assertEquals("1.3.0" to "41", anr.version to anr.build)
        assertTrue(anr.fatal)
        assertTrue(anr.stack!!.startsWith("\"main\" prio=5 tid=1 Blocked"))
        assertTrue("at dev.pulso.sample.b.a(SourceFile:5)" in anr.stack!!)
        assertFalse("RenderThread" in anr.stack!!)
        // Exits recorded before Pulso stored a summary carry no build, rather than the current one.
        assertEquals(null, reports.first { it.type == "AndroidCrash" }.build)
        assertEquals(null, AndroidDiagnostics.parseSummary("other".toByteArray()))

        val events = mutableListOf<JSONObject>()
        val sdk =
            Pulso("pk_anr", "https://example.invalid", dir, version = "1.4.0", buildNumber = "42") { url, body ->
                val batch = JSONObject(body).optJSONArray("events") ?: org.json.JSONArray()
                repeat(batch.length()) { events.add(batch.getJSONObject(it)) }
                """{"accepted":${batch.length()},"rejected":0}"""
            }
        assertEquals(0, sdk.collectNativeCrashes(context, sdk = 29).get())
        assertEquals(null, context.manager.summary)
        assertEquals(2, sdk.collectNativeCrashes(context, sdk = 30).get())
        // This process's own build is stored for its future exit record.
        assertEquals("1.4.0" to "42", AndroidDiagnostics.parseSummary(context.manager.summary))
        sdk.track("after")
        assertTrue(sdk.flush().get())
        val error = events.first { it.optString("type") == "ANR" }
        assertEquals("41", error.getJSONObject("ctx").getString("buildNumber"))
        assertEquals("1.3.0", error.getJSONObject("ctx").getString("appVersion"))
        assertFalse(error.has("sessionId"))
        assertEquals("42", events.first { it.optString("name") == "after" }.getJSONObject("ctx").getString("buildNumber"))
        sdk.close()
        dir.deleteRecursively()
    }

    @Test
    fun coroutineCrashDispatchDoesNotRequireAThreadDispatchFrame() {
        fun frame(owner: String, method: String) = StackTraceElement(owner, method, null, -1)
        val trace = listOf(
            frame("java.lang.ThreadGroup", "uncaughtException"),
            frame("kotlinx.coroutines.internal.CoroutineExceptionHandlerImplKt", "propagateExceptionFinalResort"),
        )
        assertEquals(true, trace.any(::isCrashDispatch))
        assertEquals(false, isCrashDispatch(frame("dev.app.Worker", "uncaughtException")))
        assertEquals(false, isCrashDispatch(frame("java.lang.ThreadGroup", "interrupt")))
    }

    @Test
    fun crashHandlingIsNotAHang() {
        val entered = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        val sampled = java.util.concurrent.CountDownLatch(1)
        val reports = java.util.concurrent.atomic.AtomicInteger()
        val thread = Thread { error("test crash") }
        thread.uncaughtExceptionHandler = Thread.UncaughtExceptionHandler { _, _ ->
            entered.countDown()
            release.await(5, java.util.concurrent.TimeUnit.SECONDS)
        }
        thread.start()
        try {
            check(entered.await(2, java.util.concurrent.TimeUnit.SECONDS))
            val watchdog = HangWatchdog(100, thread, { sampled.countDown() }, { true }) { _, _ -> reports.incrementAndGet() }
            try {
                check(sampled.await(2, java.util.concurrent.TimeUnit.SECONDS))
                Thread.sleep(300)
                assertEquals(0, reports.get())
            } finally {
                watchdog.stop()
            }
        } finally {
            release.countDown()
            thread.join(2000)
        }
    }

    @Test
    fun hangsReportTheBlockedThreadOnceAndRespectConsent() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val sdk = Pulso("pk_hang", "https://example.invalid", dir, debug = true) { _, _ -> error("offline") }
        val main = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
        val mainThread = main.submit<Thread> { Thread.currentThread() }.get()
        val stop = sdk.monitorHangs(mainThread, { main.execute(it) }, thresholdMs = 100)
        val release = java.util.concurrent.CountDownLatch(1)
        main.execute { blockCheckout(release) }
        fun hangs() =
            sdk.recentErrors().get().let { list -> (0 until list.length()).map { list.getJSONObject(it) } }.filter {
                it.getString("type") == "AppHang"
            }
        val deadline = System.nanoTime() + 5_000_000_000
        while (hangs().isEmpty() && System.nanoTime() < deadline) Thread.sleep(10)
        // Still blocked for more than two thresholds: the same hang is not reported again.
        Thread.sleep(250)
        release.countDown()
        val hang = hangs().single()
        assertFalse(hang.getBoolean("fatal"))
        assertTrue("blockCheckout" in hang.getString("stack"))
        assertTrue(hang.has("sessionId"))

        sdk.configureConsent(crashes = false)
        val blocked = java.util.concurrent.CountDownLatch(1)
        main.execute { blockCheckout(blocked) }
        Thread.sleep(400)
        blocked.countDown()
        sdk.configureConsent(crashes = true)
        Thread.sleep(200)
        assertEquals(emptyList(), hangs())
        stop()
        main.shutdown()
        sdk.close()
        dir.deleteRecursively()
    }

    private fun blockCheckout(latch: java.util.concurrent.CountDownLatch) {
        latch.await()
    }

    @Test
    fun tracing() {
        val sdk = Pulso("pk_trace", "https://example.invalid", null, debug = true) { _, _ -> error("offline") }
        sdk.setTracePropagationTargets(listOf("https://api.example.invalid:443"))
        val root = sdk.beginSpan("checkout", mapOf("step" to "pay"))
        assertTrue(Regex("00-[0-9a-f]{32}-[0-9a-f]{16}-01").matches(root.traceparent))
        val child = root.child("db.query")
        child.end("error")
        child.end()
        root.end()
        val request = sdk.startRequest("POST", "https://api.example.invalid/users/123?email=a@b.invalid", root)
        assertEquals(setOf("traceparent"), request.headers.keys)
        request.end(0)
        val events = sdk.inspect().get().getJSONArray("events")
        val spans = (0 until events.length()).map { events.getJSONObject(it) }.filter { it.getString("kind") == "perf" }
        assertEquals(listOf("db.query", "checkout", "http.request"), spans.map { it.getString("name") })
        assertEquals(root.spanId, spans[0].getString("parentSpanId"))
        assertEquals("error", spans[0].getString("status"))
        assertFalse(spans[1].has("parentSpanId"))
        assertEquals(root.traceId, spans[2].getString("traceId"))
        assertEquals("/users/:id", spans[2].getJSONObject("attrs").getString("path"))
        assertEquals("error", spans[2].getString("status"))
        assertFalse(spans.toString().contains("a@b.invalid"))

        sdk.configureConsent(performance = false)
        sdk.inspect().get()
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://api.example.invalid/x").headers)
        sdk.configureConsent(performance = true)
        sdk.inspect().get()
        sdk.close()
        assertEquals(emptyMap(), sdk.startRequest("GET", "https://api.example.invalid/x").headers)
        assertEquals("", Trace.origin("ftp://api.example.invalid") ?: "")
    }
}
