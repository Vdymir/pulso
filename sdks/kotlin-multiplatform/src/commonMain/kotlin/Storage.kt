package dev.pulso.shared

import kotlinx.serialization.json.*

// The state the host stores between launches: identity, consent, cursors and everything waiting to be sent.

internal fun Pulso.restore(saved: String) {
    val state = Json.parseToJsonElement(saved).jsonObject
    val analytics = state.getValue("enabled").jsonPrimitive.boolean
    access.grant(
        analytics,
        state["crashes"]?.jsonPrimitive?.boolean ?: analytics,
        state["performance"]?.jsonPrimitive?.boolean ?: analytics,
    )
    nativeCursor = state["nativeCursor"]?.jsonPrimitive?.long ?: 0L
    releaseVersion = state["appVersion"]?.jsonPrimitive?.contentOrNull
    releaseBuild = state["appBuild"]?.jsonPrimitive?.contentOrNull
    if (access.identity) {
        // Missing when the person had declined analytics and the app has none anymore.
        state["anonymous"]?.let { anonymous = it.jsonPrimitive.content }
        user = state["user"]?.jsonPrimitive?.content
        state["feedback"]?.jsonArray?.takeLast(10)?.forEach { item ->
            outbox.add(item.jsonObject)
        }
        state["surveyOutbox"]?.jsonArray?.takeLast(50)?.forEach { item ->
            surveyOutbox.add(item.jsonObject)
        }
        state["surveysDone"]?.jsonArray?.forEach { item ->
            surveysDone.add(item.jsonPrimitive.content)
        }
    }
    state["events"]?.jsonArray?.takeLast(1000)?.forEach { item ->
        if (access.allows(item.jsonObject.getValue("kind").jsonPrimitive.content))
            events.add(item.jsonObject)
    }
}

internal fun Pulso.save() =
    persist(
        buildJsonObject {
                put("enabled", access.grantedAnalytics)
                put("crashes", access.grantedCrashes)
                put("performance", access.grantedPerformance)
                put("nativeCursor", nativeCursor)
                releaseVersion?.let { put("appVersion", it) }
                releaseBuild?.let { put("appBuild", it) }
                if (access.identity) {
                    put("anonymous", anonymous)
                    user?.let { put("user", it) }
                    put("feedback", JsonArray(outbox))
                    put("surveyOutbox", JsonArray(surveyOutbox))
                    put("surveysDone", JsonArray(surveysDone.sorted().map { JsonPrimitive(it) }))
                }
                put("events", JsonArray(events))
            }
            .toString()
    )

/** New IDs, and nothing left of the previous person or session. */
internal fun Pulso.forgetPerson() {
    user = null
    anonymous = id()
    session = id()
    started = null
    customer = null
    subscription = null
    flags = empty
    extras = empty
    exposures.clear()
    overrides.clear()
    history.clear()
    crumbs.clear()
    dropSurveys()
    surveysDone.clear()
    save()
    notifyChanges()
}
