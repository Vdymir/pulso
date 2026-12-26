package dev.pulso.pulso_sdk

import android.app.ActivityManager
import android.os.Build
import android.os.Process
import android.os.SystemClock
import java.util.concurrent.atomic.AtomicBoolean

/**
 * How the system started this process. [LaunchProvider] calls [observe] when the process starts, because
 * the importance changes as soon as the person opens the app. Only the first [read] gets an answer,
 * because a new client in the same process is not a new start.
 */
internal object AppLaunch {
    @Volatile private var background: Boolean? = null
    private val claimed = AtomicBoolean()

    fun observe() {
        if (background != null) return
        val info = ActivityManager.RunningAppProcessInfo()
        runCatching { ActivityManager.getMyMemoryState(info) }.onSuccess {
            background = info.importance > ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }
    }

    /** `background`, and `processAgeMs` when Android tells when the process started (7.0+). */
    fun read(): Map<String, Any>? {
        observe()
        if (!claimed.compareAndSet(false, true)) return null
        val launch = mutableMapOf<String, Any>("background" to (background == true))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N)
            launch["processAgeMs"] =
                (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()).toDouble()
        return launch
    }
}
