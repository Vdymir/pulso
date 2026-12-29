package dev.pulso

import java.net.URI
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONObject

/** A timed operation in a W3C trace. Create it with `beginSpan`, `startScreenLoad` or `startRequest`. */
class PulsoSpan
internal constructor(
    private val client: Pulso,
    val name: String,
    private val attrs: Map<String, Any>,
    parent: PulsoSpan?,
    private val record: Boolean = true,
    /** Whether the request got a `traceparent`. Null when the app lists no origin, or it is not a request. */
    internal val propagated: Boolean? = null,
) {
    val traceId: String = parent?.traceId ?: Trace.id(16)
    val spanId: String = Trace.id(8)
    val parentSpanId: String? = parent?.spanId

    /** `traceparent` header value for this span. */
    val traceparent: String
        get() = "00-$traceId-$spanId-01"

    private val start = System.nanoTime()
    private val duration = AtomicReference<Double?>(null)

    /** Start a span in the same trace whose parent is this span. */
    fun child(name: String, attrs: Map<String, Any> = emptyMap()) = PulsoSpan(client, name, attrs, this)

    /** Record the span once and return its duration in milliseconds. [status] is "ok" or "error". */
    fun end(status: String = "ok", attrs: Map<String, Any> = emptyMap()): Double {
        val elapsed = (System.nanoTime() - start) / 1e6
        if (!duration.compareAndSet(null, elapsed)) return duration.get() ?: elapsed
        if (record) client.recordSpan(this, elapsed, if (status == "error") "error" else "ok", this.attrs + attrs)
        return elapsed
    }
}

/** An outgoing HTTP request measured as an `http.request` span. */
class PulsoRequest internal constructor(val span: PulsoSpan, val headers: Map<String, String>) {
    /** Record the request with its HTTP status (0 for a network failure). 0 and 5xx mark an error. */
    fun end(status: Int): Double =
        span.end(if (status == 0 || status >= 500) "error" else "ok", mapOf("status" to status))
}

internal object Trace {
    private val random = SecureRandom()
    private val idSegment =
        Regex(
            "\\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,}|[A-Za-z0-9_-]{24,}"
        )

    /** Random lowercase hex of [bytes] bytes, never all zeros. */
    fun id(bytes: Int): String {
        val raw = ByteArray(bytes).also(random::nextBytes)
        if (raw.all { it == 0.toByte() }) raw[bytes - 1] = 1
        return raw.joinToString("") { "%02x".format(it) }
    }

    private fun parse(url: String) = runCatching { URI(url) }.getOrNull()

    private val authority = Regex("""^\s*([A-Za-z][A-Za-z0-9+.-]*)://([^/?#]*)""")
    private val hostAndPort = Regex("""^(\[[0-9A-Fa-f:.]+]|[A-Za-z0-9._~-]+)(?::(\d{0,5}))?$""")

    /**
     * `scheme://host[:port]` of an http(s) URL, without default ports, as browsers define origins. Null when HTTP clients
     * could read another host than this does, as with a backslash.
     */
    fun origin(url: String): String? {
        val (rawScheme, all) = authority.find(url)?.destructured ?: return null
        val scheme = rawScheme.lowercase().takeIf { it == "https" || it == "http" } ?: return null
        if ('\\' in all) return null
        val (host, port) = hostAndPort.find(all.substringAfterLast('@'))?.destructured ?: return null
        val number = port.toIntOrNull()?.takeUnless { it == if (scheme == "https") 443 else 80 }
        return "$scheme://${host.lowercase()}" + (number?.let { ":$it" } ?: "")
    }

    /** Host and route of a URL: no query or fragment, and identifier segments replaced by `:id`. */
    fun normalize(url: String): Pair<String, String> {
        val uri = parse(url) ?: return "" to "[invalid]"
        val path = (uri.rawPath ?: "").split('/').joinToString("/") { if (idSegment.matches(it)) ":id" else it }
        val host = (uri.host ?: "") + if (uri.port != -1) ":${uri.port}" else ""
        return host to path.take(200)
    }
}

internal fun Pulso.traceRequest(method: String, url: String, parent: PulsoSpan?): PulsoRequest {
    val (host, path) = Trace.normalize(url)
    val attrs = mapOf("method" to method.uppercase().take(16), "host" to host, "path" to path)
    val allowed =
        !worker.isShutdown &&
            enabled &&
            performance &&
            withdrawals.get() == 0 &&
            Trace.origin(url) in propagationTargets
    val propagated = if (propagationTargets.isEmpty()) null else allowed
    val span = PulsoSpan(this, "http.request", attrs, parent, propagated = propagated)
    return PulsoRequest(span, if (allowed) mapOf("traceparent" to span.traceparent) else emptyMap())
}

internal fun Pulso.recordSpan(span: PulsoSpan, duration: Double, status: String, attrs: Map<String, Any>) =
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
                .put("status", status)
                .put("propagated", span.propagated),
        )
    }

/** Record `app.start` from the start of the process when Android tells it, else from the client. */
internal fun Pulso.recordAppStart(elapsedMs: Double) = enqueue {
    if (ready || !enabled || !performance) return@enqueue
    ready = true
    val (value, attrs) = appLaunch.start(elapsedMs) ?: return@enqueue
    record(
        "perf",
        JSONObject()
            .put("name", "app.start")
            .put("unit", "ms")
            .put("value", value)
            .put("attrs", attrs)
            .put("traceId", Trace.id(16))
            .put("spanId", Trace.id(8))
            .put("status", "ok"),
    )
}
