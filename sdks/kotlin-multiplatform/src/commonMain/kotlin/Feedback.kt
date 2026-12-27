package dev.pulso.shared

import kotlinx.serialization.json.*

/** Validates a message, keeps it on the device and tries to send it. */
internal fun Pulso.queueFeedback(
    message: String,
    kind: String,
    email: String?,
    screenshot: String?,
    metadata: JsonObject,
): Boolean {
    if (
        !access.feedback ||
            closed ||
            message.isBlank() ||
            message.length > 10000 ||
            kind !in listOf("bug", "idea", "other") ||
            (email?.length ?: 0) > 200 ||
            (screenshot?.length ?: 0) > 8000000
    )
        return false
    val item = buildJsonObject {
        put("id", id())
        put("message", message)
        put("kind", kind)
        put("platform", platform)
        put("anonymousId", anonymous)
        if (enabled) put("sessionId", session)
        user?.let { put("userId", it) }
        email?.let { put("email", it) }
        screenshot?.let { put("screenshot", it) }
        put("metadata", redact(metadata))
    }
    if (outbox.size >= 10) outbox.removeAt(0)
    outbox.add(item)
    save()
    return flush()
}
