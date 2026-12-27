package dev.pulso

import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

// Sends the queues in order and respects the pause a `Retry-After` asks for. Runs on the worker.

internal fun postJson(url: URL, body: String): String {
    val connection = url.openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toByteArray()) }
        val status = connection.responseCode
        if (status != 200)
            throw PulsoHttpException(status, retryAfterSeconds(connection.getHeaderField("Retry-After")))
        return connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
        connection.disconnect()
    }
}

internal fun Pulso.pauseLeft() = (pauseNanos - (System.nanoTime() - pausedAt)).coerceAtLeast(0)

internal fun Pulso.request(route: String, data: JSONObject) =
    try {
        JSONObject(send(URL("$base/v1/$route?key=$key"), data.toString()))
    } catch (error: PulsoHttpException) {
        // Flags and surveys are not limited, so they never start a pause.
        if (route == "ingest" || route == "feedback" || route == "surveys/responses") throttle(error)
        throw error
    }

internal fun Pulso.throttle(error: PulsoHttpException) {
    val seconds = error.retryAfter ?: return
    if ((error.status != 429 && error.status != 503) || seconds <= 0) return
    val wait = TimeUnit.SECONDS.toNanos(seconds.coerceAtMost(3600))
    if (wait > pauseLeft()) {
        pausedAt = System.nanoTime()
        pauseNanos = wait
    }
}

/** Let [seconds] of the pause go by (tests). */
internal fun Pulso.elapsePause(seconds: Double) = enqueue { pausedAt -= (seconds * 1e9).toLong() }

internal fun Pulso.drain(): Boolean =
    runCatching {
            // Nothing queued goes out while paused; the scheduled drain resumes afterwards.
            if (pauseLeft() > 0) return@runCatching false
            while (queue.isNotEmpty()) {
                val batch = queue.take(50)
                val result =
                    request(
                        "ingest",
                        JSONObject().put("events", JSONArray(batch)).put("sdk", sdk),
                    )
                check(
                    result.getInt("accepted") in 0..batch.size &&
                        result.getInt("rejected") == batch.size - result.getInt("accepted")
                )
                sent += result.getInt("accepted")
                queue.subList(0, batch.size).clear()
                persist()
            }
            while (access.surveys && surveyOutbox.isNotEmpty()) {
                val item = surveyOutbox.first()
                try {
                    check(request("surveys/responses", item).optBoolean("accepted"))
                } catch (error: PulsoHttpException) {
                    // Retry 408, 429 and 5xx later with the same ID; drop what the server rejected.
                    if (error.status !in 400..499 || error.status == 408 || error.status == 429) throw error
                }
                surveyOutbox.removeAt(0)
                persist()
            }
            while (access.feedback && outbox.isNotEmpty()) {
                val item = outbox.first()
                check(request("feedback", item).getString("id") == item.getString("id"))
                outbox.removeAt(0)
                persist()
            }
            true
        }
        .getOrDefault(false)
