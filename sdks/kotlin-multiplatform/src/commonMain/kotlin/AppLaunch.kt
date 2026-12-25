package dev.pulso.shared

import kotlin.concurrent.atomics.AtomicBoolean
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * What `app.start` counts from, decided when the client is created: the age of the process then, or null
 * to count from the client. [background] means the system started the process for a push, a job or
 * another component, so nobody waited for it.
 */
internal class AppLaunch(val beforeSdkMs: Double?, val background: Boolean = false) {
    /** The value and attributes of `app.start` [elapsedMs] after the client, or null when it was not a real start. */
    fun start(elapsedMs: Double): Pair<Double, JsonObject>? {
        if (background) return null
        val value = (beforeSdkMs ?: 0.0) + elapsedMs
        if (value > MAX_MS) return null
        val attrs = buildJsonObject {
            put("type", "cold")
            put("source", if (beforeSdkMs == null) "sdk_init" else "process")
            beforeSdkMs?.let { put("beforeSdkMs", it) }
        }
        return value to attrs
    }

    @OptIn(ExperimentalAtomicApi::class)
    companion object {
        /** A longer start is a process that waited in the background, not a slow app. */
        const val MAX_MS = 180_000.0
        private val claimed = AtomicBoolean(false)

        /** Only the first client of a process may count from its start: a later one is not a new start. */
        fun current(): AppLaunch =
            if (claimed.compareAndSet(expectedValue = false, newValue = true)) platformLaunch() else AppLaunch(null)
    }
}

/** How the system started this process. */
internal expect fun platformLaunch(): AppLaunch
