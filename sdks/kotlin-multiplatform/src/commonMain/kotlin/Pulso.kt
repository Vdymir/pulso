package dev.pulso.shared

import kotlinx.serialization.json.*
import kotlin.uuid.Uuid
import kotlin.uuid.ExperimentalUuidApi
import kotlin.time.Clock
import kotlin.time.ExperimentalTime

/** Confine to one worker. The host supplies its HTTP client and secure app storage. */
@OptIn(ExperimentalUuidApi::class, ExperimentalTime::class)
class Pulso(
    endpoint: String, publicKey: String, private val platform: String,
    restored: String? = null,
    private val persist: (String?) -> Unit = {},
    private val post: (String, String) -> String
) {
    private val url = endpoint.trimEnd('/') + "/v1/ingest?key=" + publicKey
    private fun id() = Uuid.random().toString()
    private var anonymous = id()
    private var session = id()
    private var user: String? = null
    private var enabled = true
    private val events = mutableListOf<JsonElement>()
    val pending get() = events.size

    init {
        require(publicKey.matches(Regex("[A-Za-z0-9_-]+")))
        require(platform.length in 1..80)
        restored?.let {
            val state = Json.parseToJsonElement(it).jsonObject
            enabled = state.getValue("enabled").jsonPrimitive.boolean
            if (enabled) {
                anonymous = state.getValue("anonymous").jsonPrimitive.content
                user = state["user"]?.jsonPrimitive?.content
                events.addAll(state.getValue("events").jsonArray.takeLast(1000))
            }
        }
    }
    private fun save() = persist(buildJsonObject {
        put("enabled", enabled)
        if (enabled) {
            put("anonymous", anonymous)
            user?.let { put("user", it) }
            put("events", JsonArray(events))
        }
    }.toString())

    fun identify(value: String) {
        if (!enabled) return
        require(value.length in 1..200)
        if (user != null && user != value) reset()
        user = value
        save()
    }
    fun reset() {
        user = null
        anonymous = id()
        session = id()
        save()
    }
    fun setConsent(value: Boolean) {
        enabled = value
        if (!value) events.clear()
        if (!value) reset() else save()
    }
    fun track(name: String, props: JsonObject = buildJsonObject {}) = record("track", name, props)
    fun screen(name: String, props: JsonObject = buildJsonObject {}) = record("screen", name, props)
    private fun record(kind: String, name: String, props: JsonObject) {
        if (!enabled) return
        require(name.length in 1..120)
        if (pending >= 1000) events.removeAt(0)
        events.add(buildJsonObject {
            put("kind", kind)
            put("name", name)
            put("props", props)
            put("ts", Clock.System.now().toEpochMilliseconds())
            put("id", id())
            put("anonymousId", anonymous)
            put("sessionId", session)
            user?.let { put("userId", it) }
            putJsonObject("ctx") { put("platform", platform) }
        })
        save()
    }
    /** Send one batch. Failed requests leave the queue intact. */
    fun flush(): Boolean {
        if (!enabled || pending == 0) return true
        val batch = events.take(50)
        val body = buildJsonObject {
            putJsonObject("sdk") {
                put("protocol", 1)
                put("language", "kotlin")
                put("name", "pulso-kmp")
                put("version", "0.1.0")
            }
            put("events", JsonArray(batch))
        }
        val acknowledged = try {
            val result = Json.parseToJsonElement(post(url, body.toString())).jsonObject
            val accepted = result.getValue("accepted").jsonPrimitive.int
            val rejected = result.getValue("rejected").jsonPrimitive.int
            accepted in 0..batch.size && rejected == batch.size - accepted
        } catch (_: Exception) { false }
        if (acknowledged) {
            events.subList(0, batch.size).clear()
            save()
        }
        return acknowledged
    }
}
