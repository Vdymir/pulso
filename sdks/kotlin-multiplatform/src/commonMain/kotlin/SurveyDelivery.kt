package dev.pulso.shared

import kotlinx.serialization.json.*

// Fetches surveys, opens them when their trigger event is recorded and queues their outcomes.

/** Treat the cached surveys as stale (tests). */
internal fun Pulso.expireSurveyCache() {
    surveysAt = 0
}

internal fun Pulso.fresh() = surveysAt != 0L && now() - surveysAt < 300_000

internal fun Pulso.eligible() = if (access.surveys && !closed) surveyCache.filter { it.id !in surveysDone } else emptyList()

internal fun Pulso.dropSurveys() {
    surveyCache = emptyList()
    surveysAt = 0
    waitingTriggers.clear()
}

internal fun Pulso.loadSurveys() {
    val body = buildJsonObject {
        put("platform", platform)
        appVersion?.let { put("appVersion", it) }
        user?.let { put("userId", it) }
        put("anonymousId", anonymous)
    }
    // A failed fetch keeps the previous cache.
    val list = runCatching { request("surveys", body).getValue("surveys").jsonArray }.getOrNull() ?: return
    surveyCache = list.mapNotNull { parseSurvey(it) }
    surveysAt = now()
}

internal fun Pulso.surveyTrigger(name: String) {
    if (!access.surveys || closed) return
    if (fresh()) fireSurvey(name) else if (waitingTriggers.size < 20) waitingTriggers.add(name)
}

internal fun Pulso.resolveTriggers() {
    if (waitingTriggers.isEmpty()) return
    if (access.surveys && !closed && surveyListeners.isNotEmpty() && !fresh()) loadSurveys()
    val names = waitingTriggers.toList()
    waitingTriggers.clear()
    names.forEach { fireSurvey(it) }
}

internal fun Pulso.fireSurvey(name: String) {
    if (!access.surveys || closed) return
    val survey = eligible().firstOrNull { it.trigger == name && it.id !in surveysTriggered } ?: return
    surveysTriggered.add(survey.id)
    surveyListeners.toList().forEach { runCatching { it(survey) } }
}

internal fun Pulso.surveyOutcome(id: String, kind: String, answers: Map<String, Any>?): Boolean {
    if (!access.surveys || closed || id.length !in 1..100) return false
    val item = buildJsonObject {
        put("id", id())
        put("surveyId", id)
        put("kind", kind)
        put("ts", now())
        put("platform", platform)
        appVersion?.let { put("appVersion", it) }
        put("anonymousId", anonymous)
        put("sessionId", session)
        user?.let { put("userId", it) }
        answers?.let { put("answers", JsonObject(it.mapValues { (_, value) -> answerJson(value) })) }
    }
    // Completed and dismissed surveys are never offered again, even before the server knows.
    if (kind != "shown") surveysDone.add(id)
    if (surveyOutbox.size >= 50) surveyOutbox.removeAt(0)
    surveyOutbox.add(item)
    save()
    return flush()
}
