package dev.pulso

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

// The state that survives a restart: identity, consent, cursors and everything waiting to be sent.

internal fun Pulso.restore() {
    val savedFile = file
    if (savedFile?.isFile == true)
        runCatching {
            val state = JSONObject(savedFile.readText())
            anon = state.getString("anon")
            access.grant(
                state.optBoolean("enabled", true),
                state.optBoolean("crashes", true),
                state.optBoolean("performance", true),
            )
            nativeCursor = state.optLong("nativeCursor", 0)
            releaseVersion = state.optString("appVersion").ifEmpty { null }
            releaseBuild = state.optString("appBuild").ifEmpty { null }
            val messages = state.optJSONArray("feedback") ?: JSONArray()
            if (access.feedback) repeat(messages.length()) { outbox.add(messages.getJSONObject(it)) }
            val outcomes = state.optJSONArray("surveyOutbox") ?: JSONArray()
            if (access.surveys) repeat(outcomes.length()) { surveyOutbox.add(outcomes.getJSONObject(it)) }
            val done = state.optJSONArray("surveysDone") ?: JSONArray()
            repeat(done.length()) { surveysDone.add(done.getString(it)) }
            val saved = state.getJSONArray("events")
            repeat(saved.length()) {
                saved.getJSONObject(it).let { e ->
                    if (access.allows(e.getString("kind"))) queue.add(e)
                }
            }
        }
}

internal fun Pulso.persist() {
    val target = file ?: return
    runCatching {
        target.parentFile?.mkdirs()
        val tmp = File(target.path + ".tmp")
        tmp.writeText(
            JSONObject()
                .put("anon", anon)
                .put("enabled", access.grantedAnalytics)
                .put("crashes", access.grantedCrashes)
                .put("performance", access.grantedPerformance)
                .put("nativeCursor", nativeCursor)
                .put("appVersion", releaseVersion)
                .put("appBuild", releaseBuild)
                .put("feedback", JSONArray(outbox))
                .put("surveyOutbox", JSONArray(surveyOutbox))
                .put("surveysDone", JSONArray(surveysDone.sorted()))
                .put("events", JSONArray(queue))
                .toString()
        )
        check(tmp.renameTo(target))
    }
}

/** Forgets the person: new IDs, and nothing left of the previous session. */
internal fun Pulso.rotate() {
    exposures.clear()
    extras.clear()
    history.clear()
    crumbs.clear()
    overrides.clear()
    customer = null
    subscription = null
    user = null
    anon = id()
    session = id()
    started = 0
    flags = JSONObject()
    dropSurveys()
    surveysDone.clear()
    persist()
}
