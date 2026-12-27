package dev.pulso

import java.io.File
import org.json.JSONObject

// Breadcrumbs, hangs, uncaught JVM exceptions and crashes of an earlier process.

/** Record a main thread hang seen by [monitorHangs] in this process. */
internal fun Pulso.captureHang(blockedMs: Long, trace: Array<StackTraceElement>) = enqueue {
    val stack =
        "AppHang: Main thread blocked for at least $blockedMs ms\n" +
            trace.joinToString("\n") { "\tat $it" }
    record(
        "error",
        JSONObject()
            .put("type", "AppHang")
            .put("message", "Main thread blocked for at least $blockedMs ms")
            .put("stack", stack.take(10000))
            .put("fatal", false)
            .put("handled", false)
            .put("tags", JSONObject().put("source", "watchdog")),
    )
}

/** Writes uncaught exceptions to [target], runs the previous handler and returns an uninstaller. */
internal fun Pulso.saveUncaughtExceptions(target: File): () -> Unit {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    val handler =
        Thread.UncaughtExceptionHandler { thread, error ->
            if (crashes)
                runCatching {
                    target.parentFile?.mkdirs()
                    target.writeText(
                        JSONObject()
                            .put("type", error.javaClass.simpleName.ifEmpty { "Throwable" })
                            .put("message", error.message.orEmpty().take(4000))
                            .put("stack", error.stackTraceToString().take(10000))
                            .put("ts", System.currentTimeMillis())
                            .put("fatal", true)
                            .put("handled", false)
                            .put("tags", JSONObject().put("source", "jvm"))
                            .put("ctx", context())
                            .toString()
                    )
                }
            previous?.uncaughtException(thread, error)
        }
    Thread.setDefaultUncaughtExceptionHandler(handler)
    handlesJvmCrashes = true
    return {
        if (Thread.getDefaultUncaughtExceptionHandler() === handler)
            Thread.setDefaultUncaughtExceptionHandler(previous)
        handlesJvmCrashes = false
    }
}

/** Records a crash of an earlier process, without the current session. */
internal fun Pulso.recordNativeCrash(crash: NativeCrash) =
    record(
        "error",
        JSONObject()
            .put("type", crash.type.take(200))
            .put("message", crash.message.take(4000))
            .put("ts", crash.ts)
            .put("stack", crash.stack?.take(10000))
            .put("fatal", crash.fatal)
            .put("handled", false)
            .put("tags", JSONObject().put("source", "native"))
            .put(
                "ctx",
                JSONObject()
                    .put("platform", platform)
                    .put("appVersion", crash.version)
                    .put("buildNumber", crash.build),
            ),
        native = true,
    )

/** Queues the exception that ended the previous process, if [Pulso.installCrashHandler] saved one. */
internal fun Pulso.recordSavedCrash() {
    crashFile
        ?.takeIf { it.isFile }
        ?.let { pending ->
            val report = runCatching { JSONObject(pending.readText()) }.getOrNull()
            pending.delete()
            if (report != null) enqueue { record("error", report) }
        }
}

internal fun Pulso.recordBreadcrumb(category: String, message: String, data: Map<String, Any?>) {
    if (access.identity && crashes) {
        crumbs.add(
            JSONObject()
                .put("category", category.take(40))
                .put("message", message.take(300))
                .put("ts", System.currentTimeMillis())
                .put("data", JSONObject(data))
        )
        if (crumbs.size > 20) crumbs.removeAt(0)
    }
}
