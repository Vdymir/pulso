package dev.pulso.shared

import kotlinx.serialization.json.*

// Breadcrumbs, hangs and crashes of an earlier process.

/** Records a crash of an earlier process, without the current session. */
internal fun Pulso.recordNativeCrash(crash: NativeCrash) =
    record(
        "error",
        buildJsonObject {
            put("type", crash.type.take(200))
            put("message", crash.message.take(4000))
            put("fatal", crash.fatal)
            put("handled", false)
            put("ts", crash.ts)
            crash.stack?.let { put("stack", it.take(10000)) }
            putJsonObject("tags") { put("source", "native") }
            putJsonObject("ctx") {
                put("platform", platform)
                crash.version?.let { put("appVersion", it) }
                crash.build?.let { put("buildNumber", it) }
            }
        },
        native = true,
    )

internal fun Pulso.recordBreadcrumb(category: String, message: String, data: JsonObject) {
    if (!access.identity || !crashes) return
    crumbs.add(
        buildJsonObject {
            put("ts", now())
            put("category", category.take(40))
            put("message", message.take(300))
            put("data", data)
        }
    )
    if (crumbs.size > 20) crumbs.removeAt(0)
}

internal fun Pulso.recordHang(blockedMs: Long, stack: String?) =
    record(
        "error",
        buildJsonObject {
            put("type", "AppHang")
            put("message", "Main thread blocked for at least $blockedMs ms")
            put("fatal", false)
            put("handled", false)
            stack?.let { put("stack", it.take(10000)) }
            putJsonObject("tags") { put("source", "watchdog") }
        },
    )
