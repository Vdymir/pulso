package dev.pulso

import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/**
 * Posts a JSON body and returns the text of a 200 response. Throw [PulsoHttpException] for any other
 * status, so that survey outcomes the server rejects (4xx other than 408 and 429) are dropped.
 */
typealias Sender = (URL, String) -> String

private fun post(url: URL, body: String): String {
    val connection = url.openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toByteArray()) }
        val status = connection.responseCode
        if (status != 200)
            throw PulsoHttpException(status, retryAfterSeconds(connection.getHeaderField("Retry-After")))
        return connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
        connection.disconnect()
    }
}

class Pulso(
    publicKey: String,
    endpoint: String,
    directory: File? = null,
    private val platform: String = "android",
    internal val version: String? = null,
    private val debug: Boolean = false,
    private val excludeScreens: Set<String> = emptySet(),
    private val eventSampleRates: Map<String, Double> = emptyMap(),
    private val beforeSend: (JSONObject) -> Boolean = { true },
    /** The build number (Android versionCode). R8 mappings are matched by version and build. */
    internal val buildNumber: String? = null,
    private val send: Sender = ::post,
) : AutoCloseable {
    constructor(
        publicKey: String,
        endpoint: String,
        directory: File?,
        platform: String,
        version: String?,
        send: Sender,
    ) : this(publicKey, endpoint, directory, platform, version, debug = false, send = send)

    private val base = endpoint.trimEnd('/')
    private val key = URLEncoder.encode(publicKey, "UTF-8")
    private val file = directory?.let { File(it, "pulso-$key.json") }
    /** Whether this key had stored state before this process created the client. */
    private val preexisting = file?.isFile == true
    private var releaseVersion: String? = null
    private var releaseBuild: String? = null
    private var launched = false
    private val worker =
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "Pulso").apply { isDaemon = true }
        }
    private val queue = mutableListOf<JSONObject>()

    // The pause a `Retry-After` asked for, in memory only and on the monotonic clock. Worker-confined.
    private var pausedAt = 0L
    private var pauseNanos = 0L

    private fun pauseLeft() = (pauseNanos - (System.nanoTime() - pausedAt)).coerceAtLeast(0)

    private fun id() = UUID.randomUUID().toString()

    private var anon = id()
    private var user: String? = null
    private var session = id()
    private var started = 0L
    @Volatile private var enabled = true
    private var flags = JSONObject()

    @Volatile private var crashes = true
    private var nativeCursor = 0L
    @Volatile internal var handlesJvmCrashes = false
    private val crashFile = directory?.let { File(it, "pulso-$key.crash") }
    @Volatile private var performance = true
    @Volatile private var propagationTargets = emptySet<String>()
    private val exposures = mutableMapOf<String, String>()
    private val secret =
        Regex(
            "password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card",
            RegexOption.IGNORE_CASE,
        )
    private val emailPattern = Regex("""[\w.+-]+@[\w.-]+\.[a-z]{2,}""", RegexOption.IGNORE_CASE)
    private val bearer = Regex("""Bearer\s+\S+""", RegexOption.IGNORE_CASE)
    private val querySecret =
        Regex("""([?&](?:token|key|password|secret)=)[^&\s]+""", RegexOption.IGNORE_CASE)
    private val routeId = Regex("[0-9]+|[a-fA-F0-9-]{32,36}")

    private fun route(name: String): String? {
        if (name in excludeScreens) return null
        val normalized =
            name.substringBefore('?').substringBefore('#').split('/').joinToString("/") {
                if (routeId.matches(it)) "[id]" else it
            }
        return normalized.takeIf { it.isNotBlank() && it !in excludeScreens }
    }

    private fun redactText(value: String) =
        querySecret.replace(
            bearer.replace(emailPattern.replace(value, "[email]"), "Bearer [redacted]")
        ) {
            it.groupValues[1] + "[redacted]"
        }

    private val identifiers = setOf("id", "userId", "anonymousId", "externalId", "sessionId")
    private var ready = false
    private var sent = 0
    private var customer: String? = null
    private var subscription: Pair<Boolean, List<String>>? = null
    private val launch = System.nanoTime()
    private val history = mutableListOf<JSONObject>()
    private val crumbs = mutableListOf<JSONObject>()
    private val outbox = mutableListOf<JSONObject>()
    private val extras = mutableMapOf<String, Any?>()
    private val overrides = mutableMapOf<String, Any>()
    private val listeners = mutableSetOf<() -> Unit>()
    // Surveys: an in-memory cache, a persisted outbox of outcomes and the persisted IDs of surveys
    // completed or dismissed on this device. Everything runs on the worker, one fetch at a time.
    private var surveyCache = emptyList<PulsoSurvey>()
    private var surveysAt = 0L
    private var surveysFailedAt = 0L
    private val surveyOutbox = mutableListOf<JSONObject>()
    private val surveysDone = mutableSetOf<String>()
    private val surveysTriggered = mutableSetOf<String>()
    private val surveyListeners = mutableSetOf<(PulsoSurvey) -> Unit>()

    private fun changed() = listeners.toList().forEach { runCatching(it) }

    fun subscribe(listener: () -> Unit): () -> Unit {
        enqueue { listeners.add(listener) }
        return { enqueue { listeners.remove(listener) } }
    }

    private fun allowed(kind: String) =
        if (kind == "error") crashes else enabled && (kind != "perf" || performance)

    init {
        val url = URL(base)
        require(
            publicKey.startsWith("pk_") &&
                (url.protocol == "https" ||
                    (url.protocol == "http" &&
                        url.host in listOf("localhost", "127.0.0.1", "10.0.2.2")))
        )
        val savedFile = file
        if (savedFile?.isFile == true)
            runCatching {
                val state = JSONObject(savedFile.readText())
                anon = state.getString("anon")
                enabled = state.optBoolean("enabled", true)
                crashes = state.optBoolean("crashes", true)
                performance = state.optBoolean("performance", true)
                nativeCursor = state.optLong("nativeCursor", 0)
                releaseVersion = state.optString("appVersion").ifEmpty { null }
                releaseBuild = state.optString("appBuild").ifEmpty { null }
                val messages = state.optJSONArray("feedback") ?: JSONArray()
                if (enabled) repeat(messages.length()) { outbox.add(messages.getJSONObject(it)) }
                val outcomes = state.optJSONArray("surveyOutbox") ?: JSONArray()
                if (enabled) repeat(outcomes.length()) { surveyOutbox.add(outcomes.getJSONObject(it)) }
                val done = state.optJSONArray("surveysDone") ?: JSONArray()
                repeat(done.length()) { surveysDone.add(done.getString(it)) }
                val saved = state.getJSONArray("events")
                repeat(saved.length()) {
                    saved.getJSONObject(it).let { e ->
                        if (allowed(e.getString("kind"))) queue.add(e)
                    }
                }
            }
        crashFile
            ?.takeIf { it.isFile }
            ?.let { pending ->
                val report = runCatching { JSONObject(pending.readText()) }.getOrNull()
                pending.delete()
                if (report != null) enqueue { record("error", report) }
            }
        worker.scheduleWithFixedDelay({ drain() }, 5, 15, TimeUnit.SECONDS)
    }

    private fun persist() {
        val target = file ?: return
        runCatching {
            target.parentFile?.mkdirs()
            val tmp = File(target.path + ".tmp")
            tmp.writeText(
                JSONObject()
                    .put("anon", anon)
                    .put("enabled", enabled)
                    .put("crashes", crashes)
                    .put("performance", performance)
                    .put("nativeCursor", nativeCursor)
                    .put("appVersion", releaseVersion)
                    .put("appBuild", releaseBuild)
                    .put("feedback", JSONArray(outbox))
                    .put("surveyOutbox", JSONArray(surveyOutbox))
                    .put("surveysDone", JSONArray(surveysDone.sorted()))
                    .put("events", JSONArray(queue))
                    .toString()
            )
            check(tmp.renameTo(target))
        }
    }

    private fun context() =
        JSONObject().put("platform", platform).put("appVersion", version).put("buildNumber", buildNumber)

    private fun redact(value: Any, key: String = ""): Any =
        when {
            secret.containsMatchIn(key) -> "[redacted]"
            value is JSONObject ->
                JSONObject().also { copy ->
                    value.keys().forEach { k -> copy.put(k, redact(value.get(k), k)) }
                }
            value is JSONArray ->
                JSONArray().also { copy ->
                    repeat(value.length()) { copy.put(redact(value.get(it))) }
                }
            value is String && key !in identifiers -> redactText(value)
            else -> value
        }

    private fun record(kind: String, fields: JSONObject, native: Boolean = false) {
        if (!allowed(kind)) return
        // Reports of an earlier process never belong to the current session.
        val detached = native || !enabled || fields.optBoolean("fatal", false)
        if (!detached && started == 0L) {
            started = System.currentTimeMillis()
            record("session_start", JSONObject())
        }
        val event = fields.put("kind", kind).put("id", id())
        if (!event.has("ts")) event.put("ts", System.currentTimeMillis())
        if (!event.has("ctx")) event.put("ctx", context())
        if (!detached) {
            event.put("sessionId", session).put("anonymousId", anon).put("userId", user)
            if (kind == "error") event.put("breadcrumbs", JSONArray(crumbs))
        }
        if (!runCatching { beforeSend(event) }.getOrDefault(false)) return
        val raw = redact(event).toString()
        if (raw.toByteArray().size > 18000) return
        queue.add(JSONObject(raw))
        if (debug || kind == "error") history.add(queue.last())
        if (history.size > 50) history.removeAt(0)
        if (queue.size > 500) queue.removeAt(0)
        persist()
        if (queue.size == 50) drain()
        if (kind == "track" && surveyListeners.isNotEmpty()) {
            val name = event.optString("name")
            enqueue { fireSurvey(name) }
        }
    }

    private fun request(route: String, data: JSONObject) =
        try {
            JSONObject(send(URL("$base/v1/$route?key=$key"), data.toString()))
        } catch (error: PulsoHttpException) {
            // Flags and surveys are not limited, so they never start a pause.
            if (route == "ingest" || route == "feedback" || route == "surveys/responses") throttle(error)
            throw error
        }

    private fun throttle(error: PulsoHttpException) {
        val seconds = error.retryAfter ?: return
        if ((error.status != 429 && error.status != 503) || seconds <= 0) return
        val wait = TimeUnit.SECONDS.toNanos(seconds.coerceAtMost(3600))
        if (wait > pauseLeft()) {
            pausedAt = System.nanoTime()
            pauseNanos = wait
        }
    }

    /** Let [seconds] of the pause go by (tests). */
    internal fun elapsePause(seconds: Double) = enqueue { pausedAt -= (seconds * 1e9).toLong() }

    private fun drain(): Boolean =
        runCatching {
                // Nothing queued goes out while paused; the scheduled drain resumes afterwards.
                if (pauseLeft() > 0) return@runCatching false
                while (queue.isNotEmpty()) {
                    val batch = queue.take(50)
                    val sdk =
                        JSONObject()
                            .put("name", "pulso-kotlin")
                            .put("language", "kotlin")
                            .put("version", "0.5.1")
                            .put("protocol", 1)
                    val result =
                        request(
                            "ingest",
                            JSONObject().put("events", JSONArray(batch)).put("sdk", sdk),
                        )
                    check(
                        result.getInt("accepted") in 0..batch.size &&
                            result.getInt("rejected") == batch.size - result.getInt("accepted")
                    )
                    sent += result.getInt("accepted")
                    queue.subList(0, batch.size).clear()
                    persist()
                }
                while (enabled && surveyOutbox.isNotEmpty()) {
                    val item = surveyOutbox.first()
                    try {
                        check(request("surveys/responses", item).optBoolean("accepted"))
                    } catch (error: PulsoHttpException) {
                        // Retry 408, 429 and 5xx later with the same ID; drop what the server rejected.
                        if (error.status !in 400..499 || error.status == 408 || error.status == 429) throw error
                    }
                    surveyOutbox.removeAt(0)
                    persist()
                }
                while (enabled && outbox.isNotEmpty()) {
                    val item = outbox.first()
                    check(request("feedback", item).getString("id") == item.getString("id"))
                    outbox.removeAt(0)
                    persist()
                }
                true
            }
            .getOrDefault(false)

    private fun enqueue(block: () -> Unit) {
        if (!worker.isShutdown) worker.execute { runCatching(block) }
    }

    fun track(name: String, props: Map<String, Any?> = emptyMap()) = enqueue {
        if (kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0)) return@enqueue
        record("track", JSONObject().put("name", name).put("props", JSONObject(extras + props)))
    }

    fun screen(name: String, props: Map<String, Any?> = emptyMap()) = enqueue {
        record(
            "screen",
            JSONObject()
                .put("name", route(name) ?: return@enqueue)
                .put("props", JSONObject(extras + props)),
        )
    }

    fun setSuperProperties(props: Map<String, Any?>) = enqueue { if (enabled) extras.putAll(props) }

    fun screenDuration(name: String, ms: Double) {
        if (ms > 0)
            metric("screen.duration", ms, attrs = mapOf("screen" to (route(name) ?: return)))
    }

    fun markAppReady() = enqueue {
        if (!ready && enabled && performance) {
            ready = true
            record(
                "perf",
                JSONObject()
                    .put("name", "app.start")
                    .put("unit", "ms")
                    .put("value", (System.nanoTime() - launch) / 1e6)
                    .put("attrs", JSONObject().put("type", "cold"))
                    .put("traceId", Trace.id(16))
                    .put("spanId", Trace.id(8))
                    .put("status", "ok"),
            )
        }
    }

    fun startSpan(name: String, attrs: Map<String, Any> = emptyMap()): () -> Double {
        val start = System.nanoTime()
        val duration by lazy {
            ((System.nanoTime() - start) / 1e6).also { metric(name, it, attrs = attrs) }
        }
        return { duration }
    }

    /** Start a span. Pass [parent] to nest it in the parent's trace; otherwise it starts a new trace. */
    fun beginSpan(
        name: String,
        attrs: Map<String, Any> = emptyMap(),
        parent: PulsoSpan? = null,
    ): PulsoSpan = PulsoSpan(this, name, attrs, parent)

    /** Start a `screen.load` span. End it when the screen shows its content. */
    fun startScreenLoad(screen: String, parent: PulsoSpan? = null): PulsoSpan {
        val name = route(screen)
        return PulsoSpan(this, "screen.load", name?.let { mapOf("screen" to it) } ?: emptyMap(), parent, name != null)
    }

    /** Origins (`https://api.example.com`) whose requests get a `traceparent` header. Empty by default. */
    fun setTracePropagationTargets(origins: List<String>) {
        propagationTargets = origins.mapNotNull { Trace.origin(it) }.toSet()
    }

    /**
     * Start an `http.request` span for a request your code sends. Add [PulsoRequest.headers] to the
     * request and call [PulsoRequest.end] when it finishes. Only the host and route are recorded.
     */
    fun startRequest(method: String, url: String, parent: PulsoSpan? = null): PulsoRequest {
        val (host, path) = Trace.normalize(url)
        val attrs = mapOf("method" to method.uppercase().take(16), "host" to host, "path" to path)
        val span = PulsoSpan(this, "http.request", attrs, parent)
        val allowed = !worker.isShutdown && enabled && performance && Trace.origin(url) in propagationTargets
        return PulsoRequest(span, if (allowed) mapOf("traceparent" to span.traceparent) else emptyMap())
    }

    internal fun recordSpan(span: PulsoSpan, duration: Double, status: String, attrs: Map<String, Any>) =
        enqueue {
            record(
                "perf",
                JSONObject()
                    .put("name", span.name)
                    .put("unit", "ms")
                    .put("value", duration)
                    .put("attrs", JSONObject(attrs))
                    .put("traceId", span.traceId)
                    .put("spanId", span.spanId)
                    .put("parentSpanId", span.parentSpanId)
                    .put("status", status),
            )
        }

    fun <T> measure(name: String, action: () -> T): T {
        val end = startSpan(name)
        try {
            return action()
        } finally {
            end()
        }
    }

    fun addBreadcrumb(category: String, message: String, data: Map<String, Any?> = emptyMap()) =
        enqueue {
            if (enabled && crashes) {
                crumbs.add(
                    JSONObject()
                        .put("category", category.take(40))
                        .put("message", message.take(300))
                        .put("ts", System.currentTimeMillis())
                        .put("data", JSONObject(data))
                )
                if (crumbs.size > 20) crumbs.removeAt(0)
            }
        }

    fun captureMessage(message: String) = enqueue {
        record(
            "error",
            JSONObject()
                .put("type", "Message")
                .put("message", message.take(4000))
                .put("fatal", false),
        )
    }

    /**
     * Record a crash, ANR or hang that the operating system reported for an earlier process. It is
     * detached from the current session. [version] and [build] name the build that produced it.
     */
    fun captureNativeCrash(
        type: String,
        ts: Long,
        stack: String? = null,
        version: String? = null,
        message: String = "Native crash",
        fatal: Boolean = true,
        build: String? = null,
    ) = enqueue {
        if (ts > 0)
            record(
                "error",
                JSONObject()
                    .put("type", type.take(200))
                    .put("message", message.take(4000))
                    .put("ts", ts)
                    .put("stack", stack?.take(10000))
                    .put("fatal", fatal)
                    .put("handled", false)
                    .put("tags", JSONObject().put("source", "native"))
                    .put(
                        "ctx",
                        JSONObject()
                            .put("platform", platform)
                            .put("appVersion", version)
                            .put("buildNumber", build),
                    ),
                native = true,
            )
    }

    /** Record a main thread hang seen by [monitorHangs] in this process. */
    internal fun captureHang(blockedMs: Long, trace: Array<StackTraceElement>) = enqueue {
        val stack =
            "AppHang: Main thread blocked for at least $blockedMs ms\n" +
                trace.joinToString("\n") { "\tat $it" }
        record(
            "error",
            JSONObject()
                .put("type", "AppHang")
                .put("message", "Main thread blocked for at least $blockedMs ms")
                .put("stack", stack.take(10000))
                .put("fatal", false)
                .put("handled", false)
                .put("tags", JSONObject().put("source", "watchdog")),
        )
    }

    internal val reportsCrashes
        get() = crashes && !worker.isShutdown

    /** Record crash reports newer than the last forwarded one. Completes with the count. */
    fun captureNativeCrashes(reports: List<NativeCrash>): Future<Int> =
        worker.submit<Int> {
            if (!crashes) return@submit 0
            val fresh = reports.filter { it.ts > nativeCursor }
            fresh.forEach {
                captureNativeCrash(it.type, it.ts, it.stack, it.version, it.message, it.fatal, it.build)
            }
            fresh.maxOfOrNull { it.ts }?.let {
                nativeCursor = it
                persist()
            }
            fresh.size
        }

    /**
     * Save uncaught JVM exceptions to disk before the process ends and send them on the next
     * launch. The previous default handler still runs. Requires a directory. Returns an uninstaller.
     */
    fun installCrashHandler(): () -> Unit {
        val target = crashFile ?: return {}
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        val handler =
            Thread.UncaughtExceptionHandler { thread, error ->
                if (crashes)
                    runCatching {
                        target.parentFile?.mkdirs()
                        target.writeText(
                            JSONObject()
                                .put("type", error.javaClass.simpleName.ifEmpty { "Throwable" })
                                .put("message", error.message.orEmpty().take(4000))
                                .put("stack", error.stackTraceToString().take(10000))
                                .put("ts", System.currentTimeMillis())
                                .put("fatal", true)
                                .put("handled", false)
                                .put("tags", JSONObject().put("source", "jvm"))
                                .put("ctx", context())
                                .toString()
                        )
                    }
                previous?.uncaughtException(thread, error)
            }
        Thread.setDefaultUncaughtExceptionHandler(handler)
        handlesJvmCrashes = true
        return {
            if (Thread.getDefaultUncaughtExceptionHandler() === handler)
                Thread.setDefaultUncaughtExceptionHandler(previous)
            handlesJvmCrashes = false
        }
    }

    fun metric(
        name: String,
        value: Double,
        unit: String = "ms",
        attrs: Map<String, Any> = emptyMap(),
    ) = enqueue {
        record(
            "perf",
            JSONObject()
                .put("name", name)
                .put("unit", unit)
                .put("value", value)
                .put("attrs", JSONObject(attrs)),
        )
    }

    fun captureException(error: Throwable) = enqueue {
        record(
            "error",
            JSONObject()
                .put("type", error.javaClass.simpleName)
                .put("message", error.message.orEmpty().take(4000))
                .put("stack", error.stackTraceToString().take(10000))
                .put("fatal", false),
        )
    }

    fun identify(userId: String, traits: Map<String, Any?> = emptyMap()) = enqueue {
        if (!enabled) return@enqueue
        if (user != null && user != userId) rotate()
        user = userId
        flags = JSONObject()
        overrides.clear()
        exposures.clear()
        dropSurveys()
        changed()
        record("identify", JSONObject().put("traits", JSONObject(traits)))
    }

    private fun rotate() {
        exposures.clear()
        extras.clear()
        history.clear()
        crumbs.clear()
        overrides.clear()
        customer = null
        subscription = null
        user = null
        anon = id()
        session = id()
        started = 0
        flags = JSONObject()
        dropSurveys()
        surveysDone.clear()
        persist()
    }

    fun reset() = enqueue {
        rotate()
        changed()
    }

    fun linkRevenueCat(appUserId: String) = enqueue {
        record("alias", JSONObject().put("externalId", appUserId).put("provider", "revenuecat"))
    }

    fun setConsent(granted: Boolean) = configureConsent(granted, granted, granted)

    fun configureConsent(
        analytics: Boolean? = null,
        crashes: Boolean? = null,
        performance: Boolean? = null,
    ) = enqueue {
        enabled = analytics ?: enabled
        this.crashes = crashes ?: this.crashes
        this.performance = performance ?: this.performance
        queue.removeAll { !allowed(it.getString("kind")) }
        history.clear()
        crumbs.clear()
        if (!enabled) {
            queue.removeAll { it.has("sessionId") }
            outbox.clear()
            surveyOutbox.clear()
            rotate()
        } else persist()
        changed()
    }

    fun consent() =
        worker.submit<Map<String, Boolean>> {
            mapOf(
                "analytics" to enabled,
                "crashes" to crashes,
                "performance" to (enabled && performance),
            )
        }

    fun anonymousId() = worker.submit<String?> { if (enabled) anon else null }

    fun sessionId() = worker.submit<String> { session }

    fun inspect() =
        worker.submit<JSONObject> {
            JSONObject()
                .put("session", session)
                .put("user", user)
                .put("sent", sent)
                .put("pending", queue.size)
                .put("events", if (debug) JSONArray(history.toString()) else JSONArray())
        }

    fun recentErrors() =
        worker.submit<JSONArray> {
            JSONArray(history.filter { it.optString("kind") == "error" }.toString())
        }

    fun clearInspector() = enqueue { history.clear() }

    fun background() = enqueue {
        if (started != 0L)
            record(
                "session_end",
                JSONObject().put("durationMs", System.currentTimeMillis() - started),
            )
        started = 0
        session = id()
        exposures.clear()
        drain()
    }

    fun refreshFlags(): Future<Boolean> =
        worker.submit<Boolean> {
            enabled &&
                runCatching {
                        val ctx = context().put("anonymousId", anon).put("userId", user)
                        flags =
                            request("flags", JSONObject().put("context", ctx))
                                .getJSONObject("flags")
                        changed()
                        true
                    }
                    .getOrDefault(false)
        }

    fun flag(name: String): Future<Any?> =
        worker.submit<Any?> { overrides[name] ?: flags.opt(name) }

    fun allFlags() =
        worker.submit<JSONObject> {
            JSONObject(flags.toString()).also { copy ->
                overrides.forEach { (key, value) -> copy.put(key, value) }
            }
        }

    fun simulateFlag(name: String, value: Any? = null) = enqueue {
        if (!debug) return@enqueue
        if (value == null) overrides.remove(name) else overrides[name] = value
        changed()
    }

    fun experiment(name: String): Future<String?> =
        worker.submit<String?> {
            val variant = if (name in overrides) null else flags.opt(name) as? String
            if (variant != null && exposures.put(name, variant) != variant)
                record(
                    "track",
                    JSONObject()
                        .put("name", "experiment_exposure")
                        .put("props", JSONObject().put("experiment", name).put("variant", variant)),
                )
            variant
        }

    /**
     * Records where this app open came from as a `campaign_open` event with only the campaign fields.
     * Does nothing without analytics consent or when source, medium and campaign are all missing.
     */
    fun trackCampaign(campaign: PulsoCampaign) = enqueue {
        val props = campaign.props() ?: return@enqueue
        record("track", JSONObject().put("name", "campaign_open").put("props", JSONObject(props)))
    }

    /** Record a reserved lifecycle event with only its own props: no super properties. */
    private fun reserved(name: String, props: JSONObject) {
        if (kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0)) return
        record("track", JSONObject().put("name", name).put("props", props))
    }

    /**
     * Once per launch: `app_installed` or `app_updated` when the stored version and build differ from
     * this client's, then the cold `app_opened`. Detection needs a directory and a version.
     */
    internal fun recordLaunch() = enqueue {
        if (launched) return@enqueue
        launched = true
        val current = version
        if (current != null && file != null) {
            val props = JSONObject().put("version", current.take(100)).put("build", buildNumber?.take(100))
            val previous = releaseVersion
            if (previous != null) {
                if (previous != current || releaseBuild != buildNumber)
                    reserved(
                        "app_updated",
                        props.put("previousVersion", previous.take(100)).put("previousBuild", releaseBuild?.take(100)),
                    )
            } else if (!preexisting) {
                // Without earlier state this is the first launch with Pulso, not an SDK upgrade.
                reserved("app_installed", props)
            }
            releaseVersion = current
            releaseBuild = buildNumber
            persist()
        }
        reserved("app_opened", JSONObject().put("fromBackground", false))
    }

    internal fun appOpened() = enqueue { reserved("app_opened", JSONObject().put("fromBackground", true)) }

    internal fun appBackgrounded() {
        enqueue { reserved("app_backgrounded", JSONObject()) }
        background()
    }

    fun pendingFeedback() = worker.submit<Int> { outbox.size }

    /** Survey outcomes waiting to be sent. */
    fun pendingSurveyResponses() = worker.submit<Int> { surveyOutbox.size }

    /**
     * Surveys this person may see now, without those completed or dismissed on this device. Uses a
     * cache of up to 5 minutes. Empty without analytics consent or after [close].
     */
    fun surveys(): Future<List<PulsoSurvey>> =
        submit(emptyList()) {
            if (enabled && !fresh()) loadSurveys()
            eligible()
        }

    /**
     * Call [listener] on the SDK's worker thread with the first eligible survey whose trigger is an
     * event this client records. Each survey fires at most once per process, only with analytics
     * consent. Returns a function that removes the listener.
     */
    fun onSurvey(listener: (PulsoSurvey) -> Unit): () -> Unit {
        enqueue { surveyListeners.add(listener) }
        return { enqueue { surveyListeners.remove(listener) } }
    }

    /** Record that the app displayed the survey. It is still offered later. */
    fun surveyShown(id: String) = surveyOutcome(id, "shown", null)

    /** Record that the person closed the survey without finishing it. It is never offered again. */
    fun dismissSurvey(id: String) = surveyOutcome(id, "dismissed", null)

    /**
     * Record the answers, keyed by question ID. The survey is never offered again. Like [feedback],
     * completes with true once everything queued was sent and false while it waits for a retry.
     */
    fun completeSurvey(id: String, answers: Map<String, Any>) = surveyOutcome(id, "completed", answers)

    /** Treat the cached surveys as stale (tests). */
    internal fun expireSurveyCache() = enqueue { surveysAt = 0 }

    private fun <T> submit(closed: T, task: () -> T): Future<T> =
        try {
            worker.submit(Callable { task() })
        } catch (_: RejectedExecutionException) {
            CompletableFuture.completedFuture(closed)
        }

    private fun fresh() = surveysAt != 0L && System.currentTimeMillis() - surveysAt < 300_000

    private fun eligible() = if (enabled) surveyCache.filter { it.id !in surveysDone } else emptyList()

    private fun dropSurveys() {
        surveyCache = emptyList()
        surveysAt = 0
        surveysFailedAt = 0
    }

    private fun loadSurveys() {
        val body =
            JSONObject()
                .put("platform", platform)
                .put("appVersion", version)
                .put("userId", user)
                .put("anonymousId", anon)
        runCatching {
                val list = request("surveys", body).getJSONArray("surveys")
                surveyCache = (0 until list.length()).mapNotNull { parseSurvey(list.optJSONObject(it)) }
                surveysAt = System.currentTimeMillis()
                surveysFailedAt = 0
            }
            // Keep the previous cache.
            .onFailure { surveysFailedAt = System.currentTimeMillis() }
    }

    private fun fireSurvey(name: String) {
        if (!enabled || worker.isShutdown || surveyListeners.isEmpty()) return
        // After a failed fetch, events wait a minute before fetching again, so offline apps don't
        // retry on every event. The previous cache still answers.
        if (!fresh() && System.currentTimeMillis() - surveysFailedAt >= 60_000) loadSurveys()
        val survey = eligible().firstOrNull { it.trigger == name && it.id !in surveysTriggered } ?: return
        surveysTriggered.add(survey.id)
        surveyListeners.toList().forEach { runCatching { it(survey) } }
    }

    private fun surveyOutcome(id: String, kind: String, answers: Map<String, Any>?): Future<Boolean> =
        submit(false) {
            if (!enabled || id.isEmpty() || id.length > 100) return@submit false
            val item =
                JSONObject()
                    .put("id", id())
                    .put("surveyId", id)
                    .put("kind", kind)
                    .put("ts", System.currentTimeMillis())
                    .put("platform", platform)
                    .put("appVersion", version)
                    .put("anonymousId", anon)
                    .put("userId", user)
                    .put("sessionId", session)
            if (answers != null) item.put("answers", JSONObject(answers))
            // Completed and dismissed surveys are never offered again, even before the server knows.
            if (kind != "shown") surveysDone.add(id)
            surveyOutbox.add(item)
            if (surveyOutbox.size > 50) surveyOutbox.removeAt(0)
            persist()
            drain()
        }

    fun feedback(
        message: String,
        kind: String = "idea",
        email: String? = null,
        screenshot: String? = null,
        metadata: Map<String, Any?> = emptyMap(),
    ): Future<Boolean> =
        worker.submit<Boolean> {
            if (
                !enabled ||
                    message.isBlank() ||
                    message.length > 10000 ||
                    kind !in listOf("bug", "idea", "other") ||
                    (email?.length ?: 0) > 200 ||
                    (screenshot?.length ?: 0) > 8000000
            )
                return@submit false
            val item =
                context()
                    .put("id", id())
                    .put("kind", kind)
                    .put("message", message)
                    .put("anonymousId", anon)
                    .put("userId", user)
                    .put("sessionId", session)
                    .put("email", email)
                    .put("screenshot", screenshot)
                    .put("metadata", redact(JSONObject(metadata)))
            outbox.add(item)
            if (outbox.size > 10) outbox.removeAt(0)
            persist()
            drain()
        }

    fun reportBug(message: String, screenshot: String? = null) =
        feedback(message, "bug", screenshot = screenshot)

    fun requestFeature(message: String) = feedback(message)

    fun updateSubscription(id: String, active: List<String>, entitlement: String? = null) =
        enqueue {
            if (!enabled) return@enqueue
            if (customer != id) {
                record("alias", JSONObject().put("externalId", id).put("provider", "revenuecat"))
                customer = id
                subscription = null
            }
            val keys = active.distinct().sorted()
            val premium = entitlement?.let { it in keys } ?: keys.isNotEmpty()
            extras["premium"] = premium
            val signature = premium to keys
            if (subscription != signature)
                record(
                    "track",
                    JSONObject()
                        .put(
                            "name",
                            if (subscription == null) "subscription_status"
                            else "subscription_changed",
                        )
                        .put("props", JSONObject(extras).put("entitlements", JSONArray(keys))),
                )
            subscription = signature
        }

    fun <T> commerce(
        kind: String,
        product: String? = null,
        cancelled: (Throwable) -> Boolean = { it is java.util.concurrent.CancellationException },
        action: () -> T,
    ): T {
        val props = if (product == null) emptyMap() else mapOf("product" to product)
        track(if (kind == "paywall") "paywall_viewed" else kind + "_started", props)
        try {
            val result = action()
            if (kind != "paywall") track(kind + "_completed", props)
            return result
        } catch (error: Throwable) {
            track(kind + if (cancelled(error)) "_cancelled" else "_failed", props)
            throw error
        } finally {
            if (kind == "paywall") track("paywall_closed")
        }
    }

    fun flush(): Future<Boolean> = worker.submit<Boolean> { drain() }

    override fun close() {
        worker.shutdown()
    }
}
