package dev.pulso

import java.io.File
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.WeakHashMap
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONArray
import org.json.JSONObject

/**
 * Posts a JSON body and returns the text of a 200 response. Throw [PulsoHttpException] for any other
 * status, so that survey outcomes the server rejects (4xx other than 408 and 429) are dropped.
 */
typealias Sender = (URL, String) -> String

class Pulso(
    publicKey: String,
    endpoint: String,
    directory: File? = null,
    internal val platform: String = "android",
    internal val version: String? = null,
    private val debug: Boolean = false,
    internal val excludeScreens: Set<String> = emptySet(),
    internal val eventSampleRates: Map<String, Double> = emptyMap(),
    private val beforeSend: (JSONObject) -> Boolean = { true },
    internal val buildNumber: String? = null,
    /** Enabled modules. */
    modules: Set<PulsoModule> = PulsoModule.entries.toSet(),
    internal val deployment: PulsoDeployment = PulsoDeployment(),
    configKey: String? = null,
    configDefaults: Map<String, Any?> = emptyMap(),
    internal val configRefreshIntervalMs: Long = 5 * 60_000,
    internal val configFetch: ConfigFetcher = ::defaultConfigFetch,
    internal val send: Sender = ::postJson,
) : AutoCloseable {
    constructor(
        publicKey: String,
        endpoint: String,
        directory: File?,
        platform: String,
        version: String?,
        send: Sender,
    ) : this(publicKey, endpoint, directory, platform, version, debug = false, send = send)

    internal val sdk
        get() =
            JSONObject()
                .put("name", "pulso-kotlin")
                .put("language", "kotlin")
                .put("version", "0.15.0")
                .put("protocol", 1)

    internal val base = endpoint.trimEnd('/')
    internal val key = URLEncoder.encode(publicKey, "UTF-8")
    internal val file = directory?.let { File(it, "pulso-$key.json") }
    /** Whether this key had stored state before this process created the client. */
    internal val preexisting = file?.isFile == true
    internal var releaseVersion: String? = null
    internal var releaseBuild: String? = null
    internal var launched = false
    internal val worker =
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "Pulso").apply { isDaemon = true }
        }
    internal val queue = mutableListOf<JSONObject>()
    /** The encoded copy of each queued event, by identity. Events never change once queued. */
    internal val encoded = WeakHashMap<JSONObject, ByteArray>()

    // Retry-After pause is monotonic and worker-confined.
    internal var pausedAt = 0L
    internal var pauseNanos = 0L

    internal fun id() = UUID.randomUUID().toString()

    internal var anon = id()
    internal var user: String? = null
    internal var session = id()
    internal var started = 0L
    internal val access = Access(modules)
    /** Consent that was withdrawn and the worker has not applied yet. No header goes out meanwhile. */
    internal val withdrawals = AtomicInteger()
    internal val enabled
        get() = access.analytics

    internal val crashes
        get() = access.crashes

    internal val performance
        get() = access.performance

    internal var flags = JSONObject()
    internal val configState = ConfigState(base, publicKey, directory, configKey, configDefaults)
    internal var nativeCursor = 0L
    @Volatile internal var handlesJvmCrashes = false
    internal val crashFile = directory?.let { File(it, "pulso-$key.crash") }
    @Volatile internal var propagationTargets = emptySet<String>()
    internal val exposures = mutableMapOf<String, String>()

    internal var ready = false
    internal var sent = 0
    internal var customer: String? = null
    internal var subscription: Pair<Boolean, List<String>>? = null
    internal val launch = System.nanoTime()
    @Volatile internal var appLaunch = AppLaunch.current()
    internal val history = mutableListOf<JSONObject>()
    internal val crumbs = mutableListOf<JSONObject>()
    internal val outbox = mutableListOf<JSONObject>()
    internal val extras = mutableMapOf<String, Any?>()
    internal val overrides = mutableMapOf<String, Any>()
    private val listeners = mutableSetOf<() -> Unit>()
    // Surveys: an in-memory cache, a persisted outbox of outcomes and the persisted IDs of surveys
    // completed or dismissed on this device. Everything runs on the worker, one fetch at a time.
    internal var surveyCache = emptyList<PulsoSurvey>()
    internal var surveysAt = 0L
    internal var surveysFailedAt = 0L
    internal val surveyOutbox = mutableListOf<JSONObject>()
    internal val surveysDone = mutableSetOf<String>()
    internal val surveysTriggered = mutableSetOf<String>()
    internal val surveyListeners = mutableSetOf<(PulsoSurvey) -> Unit>()

    private fun changed() = listeners.toList().forEach { runCatching(it) }

    fun subscribe(listener: () -> Unit): () -> Unit {
        enqueue { listeners.add(listener) }
        return { enqueue { listeners.remove(listener) } }
    }

    init {
        val url = URL(base)
        require(
            publicKey.startsWith("pk_") &&
                (url.protocol == "https" ||
                    (url.protocol == "http" &&
                        url.host in listOf("localhost", "127.0.0.1", "10.0.2.2")))
        )
        restore()
        restoreConfig()
        recordSavedCrash()
        worker.scheduleWithFixedDelay({ drain() }, 5, 15, TimeUnit.SECONDS)
        startConfigRefresh()
    }

    internal fun record(kind: String, fields: JSONObject, native: Boolean = false) {
        if (!access.allows(kind)) return
        // Reports of an earlier process never belong to the current session.
        val detached = native || fields.optBoolean("fatal", false)
        if (!detached && enabled && started == 0L) {
            started = System.currentTimeMillis()
            record("session_start", JSONObject())
        }
        val event = fields.put("kind", kind).put("id", id())
        if (!event.has("ts")) event.put("ts", System.currentTimeMillis())
        if (!event.has("ctx")) event.put("ctx", context())
        if (!detached && access.identity) {
            event.put("anonymousId", anon).put("userId", user)
            if (enabled) event.put("sessionId", session)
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

    internal fun enqueue(block: () -> Unit) {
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

    /** Record `app.start` once. Create the client in `Application.onCreate`: background starts are not recorded. */
    fun markAppReady() = recordAppStart((System.nanoTime() - launch) / 1e6)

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
    fun startRequest(method: String, url: String, parent: PulsoSpan? = null): PulsoRequest =
        traceRequest(method, url, parent)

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
            recordBreadcrumb(category, message, data)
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
        if (ts > 0) recordNativeCrash(NativeCrash(type, ts, stack, version, message, fatal, build))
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
        return saveUncaughtExceptions(target)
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
        if (!access.identity) return@enqueue
        if (user != null && user != userId) rotate()
        user = userId
        flags = JSONObject()
        overrides.clear()
        exposures.clear()
        dropSurveys()
        changed()
        record("identify", JSONObject().put("traits", JSONObject(traits)))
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
    ) {
        val withdrawn = analytics == false || performance == false
        if (withdrawn) withdrawals.incrementAndGet()
        enqueue {
            applyConsent(analytics, crashes, performance)
            if (withdrawn) withdrawals.decrementAndGet()
            changed()
        }
    }

    fun consent() =
        worker.submit<Map<String, Boolean>> {
            mapOf(
                "analytics" to enabled,
                "crashes" to crashes,
                "performance" to (enabled && performance),
            )
        }

    fun anonymousId() = worker.submit<String?> { if (access.identity) anon else null }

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
            access.flags &&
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

    fun pendingFeedback() = worker.submit<Int> { outbox.size }

    /** Survey outcomes waiting to be sent. */
    fun pendingSurveyResponses() = worker.submit<Int> { surveyOutbox.size }

    /**
     * Surveys this person may see now, without those completed or dismissed on this device. Uses a
     * cache of up to 5 minutes. Empty without analytics consent or after [close].
     */
    fun surveys(): Future<List<PulsoSurvey>> =
        submit(emptyList()) {
            if (access.surveys && !fresh()) loadSurveys()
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

    internal fun <T> submit(closed: T, task: () -> T): Future<T> =
        try {
            worker.submit(Callable { task() })
        } catch (_: RejectedExecutionException) {
            CompletableFuture.completedFuture(closed)
        }

    fun feedback(
        message: String,
        kind: String = "idea",
        email: String? = null,
        screenshot: String? = null,
        metadata: Map<String, Any?> = emptyMap(),
    ): Future<Boolean> =
        worker.submit<Boolean> {
            queueFeedback(message, kind, email, screenshot, metadata)
        }

    fun reportBug(message: String, screenshot: String? = null) =
        feedback(message, "bug", screenshot = screenshot)

    fun requestFeature(message: String) = feedback(message)

    fun updateSubscription(id: String, active: List<String>, entitlement: String? = null) =
        enqueue {
            subscriptionStatus(id, active, entitlement)
        }

    fun <T> commerce(
        kind: String,
        product: String? = null,
        cancelled: (Throwable) -> Boolean = { it is java.util.concurrent.CancellationException },
        action: () -> T,
    ): T {
        return purchaseFlow(kind, product, cancelled, action)
    }

    fun flush(): Future<Boolean> = worker.submit<Boolean> { drain() }

    override fun close() {
        worker.shutdown()
    }
}
