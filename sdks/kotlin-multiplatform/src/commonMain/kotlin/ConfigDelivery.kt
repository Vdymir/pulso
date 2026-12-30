package dev.pulso.shared

import kotlin.time.Duration.Companion.milliseconds
import kotlinx.serialization.json.*

internal val Pulso.configActive get() = !closed && configState.key != null && access.config

/** Asks the server now, on the calling thread. Call it on the client's worker after creating the client. */
fun Pulso.refreshConfig(): Boolean = refreshConfigNow(force = true)

/** Asks the server if the interval has passed. Call it on the worker when the app comes to the foreground. */
fun Pulso.foreground(): Boolean = refreshConfigNow()

fun Pulso.getBoolean(key: String, fallback: Boolean? = null) =
    readConfigBoolean(configState.entries, configState.defaults, key, fallback)

fun Pulso.getString(key: String, fallback: String? = null) =
    readConfigString(configState.entries, configState.defaults, key, fallback)

fun Pulso.getNumber(key: String, fallback: Number? = null) =
    readConfigNumber(configState.entries, configState.defaults, key, fallback)

fun Pulso.getJson(key: String, fallback: JsonElement? = null) =
    readConfigJson(configState.entries, configState.defaults, key, fallback)

fun Pulso.getValue(key: String): JsonElement? = readConfigValue(configState.entries, configState.defaults, key, null, false)

fun Pulso.getValue(key: String, fallback: JsonElement?): JsonElement? =
    readConfigValue(configState.entries, configState.defaults, key, fallback, true)

fun Pulso.getValues(): JsonObject = configState.merged

fun Pulso.onConfigChange(listener: () -> Unit): () -> Unit {
    if (!closed) configState.listeners.add(listener)
    return { configState.listeners.remove(listener) }
}

// Fetches, caches and refreshes Remote Config. Runs on the host's worker; getters read the snapshot.

internal fun Pulso.refreshConfigNow(force: Boolean = false): Boolean {
    if (!configActive || configState.busy) return false
    if (!force && configRefreshIntervalMs > 0 && configState.lastAttempt?.let { (clock.markNow() - it) < configRefreshIntervalMs.milliseconds } == true)
        return false
    val fetch = configFetch ?: return false
    val key = configState.key ?: return false
    configState.busy = true
    configState.lastAttempt = clock.markNow()
    return try {
        val headers = LinkedHashMap<String, String>()
        headers["x-pulso-config-key"] = key
        configState.etag?.let { headers["if-none-match"] = it }
        val outcome = runCatching { fetch(base + "config", headers) }
        val reply = outcome.getOrNull()
        if (reply != null) {
            handleConfigReply(reply)
        } else {
            val error = outcome.exceptionOrNull()
            !closed && error is PulsoHttpException && error.status == 304
        }
    } finally {
        configState.busy = false
    }
}

private fun Pulso.handleConfigReply(reply: PulsoConfigResponse): Boolean {
    if (!configActive) return false
    // 304: the stored ETag already describes the server's version, so the cache keeps answering.
    if (reply.status == 304) return true
    if (reply.status != 200) return false
    val body = reply.body ?: return false
    val parsed = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull() ?: return false
    val version = configVersionOf(parsed["version"]) ?: return false
    val values = parsed["values"] as? JsonObject ?: return false
    val entries = readConfigEntries(values)
    val etag = reply.etag?.takeIf { it.isNotEmpty() }
    applyConfig(version, entries, etag)
    return true
}

internal fun Pulso.applyConfig(version: Long, entries: Map<String, ConfigEntry>, etag: String?) {
    // Requests never overlap, so the last reply is the newest. A lower version is a server restored from a backup.
    configState.version = version
    configState.entries = entries
    configState.merged = overlayConfig(configState.defaults, entries)
    configState.etag = etag
    configState.hasCache = true
    configState.listeners.toList().forEach { runCatching { it() } }
    save()
}

internal fun Pulso.restoreConfig(state: JsonObject) {
    val saved = state["configs"] as? JsonObject ?: return
    for ((id, value) in saved) {
        val cache = parseConfigCache(value as? JsonObject) ?: continue
        configState.caches[id] = cache
    }
    val id = configState.cacheId ?: return
    if (!configActive) return
    val cache = configState.caches[id] ?: return
    configState.entries = cache.entries
    configState.version = cache.version
    configState.etag = cache.etag
    configState.merged = overlayConfig(configState.defaults, cache.entries)
    configState.hasCache = true
}

internal fun parseConfigCache(data: JsonObject?): ConfigCache? {
    val values = data?.get("values") as? JsonObject ?: return null
    val entries = readConfigEntries(values)
    val version = configVersionOf(data["version"]) ?: 0L
    val etag = (data["etag"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
    return ConfigCache(version, entries, etag)
}

private fun cacheJson(cache: ConfigCache): JsonObject =
    buildJsonObject {
        put("version", cache.version)
        cache.etag?.let { put("etag", it) }
        putJsonObject("values") {
            cache.entries.forEach { (key, entry) ->
                putJsonObject(key) {
                    put("type", entry.type.wire)
                    put("value", entry.value)
                }
            }
        }
    }

internal fun Pulso.configSnapshotForStorage(): JsonObject? {
    val id = configState.cacheId
    val all = configState.caches.toMutableMap()
    if (id != null && configState.hasCache) all[id] = ConfigCache(configState.version, configState.entries, configState.etag)
    if (all.isEmpty()) return null
    return JsonObject(all.mapValues { (_, cache) -> cacheJson(cache) })
}
