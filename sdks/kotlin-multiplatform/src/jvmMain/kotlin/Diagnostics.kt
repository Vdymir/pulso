package dev.pulso.shared

import java.io.InputStream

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

/**
 * Reads ApplicationExitInfo on Android 11+ through reflection, so this module stays a plain JVM
 * library. Any failure returns an empty list.
 */
object AndroidDiagnostics {
    private const val REASON_CRASH = 4
    private const val REASON_CRASH_NATIVE = 5
    private const val REASON_ANR = 6
    private const val SUMMARY = "pulso1"

    fun sdkInt(): Int =
        runCatching { Class.forName("android.os.Build\$VERSION").getField("SDK_INT").getInt(null) }
            .getOrDefault(0)

    /**
     * The process state summary Android keeps with each exit (at most 128 bytes): the version and
     * build that were running, so a report read after an update still names its own build.
     */
    fun summary(version: String?, build: String?): ByteArray =
        listOf(SUMMARY, version.orEmpty().take(50), build.orEmpty().take(50))
            .joinToString("\n")
            .toByteArray()

    /** Version and build from [summary], or null for exits recorded before Pulso stored one. */
    fun parseSummary(bytes: ByteArray?): Pair<String?, String?>? {
        val parts = bytes?.toString(Charsets.UTF_8)?.split("\n") ?: return null
        if (parts.size != 3 || parts[0] != SUMMARY) return null
        return parts[1].ifEmpty { null } to parts[2].ifEmpty { null }
    }

    /**
     * The main thread of an ANR trace dump: from its `"main"` header to the next blank line. Its
     * `at` frames are what R8 retrace resolves.
     */
    fun mainThread(trace: String): String? {
        val lines = trace.lines()
        val start = lines.indexOfFirst { it.startsWith("\"main\"") }
        if (start < 0) return null
        val end = (start until lines.size).firstOrNull { lines[it].isBlank() } ?: lines.size
        return lines.subList(start, end).joinToString("\n").take(10000)
    }

    /** InputStream.readNBytes needs Android 13, and ANR exits exist since Android 11. */
    private fun readAtMost(input: InputStream, limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (out.size() < limit) {
            val n = input.read(buffer, 0, minOf(buffer.size, limit - out.size()))
            if (n < 0) break
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }

    private fun manager(context: Any): Any =
        context.javaClass.getMethod("getSystemService", String::class.java).invoke(context, "activity")!!

    /** Store this process's version and build with its future exit record (Android 11+). */
    fun recordBuild(context: Any, version: String?, build: String?, sdk: Int = sdkInt()): Boolean {
        if (sdk < 30) return false
        return runCatching {
                val manager = manager(context)
                manager.javaClass
                    .getMethod("setProcessStateSummary", ByteArray::class.java)
                    .invoke(manager, summary(version, build))
                true
            }
            .getOrDefault(false)
    }

    /** @param context an android.content.Context */
    fun exitCrashes(context: Any, includeJvm: Boolean = true, sdk: Int = sdkInt()): List<NativeCrash> {
        if (sdk < 30) return emptyList()
        return runCatching {
                val pkg = context.javaClass.getMethod("getPackageName").invoke(context) as String
                val manager = manager(context)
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
                    fun optional(name: String) = runCatching { get(name) }.getOrNull()
                    if (get("getProcessName") != pkg) return@mapNotNull null
                    val reason = get("getReason") as Int
                    val type =
                        when (reason) {
                            REASON_CRASH_NATIVE -> "AndroidNativeCrash"
                            REASON_CRASH -> if (includeJvm) "AndroidCrash" else null
                            REASON_ANR -> "ANR"
                            else -> null
                        } ?: return@mapNotNull null
                    val build = parseSummary(optional("getProcessStateSummary") as? ByteArray)
                    val ts = get("getTimestamp") as Long
                    if (reason == REASON_CRASH_NATIVE) {
                        // Android 12+ keeps the tombstone of a native crash; only its crashing thread is sent.
                        val tombstone =
                            runCatching {
                                    (optional("getTraceInputStream") as? InputStream)?.use {
                                        Tombstone.read(readAtMost(it, 4_000_000))
                                    }
                                }
                                .getOrNull()
                        return@mapNotNull NativeCrash(
                            type,
                            ts,
                            stack = tombstone?.stack,
                            version = build?.first,
                            message = tombstone?.message ?: "Native crash",
                            build = build?.second,
                        )
                    }
                    if (reason == REASON_CRASH)
                        return@mapNotNull NativeCrash(type, ts, version = build?.first, message = "JVM crash", build = build?.second)
                    // The system's ANR dump holds every thread; the main thread is the one that hung.
                    val trace =
                        (optional("getTraceInputStream") as? InputStream)?.use {
                            readAtMost(it, 2_000_000).toString(Charsets.UTF_8)
                        }
                    val description = (optional("getDescription") as? String)?.take(300)
                    NativeCrash(
                        type,
                        ts,
                        stack = trace?.let(::mainThread),
                        version = build?.first,
                        message = description?.let { "Application Not Responding: $it" } ?: "Application Not Responding",
                        build = build?.second,
                    )
                }
            }
            .getOrDefault(emptyList())
    }
}

/**
 * Forward Android crash and ANR exits, and store this process's version and build for its own exit
 * record. Java exits are skipped while installCrashHandler is active.
 */
fun Pulso.collectNativeCrashes(context: Any): Int = collectNativeCrashes(context, AndroidDiagnostics.sdkInt())

internal fun Pulso.collectNativeCrashes(context: Any, sdk: Int): Int {
    val reports = AndroidDiagnostics.exitCrashes(context, includeJvm = !handlesFatal, sdk = sdk)
    AndroidDiagnostics.recordBuild(context, appVersion, buildNumber, sdk)
    return captureNativeCrashes(reports)
}

// Coroutines can call the thread group's handler directly, bypassing Thread.dispatchUncaughtException.
internal fun isCrashDispatch(frame: StackTraceElement): Boolean =
    (frame.className == "java.lang.Thread" && frame.methodName == "dispatchUncaughtException") ||
        (frame.className == "java.lang.ThreadGroup" && frame.methodName == "uncaughtException")

/**
 * Watches a thread that runs posted work, such as Android's main thread. When a posted check waits
 * longer than [thresholdMs], it reports the thread's stack once and waits for the thread to recover.
 */
class HangWatchdog(
    private val thresholdMs: Long,
    private val thread: Thread,
    private val post: (Runnable) -> Unit,
    private val active: () -> Boolean,
    private val onHang: (Long, Array<StackTraceElement>) -> Unit,
) {
    @Volatile private var running = true
    @Volatile private var answered = true
    private val worker =
        Thread({ loop() }, "Pulso hang watchdog").apply {
            isDaemon = true
            start()
        }

    private fun loop() {
        while (running) {
            try {
                if (!active()) {
                    Thread.sleep(thresholdMs)
                    continue
                }
                answered = false
                post(Runnable { answered = true })
                Thread.sleep(thresholdMs)
                if (answered || !running) continue
                val trace = thread.stackTrace
                // Android can block inside the uncaught exception handler while it reports a fatal crash.
                val crashing = trace.any(::isCrashDispatch)
                if (!crashing && !answered && running && active()) onHang(thresholdMs, trace)
                // One report per hang: wait until the thread runs the check again.
                while (running && !answered) Thread.sleep(thresholdMs / 4 + 1)
            } catch (_: InterruptedException) {
                return
            } catch (_: Throwable) {
                Thread.sleep(thresholdMs)
            }
        }
    }

    fun stop() {
        running = false
        worker.interrupt()
    }
}

/**
 * Report [thread] when work given to [post] waits [thresholdMs] or longer, as a non-fatal AppHang
 * with its stack, while crash reporting is allowed. The client is confined to one worker, so the report
 * is handed to [worker], which must run it there. Returns a function that stops monitoring.
 */
fun Pulso.monitorHangs(
    thread: Thread,
    post: (Runnable) -> Unit,
    worker: (() -> Unit) -> Unit,
    thresholdMs: Long = 2_000,
): () -> Unit {
    require(thresholdMs >= 100)
    // Call on the client's worker. The watchdog thread reads consent through this flag.
    val allowed = java.util.concurrent.atomic.AtomicBoolean(consent["crashes"] == true)
    val watchdog =
        HangWatchdog(thresholdMs, thread, post, { allowed.get() }) { ms, trace ->
            val stack = "AppHang: Main thread blocked for at least $ms ms\n" + trace.joinToString("\n") { "\tat $it" }
            worker { captureHang(ms, stack) }
        }
    val refresh = subscribe { allowed.set(consent["crashes"] == true) }
    return {
        refresh()
        watchdog.stop()
    }
}

/** [monitorHangs] for Android's main thread, found through reflection. Elsewhere it does nothing. */
fun Pulso.monitorMainThreadHangs(worker: (() -> Unit) -> Unit, thresholdMs: Long = 2_000): () -> Unit =
    runCatching {
            val looperClass = Class.forName("android.os.Looper")
            val looper = looperClass.getMethod("getMainLooper").invoke(null)
            val thread = looperClass.getMethod("getThread").invoke(looper) as Thread
            val handler = Class.forName("android.os.Handler").getConstructor(looperClass).newInstance(looper)
            val postMethod = handler.javaClass.getMethod("post", Runnable::class.java)
            monitorHangs(thread, { postMethod.invoke(handler, it) }, worker, thresholdMs)
        }
        .getOrDefault {}
