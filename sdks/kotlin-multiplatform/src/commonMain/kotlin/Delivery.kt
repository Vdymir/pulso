package dev.pulso.shared

import kotlin.time.Duration.Companion.seconds
import kotlinx.serialization.json.*

// Sends the queues in order and respects the pause a `Retry-After` asks for.

internal fun Pulso.request(route: String, body: JsonObject) =
    try {
        Json.parseToJsonElement(post(base + route + query, body.toString())).jsonObject
    } catch (error: PulsoHttpException) {
        // Flags and surveys are not limited, so they never start a pause.
        if (route == "ingest" || route == "feedback" || route == "surveys/responses") throttle(error)
        throw error
    }

internal val Pulso.paused
    get() = pausedUntil?.hasNotPassedNow() == true

internal fun Pulso.throttle(error: PulsoHttpException) {
    val seconds = error.retryAfter ?: return
    if ((error.status != 429 && error.status != 503) || seconds <= 0) return
    val until = clock.markNow() + seconds.coerceAtMost(3600).seconds
    val current = pausedUntil
    if (current == null || until > current) pausedUntil = until
}

/** One batch of events, then every survey outcome and message. Stops at the first failure. */
internal fun Pulso.sendQueues(): Boolean {
    if (closed) return false
    resolveTriggers()
    if (paused) return false
    if (pending > 0) {
        val batch = events.take(50)
        val body = buildJsonObject {
            put("sdk", sdk)
            put("events", JsonArray(batch))
        }
        val accepted =
            runCatching {
                    val result = request("ingest", body)
                    val count = result.getValue("accepted").jsonPrimitive.int
                    check(
                        count in 0..batch.size &&
                            result.getValue("rejected").jsonPrimitive.int == batch.size - count
                    )
                    count
                }
                .getOrNull() ?: return false
        sent += accepted
        events.subList(0, batch.size).clear()
        save()
    }
    while (access.surveys && surveyOutbox.isNotEmpty()) {
        val item = surveyOutbox.first()
        val result = runCatching { request("surveys/responses", item)["accepted"] }
        val error = result.exceptionOrNull()
        if (error == null && result.getOrNull() != JsonPrimitive(true)) return false
        // Retry network errors, 408, 429 and 5xx later with the same ID; drop what the server rejected.
        if (
            error != null &&
                (error !is PulsoHttpException ||
                    error.status !in 400..499 ||
                    error.status == 408 ||
                    error.status == 429)
        )
            return false
        surveyOutbox.removeAt(0)
        save()
    }
    while (access.feedback && outbox.isNotEmpty()) {
        val item = outbox.first()
        if (runCatching { request("feedback", item)["id"] }.getOrNull() != item["id"])
            return false
        outbox.removeAt(0)
        save()
    }
    return true
}

internal fun Pulso.fetchFlags(): Boolean {
    if (!access.flags || closed) return false
    val result =
        runCatching {
                request(
                        "flags",
                        buildJsonObject {
                            putJsonObject("context") {
                                put("platform", platform)
                                put("anonymousId", anonymous)
                                user?.let { put("userId", it) }
                            }
                        },
                    )
                    .getValue("flags")
                    .jsonObject
            }
            .getOrNull() ?: return false
    flags = result
    notifyChanges()
    return true
}
