package dev.pulso.shared

/**
 * Record uncaught JVM exceptions as fatal errors before the process ends, then run the previous
 * handler. The persist callback must write synchronously. Returns an uninstaller.
 */
fun Pulso.installCrashHandler(): () -> Unit {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    val handler =
        Thread.UncaughtExceptionHandler { thread, error ->
            runCatching { captureFatal(error) }
            previous?.uncaughtException(thread, error)
        }
    Thread.setDefaultUncaughtExceptionHandler(handler)
    handlesFatal = true
    return {
        if (Thread.getDefaultUncaughtExceptionHandler() === handler)
            Thread.setDefaultUncaughtExceptionHandler(previous)
        handlesFatal = false
    }
}

/** Reads ApplicationExitInfo on Android 11+ through reflection. Any failure returns no reports. */
object AndroidDiagnostics {
    fun sdkInt(): Int =
        runCatching { Class.forName("android.os.Build\$VERSION").getField("SDK_INT").getInt(null) }
            .getOrDefault(0)

    /** @param context an android.content.Context */
    fun exitCrashes(context: Any, includeJvm: Boolean = true, sdk: Int = sdkInt()): List<NativeCrash> {
        if (sdk < 30) return emptyList()
        return runCatching {
                val pkg = context.javaClass.getMethod("getPackageName").invoke(context) as String
                val manager =
                    context.javaClass
                        .getMethod("getSystemService", String::class.java)
                        .invoke(context, "activity")!!
                val exits =
                    manager.javaClass
                        .getMethod(
                            "getHistoricalProcessExitReasons",
                            String::class.java,
                            Int::class.javaPrimitiveType,
                            Int::class.javaPrimitiveType,
                        )
                        .invoke(manager, pkg, 0, 50) as List<*>
                exits.mapNotNull { exit ->
                    exit ?: return@mapNotNull null
                    fun get(name: String) = exit.javaClass.getMethod(name).invoke(exit)
                    if (get("getProcessName") != pkg) return@mapNotNull null
                    val type =
                        when (get("getReason") as Int) {
                            5 -> "AndroidNativeCrash"
                            4 -> if (includeJvm) "AndroidCrash" else null
                            else -> null
                        } ?: return@mapNotNull null
                    NativeCrash(type, get("getTimestamp") as Long)
                }
            }
            .getOrDefault(emptyList())
    }
}

/** Forward Android crash exits. Java exits are skipped while installCrashHandler is active. */
fun Pulso.collectNativeCrashes(context: Any): Int =
    captureNativeCrashes(AndroidDiagnostics.exitCrashes(context, includeJvm = !handlesFatal))
