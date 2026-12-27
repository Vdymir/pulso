package dev.pulso

import org.json.JSONObject

/** Validates a message, keeps it on the device and tries to send it. Runs on the worker. */
internal fun Pulso.queueFeedback(
    message: String,
    kind: String,
    email: String?,
    screenshot: String?,
    metadata: Map<String, Any?>,
): Boolean {
    if (
        !access.feedback ||
            message.isBlank() ||
            message.length > 10000 ||
            kind !in listOf("bug", "idea", "other") ||
            (email?.length ?: 0) > 200 ||
            (screenshot?.length ?: 0) > 8000000
    )
        return false
    val item =
        context()
            .put("id", id())
            .put("kind", kind)
            .put("message", message)
            .put("anonymousId", anon)
            .put("userId", user)
            .put("sessionId", if (enabled) session else null)
            .put("email", email)
            .put("screenshot", screenshot)
            .put("metadata", redact(JSONObject(metadata)))
    outbox.add(item)
    if (outbox.size > 10) outbox.removeAt(0)
    persist()
    return drain()
}
