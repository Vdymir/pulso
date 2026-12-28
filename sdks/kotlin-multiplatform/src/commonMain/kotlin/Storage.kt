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
            }
            .toString()
            // The events go last and only the new ones are encoded: this runs for every event recorded.
            .let { state -> state.dropLast(1) + ",\"events\":" + encoded.array(events) + "}" }
    )

/**
 * The encoded copy of each queued event, so that saving the queue only encodes the new ones. The queue
 * only drops events and adds new ones at the end, so both lists keep the same order.
 */
internal class EncodedEvents {
    private var events = emptyList<JsonObject>()
    private var copies = emptyList<String>()

    /** The same text as `JsonArray(queue).toString()`. */
    fun array(queue: List<JsonObject>): String {
        val next = ArrayList<String>(queue.size)
        var i = 0
        for (event in queue) {
            while (i < events.size && events[i] !== event) i++
            next.add(if (i < events.size) copies[i++] else event.toString())
        }
        events = queue.toList()
        copies = next
        return next.joinToString(",", "[", "]")
    }
}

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
