package dev.pulso

import java.util.concurrent.Future
import org.json.JSONObject

// Fetches surveys, opens them when their trigger event is recorded and queues their outcomes. Runs on the worker.

/** Treat the cached surveys as stale (tests). */
internal fun Pulso.expireSurveyCache() = enqueue { surveysAt = 0 }

internal fun Pulso.fresh() = surveysAt != 0L && System.currentTimeMillis() - surveysAt < 300_000

internal fun Pulso.eligible() = if (access.surveys) surveyCache.filter { it.id !in surveysDone } else emptyList()

internal fun Pulso.dropSurveys() {
    surveyCache = emptyList()
    surveysAt = 0
    surveysFailedAt = 0
}

internal fun Pulso.loadSurveys() {
    val body =
        JSONObject()
            .put("platform", platform)
            .put("appVersion", version)
            .put("userId", user)
            .put("anonymousId", anon)
    runCatching {
            val list = request("surveys", body).getJSONArray("surveys")
            surveyCache = (0 until list.length()).mapNotNull { parseSurvey(list.optJSONObject(it)) }
            surveysAt = System.currentTimeMillis()
            surveysFailedAt = 0
        }
        // Keep the previous cache.
        .onFailure { surveysFailedAt = System.currentTimeMillis() }
}

internal fun Pulso.fireSurvey(name: String) {
    if (!access.surveys || worker.isShutdown || surveyListeners.isEmpty()) return
    // After a failed fetch, events wait a minute before fetching again, so offline apps don't
    // retry on every event. The previous cache still answers.
    if (!fresh() && System.currentTimeMillis() - surveysFailedAt >= 60_000) loadSurveys()
    val survey = eligible().firstOrNull { it.trigger == name && it.id !in surveysTriggered } ?: return
    surveysTriggered.add(survey.id)
    surveyListeners.toList().forEach { runCatching { it(survey) } }
}

internal fun Pulso.surveyOutcome(id: String, kind: String, answers: Map<String, Any>?): Future<Boolean> =
    submit(false) {
        if (!access.surveys || id.isEmpty() || id.length > 100) return@submit false
        val item =
            JSONObject()
                .put("id", id())
                .put("surveyId", id)
                .put("kind", kind)
                .put("ts", System.currentTimeMillis())
                .put("platform", platform)
                .put("appVersion", version)
                .put("anonymousId", anon)
                .put("userId", user)
                .put("sessionId", session)
        if (answers != null) item.put("answers", JSONObject(answers))
        // Completed and dismissed surveys are never offered again, even before the server knows.
        if (kind != "shown") surveysDone.add(id)
        surveyOutbox.add(item)
        if (surveyOutbox.size > 50) surveyOutbox.removeAt(0)
        persist()
        drain()
    }
