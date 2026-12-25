package dev.pulso.shared

import kotlinx.serialization.json.*

// Lifecycle events of autocapture: install, update, open and background.

/** Record a reserved lifecycle event with only its own props: no super properties. */
internal fun Pulso.reserved(name: String, props: JsonObject = buildJsonObject {}) {
    if (kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0)) return
    record(
        "track",
        buildJsonObject {
            put("name", name)
            put("props", props)
        },
    )
}

/**
 * Once per launch: `app_installed` or `app_updated` when the stored version and build differ from
 * [appVersion] and [buildNumber], then the cold `app_opened`. Detection needs a known version.
 */
internal fun Pulso.recordLaunch() {
    if (launched || closed) return
    launched = true
    val current = appVersion
    if (current != null) {
        val previous = releaseVersion
        val previousBuild = releaseBuild
        val props = buildJsonObject {
            put("version", current.take(100))
            buildNumber?.let { put("build", it.take(100)) }
            if (previous != null) {
                put("previousVersion", previous.take(100))
                previousBuild?.let { put("previousBuild", it.take(100)) }
            }
        }
        if (previous != null) {
            if (previous != current || previousBuild != buildNumber) reserved("app_updated", props)
        } else if (!preexisting) {
            // Without restored state this is the first launch with Pulso, not an SDK upgrade.
            reserved("app_installed", props)
        }
        releaseVersion = current
        releaseBuild = buildNumber
        save()
    }
    reserved("app_opened", buildJsonObject { put("fromBackground", false) })
}

internal fun Pulso.appOpened() = reserved("app_opened", buildJsonObject { put("fromBackground", true) })

internal fun Pulso.appBackgrounded() {
    reserved("app_backgrounded")
    background()
}
