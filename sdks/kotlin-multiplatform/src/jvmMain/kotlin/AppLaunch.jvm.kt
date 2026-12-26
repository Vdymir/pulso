package dev.pulso.shared

private const val IMPORTANCE_FOREGROUND = 100

internal actual fun platformLaunch() = AppLaunch(processAgeMs(), startedInBackground())

/** Android 7.0+. Null on other JVMs. */
private fun processAgeMs(): Double? =
    runCatching {
            val started = Class.forName("android.os.Process").getMethod("getStartElapsedRealtime").invoke(null) as Long
            val now = Class.forName("android.os.SystemClock").getMethod("elapsedRealtime").invoke(null) as Long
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
