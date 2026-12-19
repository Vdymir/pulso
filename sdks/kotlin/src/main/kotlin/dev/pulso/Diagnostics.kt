package dev.pulso

import java.util.concurrent.Future

/** A crash the operating system reported after the process ended. */
data class NativeCrash(
    val type: String,
    val ts: Long,
    val stack: String? = null,
    val version: String? = null,
)

/**
 * Reads ApplicationExitInfo on Android 11+ through reflection, so this module stays a plain JVM
 * library. Any failure returns an empty list.
 */
object AndroidDiagnostics {
    private const val REASON_CRASH = 4
    private const val REASON_CRASH_NATIVE = 5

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
                            REASON_CRASH_NATIVE -> "AndroidNativeCrash"
                            REASON_CRASH -> if (includeJvm) "AndroidCrash" else null
                            else -> null
                        } ?: return@mapNotNull null
                    NativeCrash(type, get("getTimestamp") as Long)
                }
            }
            .getOrDefault(emptyList())
    }
}

/**
 * Forward Android process exits caused by crashes since the previous call. JVM crashes are skipped
 * when [Pulso.installCrashHandler] is active, because the handler already kept their stack trace.
 */
fun Pulso.collectNativeCrashes(context: Any): Future<Int> =
    captureNativeCrashes(AndroidDiagnostics.exitCrashes(context, includeJvm = !handlesJvmCrashes))
