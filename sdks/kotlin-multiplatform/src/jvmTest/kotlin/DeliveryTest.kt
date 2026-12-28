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
                deployment = PARITY_DEPLOYMENT,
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

    class FakeContext(exits: List<FakeExit>) {
        val manager = FakeManager(exits)

        fun getPackageName() = "dev.app"

        fun getSystemService(name: String): Any? = manager
    }

    /** Real tombstones from an Android 15 emulator, shared by the Android SDK tests. */
    private fun tombstone(name: String) = java.io.File("../../protocol/fixtures/tombstones/$name.pb").readBytes()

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
                )
            )
        val (segv, abort, broken) = AndroidDiagnostics.exitCrashes(context, sdk = 31)
        assertEquals("SIGSEGV (SEGV_MAPERR): null pointer dereference", segv.message)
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
        assertEquals("Native crash" to null, broken.message to broken.stack)
        val bytes = tombstone("segv")
        for (size in 0..bytes.size step 7) Tombstone.read(bytes.copyOf(size))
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
        val jvm = AndroidDiagnostics.exitCrashes(context, sdk = 30).single { it.type == "AndroidCrash" }
        assertEquals("JVM crash", jvm.message)
        assertEquals(null, jvm.stack)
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

    @Test
    fun formatsMetricKitStacksForSymbolication() {
        // Shape of MXCallStackTree.JSONRepresentation for a crash: the root frame is where it crashed.
        val tree =
            """
            {"callStackPerThread":true,"callStacks":[
              {"threadAttributed":false,"callStackRootFrames":[{"binaryUUID":"0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9","offsetIntoBinaryTextSegment":10,"binaryName":"libsystem_kernel.dylib","address":1}]},
              {"threadAttributed":true,"callStackRootFrames":[{"binaryUUID":"7240c87c-8bc8-3118-b7ea-c4ede7c9382a","offsetIntoBinaryTextSegment":1204,"binaryName":"Checkout","address":4294968500,"sampleCount":1,
                "subFrames":[{"binaryUUID":"7240C87C-8BC8-3118-B7EA-C4EDE7C9382A","offsetIntoBinaryTextSegment":1140,"binaryName":"Checkout","address":4294968436}]}]}
            ]}
            """
        assertEquals(
            "  at Checkout + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}\n  at Checkout + 0x474 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}",
            NativeFormat.appleFrames(tree),
        )
        assertEquals(null, NativeFormat.appleFrames("{}"))
        assertEquals("EXC_BAD_ACCESS (SIGSEGV)", NativeFormat.appleCrashMessage(1, 11))
        assertEquals("EXC_CRASH (SIGABRT): *** -[NSArray objectAtIndex:]", NativeFormat.appleCrashMessage(10, 6, "*** -[NSArray objectAtIndex:]"))
        assertEquals("Native crash", NativeFormat.appleCrashMessage(null, null))
    }

    @Test
    fun anrExitsCarryTheMainThreadAndTheirOwnBuild() {
        val trace = "\"Signal Catcher\" daemon prio=10 tid=2\n  at a.b(SourceFile:1)\n\n\"main\" prio=5 tid=1 Blocked\n  at dev.pulso.sample.b.a(SourceFile:5)\n\n"
        val context =
            FakeContext(listOf(FakeExit(6, 300, "dev.app", AndroidDiagnostics.summary("1.3.0", "41"), trace), FakeExit(4, 200, "dev.app")))
        val events = mutableListOf<JsonObject>()
        val sdk =
            Pulso("https://example.invalid", "pk_anr", "android", null, {}, appVersion = "1.4.0", buildNumber = "42") { _, body ->
                val batch = Json.parseToJsonElement(body).jsonObject.getValue("events").jsonArray
                events += batch.map { it.jsonObject }
                """{"accepted":${batch.size},"rejected":0}"""
            }
        assertEquals(2, sdk.collectNativeCrashes(context, sdk = 30))
        assertEquals("1.4.0" to "42", AndroidDiagnostics.parseSummary(context.manager.summary))
        sdk.track("after")
        assertTrue(sdk.flush())
        val anr = events.first { it["type"]?.jsonPrimitive?.content == "ANR" }
        assertEquals("Application Not Responding: Input dispatching timed out", anr.getValue("message").jsonPrimitive.content)
        assertEquals("\"main\" prio=5 tid=1 Blocked\n  at dev.pulso.sample.b.a(SourceFile:5)", anr.getValue("stack").jsonPrimitive.content)
        assertEquals("41", anr.getValue("ctx").jsonObject.getValue("buildNumber").jsonPrimitive.content)
        assertFalse("sessionId" in anr)
        val after = events.first { it["name"]?.jsonPrimitive?.content == "after" }
        assertEquals("42", after.getValue("ctx").jsonObject.getValue("buildNumber").jsonPrimitive.content)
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
    fun hangsAreHandedToTheClientsWorker() {
        val sdk = Pulso("https://example.invalid", "pk_hang", "android", null, {}, debug = true) { _, _ -> error("offline") }
        val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
        val main = java.util.concurrent.Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
        val mainThread = main.submit<Thread> { Thread.currentThread() }.get()
        val stop = worker.submit<() -> Unit> { sdk.monitorHangs(mainThread, { main.execute(it) }, { worker.execute(it) }, 100) }.get()
        val release = java.util.concurrent.CountDownLatch(1)
        main.execute { release.await() }
        fun hangs() =
            worker.submit<List<JsonObject>> { sdk.recentErrors.filter { it["type"]?.jsonPrimitive?.content == "AppHang" } }.get()
        val deadline = System.nanoTime() + 5_000_000_000
        while (hangs().isEmpty() && System.nanoTime() < deadline) Thread.sleep(10)
        // Still blocked for more than two thresholds: the same hang is not reported again.
        Thread.sleep(250)
        release.countDown()
        val hang = hangs().single()
        assertEquals(false, hang.getValue("fatal").jsonPrimitive.boolean)
        assertTrue("CountDownLatch.await" in hang.getValue("stack").jsonPrimitive.content)
        worker.submit { stop() }.get()
        main.shutdown()
        worker.shutdown()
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
