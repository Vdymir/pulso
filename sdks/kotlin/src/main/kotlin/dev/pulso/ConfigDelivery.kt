package dev.pulso

import java.io.File
import java.net.URL
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import org.json.JSONObject

internal val Pulso.configActive get() = !worker.isShutdown && configState.key != null && access.config

internal fun Pulso.startConfigRefresh() {
    if (!configActive) return
    requestConfigRefresh(force = false)
    if (configRefreshIntervalMs > 0)
        worker.scheduleWithFixedDelay(
            { requestConfigRefresh(force = true) }, configRefreshIntervalMs, configRefreshIntervalMs, TimeUnit.MILLISECONDS,
        )
}

/** Refresh Remote Config when the automatic interval has passed. Call on foreground entry. */
fun Pulso.foreground(): Future<Boolean> = requestConfigRefresh(force = false)

/** Ask the server for Remote Config now, even when a refresh just happened. Never rejects. */
fun Pulso.refreshConfig(): Future<Boolean> = requestConfigRefresh(force = true)

fun Pulso.getBoolean(key: String, fallback: Boolean? = null): Boolean =
    readConfigBoolean(configState.entries, configState.defaults, key, fallback)

fun Pulso.getString(key: String, fallback: String? = null): String =
    readConfigString(configState.entries, configState.defaults, key, fallback)

fun Pulso.getNumber(key: String, fallback: Number? = null): Double =
    readConfigNumber(configState.entries, configState.defaults, key, fallback)

fun Pulso.getJson(key: String, fallback: Any? = null): Any? =
    readConfigJson(configState.entries, configState.defaults, key, fallback)

fun Pulso.getValue(key: String): Any? = readConfigValue(configState.entries, configState.defaults, key, null, hasFallback = false)

fun Pulso.getValue(key: String, fallback: Any?): Any? =
    readConfigValue(configState.entries, configState.defaults, key, fallback, hasFallback = true)

fun Pulso.getValues(): Map<String, Any?> = configState.merged

fun Pulso.onConfigChange(listener: () -> Unit): () -> Unit {
    enqueue { configState.listeners.add(listener) }
    return { enqueue { configState.listeners.remove(listener) } }
}

// Fetches, caches and refreshes Remote Config. Runs on the worker; getters read the published snapshot.

internal fun Pulso.restoreConfig() {
    val file = configState.cacheFile ?: return
    if (!configActive) return
    val cached = runCatching { JSONObject(file.readText()) }.getOrNull() ?: return
    val values = cached.optJSONObject("values") ?: return
    val entries = readConfigEntries(values)
    configState.entries = entries
    configState.version = configVersionOf(cached.opt("version")) ?: 0L
    configState.etag = (cached.opt("etag") as? String)?.takeIf { it.isNotEmpty() }
    configState.merged = overlayConfig(configState.defaults, entries)
    configState.hasCache = true
}

internal fun Pulso.applyConfig(version: Long, entries: Map<String, ConfigEntry>, etag: String?) {
    // Requests never overlap, so the last reply is the newest. A lower version is a server restored from a backup.
    configState.version = version
    configState.entries = entries
    configState.merged = overlayConfig(configState.defaults, entries)
    configState.etag = etag
    configState.hasCache = true
    configState.listeners.toList().forEach { runCatching { it() } }
    persistConfig()
}

internal fun Pulso.persistConfig() {
    val file = configState.cacheFile ?: return
    if (!configState.hasCache) return
    runCatching {
        file.parentFile?.mkdirs()
        val values = JSONObject()
        configState.entries.forEach { (key, entry) ->
            values.put(key, JSONObject().put("type", entry.type.wire).put("value", entry.value))
        }
        val payload = JSONObject().put("version", configState.version).put("values", values)
        configState.etag?.let { payload.put("etag", it) }
        val tmp = File(file.path + ".tmp")
        tmp.writeText(payload.toString())
        check(tmp.renameTo(file))
    }
}

/** One request at a time and at most every interval for automatic triggers. Never throws. */
internal fun Pulso.performConfigRefresh(force: Boolean): Boolean {
    if (!configActive) return false
    val interval = configRefreshIntervalMs
    val now = System.nanoTime()
    val last = configState.lastAttemptNanos
    if (!force && last != null && interval > 0 && now - last < interval.coerceAtMost(Long.MAX_VALUE / 1_000_000) * 1_000_000)
        return false
    configState.lastAttemptNanos = now
    val key = configState.key ?: return false
    val headers = LinkedHashMap<String, String>()
    headers["x-pulso-config-key"] = key
    configState.etag?.let { headers["if-none-match"] = it }
    val reply =
        runCatching { configFetch(URL("$base/v1/config"), headers) }.getOrNull() ?: return false
    if (!configActive) return false
    // 304: the stored ETag already describes the server's version, so the cache keeps answering.
    if (reply.status == 304) return true
    if (reply.status != 200) return false
    val body = reply.body ?: return false
    val parsed = runCatching { JSONObject(body) }.getOrNull() ?: return false
    val version = configVersionOf(parsed.opt("version")) ?: return false
    val values = parsed.optJSONObject("values") ?: return false
    val entries = readConfigEntries(values)
    val etag = reply.etag?.takeIf { it.isNotEmpty() }
    applyConfig(version, entries, etag)
    return true
}

internal fun Pulso.requestConfigRefresh(force: Boolean): Future<Boolean> {
    if (!configActive) return CompletableFuture.completedFuture(false)
    synchronized(configState.lock) {
        if (force) configState.force = true
        val active = configState.inflight
        if (active != null && !active.isDone) return active
        val future = CompletableFuture<Boolean>()
        configState.inflight = future
        try {
            worker.execute {
                val applyForce =
                    synchronized(configState.lock) {
                        val requested = configState.force
                        configState.force = false
                        requested
                    }
                val result = runCatching { performConfigRefresh(applyForce) }.getOrDefault(false)
                synchronized(configState.lock) { if (configState.inflight === future) configState.inflight = null }
                future.complete(result)
            }
        } catch (_: RejectedExecutionException) {
            configState.inflight = null
            configState.force = false
            future.complete(false)
        }
        return future
    }
}
