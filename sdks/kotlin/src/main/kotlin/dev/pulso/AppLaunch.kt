package dev.pulso

import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * What `app.start` counts from, decided when the client is created: the age of the process then, or null
 * to count from the client. [background] means the system started the process for a push, a job or
 * another component, so nobody waited for it.
 */
internal class AppLaunch(val beforeSdkMs: Double?, val background: Boolean = false) {
    /** The value and attributes of `app.start` [elapsedMs] after the client, or null when it was not a real start. */
    fun start(elapsedMs: Double): Pair<Double, JSONObject>? {
        if (background) return null
        val value = (beforeSdkMs ?: 0.0) + elapsedMs
        if (value > MAX_MS) return null
        val attrs =
            JSONObject()
                .put("type", "cold")
                .put("source", if (beforeSdkMs == null) "sdk_init" else "process")
                .put("beforeSdkMs", beforeSdkMs)
        return value to attrs
    }

    companion object {
        /** A longer start is a process that waited in the background, not a slow app. */
        const val MAX_MS = 180_000.0
        private const val IMPORTANCE_FOREGROUND = 100
        private val claimed = AtomicBoolean()

        /** Only the first client of a process may count from its start: a later one is not a new start. */
        fun current(): AppLaunch =
            if (claimed.compareAndSet(false, true)) AppLaunch(processAgeMs(), startedInBackground()) else AppLaunch(null)

        /** Android 7.0+. Null on other JVMs. */
        private fun processAgeMs(): Double? =
            runCatching {
                    val started =
                        Class.forName("android.os.Process").getMethod("getStartElapsedRealtime").invoke(null) as Long
                    val now =
                        Class.forName("android.os.SystemClock").getMethod("elapsedRealtime").invoke(null) as Long
                    (now - started).toDouble().takeIf { it >= 0 }
                }
                .getOrNull()

        /** Android gives a process foreground importance from the start only when it opens an activity. */
        private fun startedInBackground(): Boolean =
            runCatching {
                    val type = Class.forName("android.app.ActivityManager\$RunningAppProcessInfo")
                    val info = type.getConstructor().newInstance()
                    Class.forName("android.app.ActivityManager").getMethod("getMyMemoryState", type).invoke(null, info)
                    type.getField("importance").getInt(info) > IMPORTANCE_FOREGROUND
                }
                .getOrDefault(false)
    }
}
