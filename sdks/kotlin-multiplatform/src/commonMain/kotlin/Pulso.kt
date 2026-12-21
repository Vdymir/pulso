package dev.pulso.shared

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Clock
import kotlin.time.ComparableTimeMark
import kotlin.time.Duration.Companion.seconds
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
    private val platform: String,
    restored: String? = null,
    private val persist: (String?) -> Unit = {},
    private val debug: Boolean = false,
    private val excludeScreens: Set<String> = emptySet(),
    private val eventSampleRates: Map<String, Double> = emptyMap(),
    private val beforeSend: (JsonObject) -> Boolean = { true },
    /** App version and build number sent with every event. R8 mappings are matched by both. */
    internal val appVersion: String? = null,
    internal val buildNumber: String? = null,
    private val post: (String, String) -> String,
) {
    constructor(
        endpoint: String,
        publicKey: String,
        platform: String,
        restored: String?,
        persist: (String?) -> Unit,
        post: (String, String) -> String,
    ) : this(endpoint, publicKey, platform, restored, persist, debug = false, post = post)

    private val base = endpoint.trimEnd('/') + "/v1/"
    private val query = "?key=$publicKey"

    private fun id() = Uuid.random().toString()

    private fun now() = Clock.System.now().toEpochMilliseconds()

    private val empty = buildJsonObject {}
    private val launch = TimeSource.Monotonic.markNow()
    // The pause a `Retry-After` asked for, in memory only. Tests replace the clock.
    internal var clock: TimeSource.WithComparableMarks = TimeSource.Monotonic
    private var pausedUntil: ComparableTimeMark? = null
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
    private var anonymous = id()
    private var session = id()
    private var started: Long? = null
    private var user: String? = null
    private var enabled = true
    private var crashes = true
    private var performance = true
    private var closed = false
    private var propagationTargets = emptySet<String>()
    private val events = mutableListOf<JsonObject>()
    private val outbox = mutableListOf<JsonObject>()
    private val history = mutableListOf<JsonObject>()
    private val crumbs = mutableListOf<JsonObject>()
    private val observers = mutableSetOf<() -> Unit>()
    private var extras = empty
    private var flags = empty
    private val overrides = mutableMapOf<String, JsonElement>()
    private var customer: String? = null
    private var subscription: Pair<Boolean, List<String>>? = null
    private var sent = 0
    private var nativeCursor = 0L
    internal var handlesFatal = false
    /** Whether the host restored earlier state for this client. */
    private val preexisting = restored != null
    private var releaseVersion: String? = null
    private var releaseBuild: String? = null
    private var launched = false
    // Surveys: an in-memory cache, a persisted outbox of outcomes and the persisted IDs of surveys
    // completed or dismissed on this device. Triggers that need a fetch wait for the next flush.
    private var surveyCache = emptyList<PulsoSurvey>()
    private var surveysAt = 0L
    private val surveyOutbox = mutableListOf<JsonObject>()
    private val surveysDone = mutableSetOf<String>()
    private val surveysTriggered = mutableSetOf<String>()
    private val surveyListeners = mutableSetOf<(PulsoSurvey) -> Unit>()
    private val waitingTriggers = mutableListOf<String>()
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
        restored?.let {
            val state = Json.parseToJsonElement(it).jsonObject
            enabled = state.getValue("enabled").jsonPrimitive.boolean
            crashes = state["crashes"]?.jsonPrimitive?.boolean ?: enabled
            performance = state["performance"]?.jsonPrimitive?.boolean ?: enabled
            nativeCursor = state["nativeCursor"]?.jsonPrimitive?.long ?: 0L
            releaseVersion = state["appVersion"]?.jsonPrimitive?.contentOrNull
            releaseBuild = state["appBuild"]?.jsonPrimitive?.contentOrNull
            if (enabled) {
                anonymous = state.getValue("anonymous").jsonPrimitive.content
                user = state["user"]?.jsonPrimitive?.content
                state["feedback"]?.jsonArray?.takeLast(10)?.forEach { item ->
                    outbox.add(item.jsonObject)
                }
                state["surveyOutbox"]?.jsonArray?.takeLast(50)?.forEach { item ->
                    surveyOutbox.add(item.jsonObject)
                }
                state["surveysDone"]?.jsonArray?.forEach { item ->
                    surveysDone.add(item.jsonPrimitive.content)
                }
            }
            state["events"]?.jsonArray?.takeLast(1000)?.forEach { item ->
                if (allowed(item.jsonObject.getValue("kind").jsonPrimitive.content))
                    events.add(item.jsonObject)
            }
        }
    }

    private fun allowed(kind: String) =
        if (kind == "error") crashes else enabled && (kind != "perf" || performance)

    private fun save() =
        persist(
            buildJsonObject {
                    put("enabled", enabled)
                    put("crashes", crashes)
                    put("performance", performance)
                    put("nativeCursor", nativeCursor)
                    releaseVersion?.let { put("appVersion", it) }
                    releaseBuild?.let { put("appBuild", it) }
                    if (enabled) {
                        put("anonymous", anonymous)
                        user?.let { put("user", it) }
                        put("feedback", JsonArray(outbox))
                        put("surveyOutbox", JsonArray(surveyOutbox))
                        put("surveysDone", JsonArray(surveysDone.sorted().map { JsonPrimitive(it) }))
                    }
                    put("events", JsonArray(events))
                }
                .toString()
        )

    fun subscribe(listener: () -> Unit): () -> Unit {
        observers.add(listener)
        return { observers.remove(listener) }
    }

    private fun notifyChanges() = observers.toList().forEach { runCatching(it) }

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

    fun reset() {
        user = null
        anonymous = id()
        session = id()
        started = null
        customer = null
        subscription = null
        flags = empty
        extras = empty
        exposures.clear()
        overrides.clear()
        history.clear()
        crumbs.clear()
        dropSurveys()
        surveysDone.clear()
        save()
        notifyChanges()
    }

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

    private fun redact(value: JsonElement, key: String = ""): JsonElement =
        when {
            secret.containsMatchIn(key) -> JsonPrimitive("[redacted]")
            value is JsonObject -> JsonObject(value.mapValues { (k, v) -> redact(v, k) })
            value is JsonArray -> JsonArray(value.map { redact(it) })
            value is JsonPrimitive && value.isString && key !in identifiers ->
                JsonPrimitive(redactText(value.content))
            else -> value
        }

    private fun record(kind: String, fields: JsonObject = empty, native: Boolean = false) {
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

    fun markAppReady() {
        if (!ready && enabled && performance) {
            ready = true
            record(
                "perf",
                buildJsonObject {
                    put("name", "app.start")
                    put("unit", "ms")
                    put("value", launch.elapsedNow().inWholeNanoseconds / 1e6)
                    put("attrs", buildJsonObject { put("type", "cold") })
                    put("traceId", Trace.id(16))
                    put("spanId", Trace.id(8))
                    put("status", "ok")
                },
            )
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

    internal fun recordSpan(span: PulsoSpan, duration: Double, status: String, attrs: JsonObject) {
        if (!duration.isFinite()) return
        record(
            "perf",
            buildJsonObject {
                put("name", span.name)
                put("unit", "ms")
                put("value", duration)
                put("attrs", attrs)
                put("traceId", span.traceId)
                put("spanId", span.spanId)
                span.parentSpanId?.let { put("parentSpanId", it) }
                put("status", status)
            },
        )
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

    fun addBreadcrumb(category: String, message: String, data: JsonObject = empty) {
        if (!enabled || !crashes) return
        crumbs.add(
            buildJsonObject {
                put("ts", now())
                put("category", category.take(40))
                put("message", message.take(300))
                put("data", data)
            }
        )
        if (crumbs.size > 20) crumbs.removeAt(0)
    }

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
        if (ts > 0)
            record(
                "error",
                buildJsonObject {
                    put("type", type.take(200))
                    put("message", message.take(4000))
                    put("fatal", fatal)
                    put("handled", false)
                    put("ts", ts)
                    stack?.let { put("stack", it.take(10000)) }
                    putJsonObject("tags") { put("source", "native") }
                    putJsonObject("ctx") {
                        put("platform", platform)
                        version?.let { put("appVersion", it) }
                        build?.let { put("buildNumber", it) }
                    }
                },
                native = true,
            )
    }

    /** Record a hang of the main thread seen in this process, with the stack it was blocked in. */
    fun captureHang(blockedMs: Long, stack: String?) =
        record(
            "error",
            buildJsonObject {
                put("type", "AppHang")
                put("message", "Main thread blocked for at least $blockedMs ms")
                put("fatal", false)
                put("handled", false)
                stack?.let { put("stack", it.take(10000)) }
                putJsonObject("tags") { put("source", "watchdog") }
            },
        )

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

    private fun request(route: String, body: JsonObject) =
        try {
            Json.parseToJsonElement(post(base + route + query, body.toString())).jsonObject
        } catch (error: PulsoHttpException) {
            // Flags and surveys are not limited, so they never start a pause.
            if (route == "ingest" || route == "feedback" || route == "surveys/responses") throttle(error)
            throw error
        }

    private val paused
        get() = pausedUntil?.hasNotPassedNow() == true

    private fun throttle(error: PulsoHttpException) {
        val seconds = error.retryAfter ?: return
        if ((error.status != 429 && error.status != 503) || seconds <= 0) return
        val until = clock.markNow() + seconds.coerceAtMost(3600).seconds
        val current = pausedUntil
        if (current == null || until > current) pausedUntil = until
    }

    fun refreshFlags(): Boolean {
        if (!enabled || closed) return false
        val result =
            runCatching {
                    request(
                            "flags",
                            buildJsonObject {
                                putJsonObject("context") {
                                    put("platform", platform)
                                    put("anonymousId", anonymous)
                                    user?.let { put("userId", it) }
                                }
                            },
                        )
                        .getValue("flags")
                        .jsonObject
                }
                .getOrNull() ?: return false
        flags = result
        notifyChanges()
        return true
    }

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

    /** Record a reserved lifecycle event with only its own props: no super properties. */
    private fun reserved(name: String, props: JsonObject = empty) {
        if (kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0)) return
        record(
            "track",
            buildJsonObject {
                put("name", name)
                put("props", props)
            },
        )
    }

    /**
     * Once per launch: `app_installed` or `app_updated` when the stored version and build differ from
     * [appVersion] and [buildNumber], then the cold `app_opened`. Detection needs a known version.
     */
    internal fun recordLaunch() {
        if (launched || closed) return
        launched = true
        val current = appVersion
        if (current != null) {
            val previous = releaseVersion
            val previousBuild = releaseBuild
            val props = buildJsonObject {
                put("version", current.take(100))
                buildNumber?.let { put("build", it.take(100)) }
                if (previous != null) {
                    put("previousVersion", previous.take(100))
                    previousBuild?.let { put("previousBuild", it.take(100)) }
                }
            }
            if (previous != null) {
                if (previous != current || previousBuild != buildNumber) reserved("app_updated", props)
            } else if (!preexisting) {
                // Without restored state this is the first launch with Pulso, not an SDK upgrade.
                reserved("app_installed", props)
            }
            releaseVersion = current
            releaseBuild = buildNumber
            save()
        }
        reserved("app_opened", buildJsonObject { put("fromBackground", false) })
    }

    internal fun appOpened() = reserved("app_opened", buildJsonObject { put("fromBackground", true) })

    internal fun appBackgrounded() {
        reserved("app_backgrounded")
        background()
    }

    fun linkRevenueCat(id: String) =
        record(
            "alias",
            buildJsonObject {
                put("provider", "revenuecat")
                put("externalId", id)
            },
        )

    fun updateSubscription(id: String, active: List<String>, entitlement: String? = null) {
        if (!enabled || closed) return
        if (customer != id) {
            linkRevenueCat(id)
            customer = id
            subscription = null
        }
        val keys = active.distinct().sorted()
        val premium = entitlement?.let { it in keys } ?: keys.isNotEmpty()
        setSuperProperties(buildJsonObject { put("premium", premium) })
        val signature = premium to keys
        if (signature != subscription)
            track(
                if (subscription == null) "subscription_status" else "subscription_changed",
                buildJsonObject { put("entitlements", JsonArray(keys.map { JsonPrimitive(it) })) },
            )
        subscription = signature
    }

    fun <T> commerce(
        kind: String,
        product: String? = null,
        cancelled: (Throwable) -> Boolean = { it is CancellationException },
        action: () -> T,
    ): T {
        val props = buildJsonObject { product?.let { put("product", it) } }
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

    fun feedback(
        message: String,
        kind: String = "idea",
        email: String? = null,
        screenshot: String? = null,
        metadata: JsonObject = empty,
    ): Boolean {
        if (
            !enabled ||
                closed ||
                message.isBlank() ||
                message.length > 10000 ||
                kind !in listOf("bug", "idea", "other") ||
                (email?.length ?: 0) > 200 ||
                (screenshot?.length ?: 0) > 8000000
        )
            return false
        val item = buildJsonObject {
            put("id", id())
            put("message", message)
            put("kind", kind)
            put("platform", platform)
            put("anonymousId", anonymous)
            put("sessionId", session)
            user?.let { put("userId", it) }
            email?.let { put("email", it) }
            screenshot?.let { put("screenshot", it) }
            put("metadata", redact(metadata))
        }
        if (outbox.size >= 10) outbox.removeAt(0)
        outbox.add(item)
        save()
        return flush()
    }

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

    /** Treat the cached surveys as stale (tests). */
    internal fun expireSurveyCache() {
        surveysAt = 0
    }

    private fun fresh() = surveysAt != 0L && now() - surveysAt < 300_000

    private fun eligible() = if (enabled && !closed) surveyCache.filter { it.id !in surveysDone } else emptyList()

    private fun dropSurveys() {
        surveyCache = emptyList()
        surveysAt = 0
        waitingTriggers.clear()
    }

    private fun loadSurveys() {
        val body = buildJsonObject {
            put("platform", platform)
            appVersion?.let { put("appVersion", it) }
            user?.let { put("userId", it) }
            put("anonymousId", anonymous)
        }
        // A failed fetch keeps the previous cache.
        val list = runCatching { request("surveys", body).getValue("surveys").jsonArray }.getOrNull() ?: return
        surveyCache = list.mapNotNull { parseSurvey(it) }
        surveysAt = now()
    }

    private fun surveyTrigger(name: String) {
        if (!enabled || closed) return
        if (fresh()) fireSurvey(name) else if (waitingTriggers.size < 20) waitingTriggers.add(name)
    }

    private fun resolveTriggers() {
        if (waitingTriggers.isEmpty()) return
        if (enabled && !closed && surveyListeners.isNotEmpty() && !fresh()) loadSurveys()
        val names = waitingTriggers.toList()
        waitingTriggers.clear()
        names.forEach { fireSurvey(it) }
    }

    private fun fireSurvey(name: String) {
        if (!enabled || closed) return
        val survey = eligible().firstOrNull { it.trigger == name && it.id !in surveysTriggered } ?: return
        surveysTriggered.add(survey.id)
        surveyListeners.toList().forEach { runCatching { it(survey) } }
    }

    private fun surveyOutcome(id: String, kind: String, answers: Map<String, Any>?): Boolean {
        if (!enabled || closed || id.length !in 1..100) return false
        val item = buildJsonObject {
            put("id", id())
            put("surveyId", id)
            put("kind", kind)
            put("ts", now())
            put("platform", platform)
            appVersion?.let { put("appVersion", it) }
            put("anonymousId", anonymous)
            put("sessionId", session)
            user?.let { put("userId", it) }
            answers?.let { put("answers", JsonObject(it.mapValues { (_, value) -> answerJson(value) })) }
        }
        // Completed and dismissed surveys are never offered again, even before the server knows.
        if (kind != "shown") surveysDone.add(id)
        if (surveyOutbox.size >= 50) surveyOutbox.removeAt(0)
        surveyOutbox.add(item)
        save()
        return flush()
    }

    /**
     * Send one event batch and pending messages. The host schedules retries. Returns false without
     * sending while a `Retry-After` pause lasts.
     */
    fun flush(): Boolean {
        if (closed) return false
        resolveTriggers()
        if (paused) return false
        if (pending > 0) {
            val batch = events.take(50)
            val body = buildJsonObject {
                putJsonObject("sdk") {
                    put("protocol", 1)
                    put("language", "kotlin")
                    put("name", "pulso-kmp")
                    put("version", "0.5.1")
                }
                put("events", JsonArray(batch))
            }
            val accepted =
                runCatching {
                        val result = request("ingest", body)
                        val count = result.getValue("accepted").jsonPrimitive.int
                        check(
                            count in 0..batch.size &&
                                result.getValue("rejected").jsonPrimitive.int == batch.size - count
                        )
                        count
                    }
                    .getOrNull() ?: return false
            sent += accepted
            events.subList(0, batch.size).clear()
            save()
        }
        while (enabled && surveyOutbox.isNotEmpty()) {
            val item = surveyOutbox.first()
            val result = runCatching { request("surveys/responses", item)["accepted"] }
            val error = result.exceptionOrNull()
            if (error == null && result.getOrNull() != JsonPrimitive(true)) return false
            // Retry network errors, 408, 429 and 5xx later with the same ID; drop what the server rejected.
            if (
                error != null &&
                    (error !is PulsoHttpException ||
                        error.status !in 400..499 ||
                        error.status == 408 ||
                        error.status == 429)
            )
                return false
            surveyOutbox.removeAt(0)
            save()
        }
        while (enabled && outbox.isNotEmpty()) {
            val item = outbox.first()
            if (runCatching { request("feedback", item)["id"] }.getOrNull() != item["id"])
                return false
            outbox.removeAt(0)
            save()
        }
        return true
    }
}
