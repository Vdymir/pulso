package dev.pulso.shared

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Clock
import kotlin.time.ComparableTimeMark
import kotlin.time.ExperimentalTime
import kotlin.time.TimeSource
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.serialization.json.*

/** Confine to one worker. The host supplies its HTTP client and private app storage. */
@OptIn(ExperimentalUuidApi::class, ExperimentalTime::class)
class Pulso(
    endpoint: String,
    publicKey: String,
    internal val platform: String,
    restored: String? = null,
    internal val persist: (String?) -> Unit = {},
    private val debug: Boolean = false,
    internal val excludeScreens: Set<String> = emptySet(),
    internal val eventSampleRates: Map<String, Double> = emptyMap(),
    private val beforeSend: (JsonObject) -> Boolean = { true },
    /** App version and build number sent with every event. R8 mappings are matched by both. */
    internal val appVersion: String? = null,
    internal val buildNumber: String? = null,
    internal val post: (String, String) -> String,
) {
    constructor(
        endpoint: String,
        publicKey: String,
        platform: String,
        restored: String?,
        persist: (String?) -> Unit,
        post: (String, String) -> String,
    ) : this(endpoint, publicKey, platform, restored, persist, debug = false, post = post)

    internal val sdk
        get() = buildJsonObject {
            put("protocol", 1)
            put("language", "kotlin")
            put("name", "pulso-kmp")
            put("version", "0.10.0")
        }

    internal val base = endpoint.trimEnd('/') + "/v1/"
    internal val query = "?key=$publicKey"

    internal fun id() = Uuid.random().toString()

    internal fun now() = Clock.System.now().toEpochMilliseconds()

    internal val empty = buildJsonObject {}
    internal val launch = TimeSource.Monotonic.markNow()
    internal var appLaunch = AppLaunch.current()
    // The pause a `Retry-After` asked for, in memory only. Tests replace the clock.
    internal var clock: TimeSource.WithComparableMarks = TimeSource.Monotonic
    internal var pausedUntil: ComparableTimeMark? = null
    internal val exposures = mutableMapOf<String, String>()

    private var ready = false
    internal var anonymous = id()
    internal var session = id()
    internal var started: Long? = null
    internal var user: String? = null
    internal var enabled = true
    internal var crashes = true
    internal var performance = true
    internal var closed = false
    private var propagationTargets = emptySet<String>()
    internal val events = mutableListOf<JsonObject>()
    internal val outbox = mutableListOf<JsonObject>()
    internal val history = mutableListOf<JsonObject>()
    internal val crumbs = mutableListOf<JsonObject>()
    private val observers = mutableSetOf<() -> Unit>()
    internal var extras = empty
    internal var flags = empty
    internal val overrides = mutableMapOf<String, JsonElement>()
    internal var customer: String? = null
    internal var subscription: Pair<Boolean, List<String>>? = null
    internal var sent = 0
    internal var nativeCursor = 0L
    internal var handlesFatal = false
    /** Whether the host restored earlier state for this client. */
    internal val preexisting = restored != null
    internal var releaseVersion: String? = null
    internal var releaseBuild: String? = null
    internal var launched = false
    // Surveys: an in-memory cache, a persisted outbox of outcomes and the persisted IDs of surveys
    // completed or dismissed on this device. Triggers that need a fetch wait for the next flush.
    internal var surveyCache = emptyList<PulsoSurvey>()
    internal var surveysAt = 0L
    internal val surveyOutbox = mutableListOf<JsonObject>()
    internal val surveysDone = mutableSetOf<String>()
    internal val surveysTriggered = mutableSetOf<String>()
    internal val surveyListeners = mutableSetOf<(PulsoSurvey) -> Unit>()
    internal val waitingTriggers = mutableListOf<String>()
    // Platform integrations that hold this client elsewhere, such as MetricKit routing, let go on close.
    private val closeHooks = mutableMapOf<String, () -> Unit>()
    val pending
        get() = events.size

    val pendingFeedback
        get() = outbox.size

    /** Survey outcomes waiting to be sent. */
    val pendingSurveyResponses
        get() = surveyOutbox.size

    val anonymousId
        get() = anonymous.takeIf { enabled }

    val sessionId
        get() = session

    val consent
        get() =
            mapOf(
                "analytics" to enabled,
                "crashes" to crashes,
                "performance" to (enabled && performance),
            )

    init {
        // Only the app's public key may ship in an app, and only over HTTPS (plain HTTP on the
        // development machine or the Android emulator's alias for it), like the other SDKs.
        require(publicKey.matches(Regex("pk_[A-Za-z0-9_-]+"))) { "publicKey must be the app's public key (pk_…)" }
        require(
            endpoint.matches(Regex("https://[^/?#@\\s]+(/.*)?")) ||
                endpoint.matches(Regex("http://(localhost|127\\.0\\.0\\.1|10\\.0\\.2\\.2)(:\\d+)?(/.*)?"))
        ) { "endpoint must use HTTPS" }
        require(platform.length in 1..80)
        restored?.let { restore(it) }
    }

    internal fun allowed(kind: String) =
        if (kind == "error") crashes else enabled && (kind != "perf" || performance)

    fun subscribe(listener: () -> Unit): () -> Unit {
        observers.add(listener)
        return { observers.remove(listener) }
    }

    internal fun notifyChanges() = observers.toList().forEach { runCatching(it) }

    fun identify(value: String, traits: JsonObject = empty) {
        if (!enabled || closed) return
        require(value.length in 1..200)
        if (user != null && user != value) reset()
        user = value
        flags = empty
        exposures.clear()
        overrides.clear()
        dropSurveys()
        record("identify", buildJsonObject { put("traits", traits) })
        notifyChanges()
    }

    fun reset() = forgetPerson()

    fun setConsent(value: Boolean) = configureConsent(value, value, value)

    fun configureConsent(
        analytics: Boolean = enabled,
        crashes: Boolean = this.crashes,
        performance: Boolean = this.performance,
    ) {
        enabled = analytics
        this.crashes = crashes
        this.performance = performance
        events.removeAll { !allowed(it.getValue("kind").jsonPrimitive.content) }
        history.clear()
        crumbs.clear()
        if (!enabled) {
            events.removeAll { "sessionId" in it }
            outbox.clear()
            surveyOutbox.clear()
            reset()
        } else {
            save()
            notifyChanges()
        }
    }

    fun setSuperProperties(props: JsonObject) {
        if (enabled) extras = JsonObject(extras + props)
    }

    fun track(name: String, props: JsonObject = empty) = named("track", name, props)

    fun screen(name: String, props: JsonObject = empty) {
        route(name)?.let { named("screen", it, props) }
    }

    private fun named(kind: String, name: String, props: JsonObject) {
        if (name.length !in 1..120) return
        if (kind == "track" && kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0))
            return
        record(
            kind,
            buildJsonObject {
                put("name", name)
                put("props", JsonObject(extras + props))
            },
        )
    }

    internal fun record(kind: String, fields: JsonObject = empty, native: Boolean = false) {
        if (closed || !allowed(kind)) return
        // Reports of an earlier process never belong to the current session.
        val detached = native || !enabled || fields["fatal"] == JsonPrimitive(true)
        if (!detached && started == null) {
            started = now()
            record("session_start")
        }
        val raw = buildJsonObject {
            put("kind", kind)
            put("ts", now())
            put("id", id())
            if (!detached) {
                put("anonymousId", anonymous)
                put("sessionId", session)
                user?.let { put("userId", it) }
                if (kind == "error") put("breadcrumbs", JsonArray(crumbs.toList()))
            }
            putJsonObject("ctx") {
                put("platform", platform)
                appVersion?.let { put("appVersion", it) }
                buildNumber?.let { put("buildNumber", it) }
            }
            fields.forEach { (key, value) -> put(key, value) }
        }
        if (!runCatching { beforeSend(raw) }.getOrDefault(false)) return
        val event = redact(raw).jsonObject
        if (event.toString().encodeToByteArray().size > 18000) return
        if (pending >= 1000) events.removeAt(0)
        events.add(event)
        if (debug || kind == "error") history.add(event)
        if (history.size > 50) history.removeAt(0)
        save()
        if (kind == "track" && surveyListeners.isNotEmpty())
            (fields["name"] as? JsonPrimitive)?.content?.let { surveyTrigger(it) }
    }

    fun background(): Boolean {
        started?.let {
            record(
                "session_end",
                buildJsonObject { put("durationMs", (now() - it).coerceAtLeast(0)) },
            )
        }
        exposures.clear()
        started = null
        session = id()
        return flush()
    }

    fun metric(name: String, value: Double, unit: String = "ms", attrs: JsonObject = empty) {
        if (value.isFinite())
            record(
                "perf",
                buildJsonObject {
                    put("name", name)
                    put("unit", unit)
                    put("value", value)
                    put("attrs", attrs)
                },
            )
    }

    fun screenDuration(name: String, ms: Double) {
        val safe = route(name) ?: return
        if (ms > 0) metric("screen.duration", ms, attrs = buildJsonObject { put("screen", safe) })
    }

    /** Record `app.start` once. Create the client at launch: background starts are not recorded. */
    fun markAppReady() {
        if (!ready && enabled && performance) {
            ready = true
            recordAppStart()
        }
    }

    /** Start a span. Pass [parent] to nest it in the parent's trace; otherwise it starts a new trace. */
    fun beginSpan(name: String, attrs: JsonObject = empty, parent: PulsoSpan? = null) =
        PulsoSpan(this, name, attrs, parent)

    /** Start a `screen.load` span. End it when the screen shows its content. */
    fun startScreenLoad(screen: String, parent: PulsoSpan? = null): PulsoSpan {
        val name = route(screen)
        val attrs = name?.let { buildJsonObject { put("screen", it) } } ?: empty
        return PulsoSpan(this, "screen.load", attrs, parent, name != null)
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
        val attrs = buildJsonObject {
            put("method", method.uppercase().take(16))
            put("host", host)
            put("path", path)
        }
        val span = PulsoSpan(this, "http.request", attrs, parent)
        val allowed = !closed && enabled && performance && Trace.origin(url) in propagationTargets
        return PulsoRequest(span, if (allowed) mapOf("traceparent" to span.traceparent) else emptyMap())
    }

    fun startSpan(name: String, attrs: JsonObject = empty): () -> Double {
        val start = TimeSource.Monotonic.markNow()
        val duration by lazy {
            (start.elapsedNow().inWholeNanoseconds / 1e6).also { metric(name, it, attrs = attrs) }
        }
        return { duration }
    }

    fun <T> measure(name: String, action: () -> T): T {
        val end = startSpan(name)
        try {
            return action()
        } finally {
            end()
        }
    }

    fun addBreadcrumb(category: String, message: String, data: JsonObject = empty) =
        recordBreadcrumb(category, message, data)

    fun captureException(error: Throwable) =
        record(
            "error",
            buildJsonObject {
                put("type", error::class.simpleName ?: "Error")
                put("message", error.message.orEmpty().take(4000))
                put("stack", error.stackTraceToString().take(10000))
                put("fatal", false)
            },
        )

    fun captureMessage(message: String) =
        record(
            "error",
            buildJsonObject {
                put("type", "Message")
                put("message", message.take(4000))
                put("fatal", false)
            },
        )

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
    ) {
        if (ts > 0) recordNativeCrash(NativeCrash(type, ts, stack, version, message, fatal, build))
    }

    /** Record a hang of the main thread seen in this process, with the stack it was blocked in. */
    fun captureHang(blockedMs: Long, stack: String?) =
        recordHang(blockedMs, stack)

    /** Record crash reports newer than the last forwarded one and return the count. */
    fun captureNativeCrashes(reports: List<NativeCrash>): Int {
        if (closed || !crashes) return 0
        val fresh = reports.filter { it.ts > nativeCursor }
        fresh.maxOfOrNull { it.ts }?.let { nativeCursor = it }
        fresh.forEach { captureNativeCrash(it.type, it.ts, it.stack, it.version, it.message, it.fatal, it.build) }
        return fresh.size
    }

    /**
     * Record an unhandled exception as a fatal error and persist it immediately, so it is sent on
     * the next launch. Platform crash hooks call this from the crashing thread.
     */
    fun captureFatal(error: Throwable) =
        record(
            "error",
            buildJsonObject {
                put("type", error::class.simpleName ?: "Error")
                put("message", error.message.orEmpty().take(4000))
                put("stack", error.stackTraceToString().take(10000))
                put("fatal", true)
                put("handled", false)
                putJsonObject("tags") { put("source", "unhandled") }
            },
        )

    fun inspect() = buildJsonObject {
        put("session", session)
        user?.let { put("user", it) }
        put("events", JsonArray(if (debug) history.toList() else emptyList()))
        put("pending", pending)
        put("sent", sent)
    }

    fun clearInspector() = history.clear()

    val recentErrors
        get() = history.filter { it["kind"] == JsonPrimitive("error") }

    fun refreshFlags() = fetchFlags()

    val allFlags
        get() = JsonObject(flags + overrides)

    fun flag(key: String) = overrides[key] ?: flags[key]

    fun simulateFlag(key: String, value: JsonElement? = null) {
        if (!debug) return
        if (value == null) overrides.remove(key) else overrides[key] = value
        notifyChanges()
    }

    fun experiment(key: String): String? {
        if (key in overrides) return null
        val value = (flags[key] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (exposures.put(key, value) == value) return value
        track(
            "experiment_exposure",
            buildJsonObject {
                put("experiment", key)
                put("variant", value)
            },
        )
        return value
    }

    /**
     * Records where this app open came from as a `campaign_open` event with only the campaign fields.
     * Does nothing without analytics consent or when source, medium and campaign are all missing.
     */
    fun trackCampaign(campaign: PulsoCampaign) {
        val props = campaign.props() ?: return
        record(
            "track",
            buildJsonObject {
                put("name", "campaign_open")
                putJsonObject("props") { props.forEach { (key, value) -> put(key, value) } }
            },
        )
    }

    fun linkRevenueCat(id: String) =
        record(
            "alias",
            buildJsonObject {
                put("provider", "revenuecat")
                put("externalId", id)
            },
        )

    fun updateSubscription(id: String, active: List<String>, entitlement: String? = null) =
        subscriptionStatus(id, active, entitlement)

    fun <T> commerce(
        kind: String,
        product: String? = null,
        cancelled: (Throwable) -> Boolean = { it is CancellationException },
        action: () -> T,
    ): T {
        return purchaseFlow(kind, product, cancelled, action)
    }

    fun feedback(
        message: String,
        kind: String = "idea",
        email: String? = null,
        screenshot: String? = null,
        metadata: JsonObject = empty,
    ): Boolean = queueFeedback(message, kind, email, screenshot, metadata)

    fun reportBug(message: String, screenshot: String? = null) =
        feedback(message, "bug", screenshot = screenshot)

    fun requestFeature(message: String) = feedback(message)

    fun close() {
        closed = true
        observers.clear()
        surveyListeners.clear()
        val hooks = closeHooks.values.toList()
        closeHooks.clear()
        hooks.forEach { runCatching(it) }
    }

    /** Run [hook] on [close], replacing an earlier hook with the same [key]. Runs it now when already closed. */
    internal fun onClose(key: String, hook: () -> Unit) {
        if (closed) runCatching(hook) else closeHooks[key] = hook
    }

    /**
     * Surveys this person may see now, without those completed or dismissed on this device. Fetches
     * through `post` when the cache is older than 5 minutes. Empty without analytics consent or after
     * [close].
     */
    fun surveys(): List<PulsoSurvey> {
        if (!enabled || closed) return emptyList()
        if (!fresh()) loadSurveys()
        resolveTriggers()
        return eligible()
    }

    /**
     * Call [listener] with the first eligible survey whose trigger is an event this client records.
     * With fresh surveys it runs right after `track`; otherwise the next [flush] or [surveys] call
     * fetches them first. Each survey fires at most once per process, only with analytics consent.
     * Returns a function that removes the listener.
     */
    fun onSurvey(listener: (PulsoSurvey) -> Unit): () -> Unit {
        if (!closed) surveyListeners.add(listener)
        return { surveyListeners.remove(listener) }
    }

    /** Record that the app displayed the survey. It is still offered later. */
    fun surveyShown(id: String) = surveyOutcome(id, "shown", null)

    /** Record that the person closed the survey without finishing it. It is never offered again. */
    fun dismissSurvey(id: String) = surveyOutcome(id, "dismissed", null)

    /**
     * Record the answers, keyed by question ID. The survey is never offered again. Like [feedback],
     * returns true once everything queued was sent and false while it waits for the next flush.
     */
    fun completeSurvey(id: String, answers: Map<String, Any>) = surveyOutcome(id, "completed", answers)

    /**
     * Send one event batch and pending messages. The host schedules retries. Returns false without
     * sending while a `Retry-After` pause lasts.
     */
    fun flush() = sendQueues()
}
