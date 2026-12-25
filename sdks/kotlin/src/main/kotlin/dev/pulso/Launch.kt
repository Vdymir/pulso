package dev.pulso

import org.json.JSONObject

// Lifecycle events of autocapture: install, update, open and background.

/** Record a reserved lifecycle event with only its own props: no super properties. */
internal fun Pulso.reserved(name: String, props: JSONObject) {
    if (kotlin.random.Random.nextDouble() >= (eventSampleRates[name] ?: 1.0)) return
    record("track", JSONObject().put("name", name).put("props", props))
}

/**
 * Once per launch: `app_installed` or `app_updated` when the stored version and build differ from
 * this client's, then the cold `app_opened`. Detection needs a directory and a version.
 */
internal fun Pulso.recordLaunch() = enqueue {
    if (launched) return@enqueue
    launched = true
    val current = version
    if (current != null && file != null) {
        val props = JSONObject().put("version", current.take(100)).put("build", buildNumber?.take(100))
        val previous = releaseVersion
        if (previous != null) {
            if (previous != current || releaseBuild != buildNumber)
                reserved(
                    "app_updated",
                    props.put("previousVersion", previous.take(100)).put("previousBuild", releaseBuild?.take(100)),
                )
        } else if (!preexisting) {
            // Without earlier state this is the first launch with Pulso, not an SDK upgrade.
            reserved("app_installed", props)
        }
        releaseVersion = current
        releaseBuild = buildNumber
        persist()
    }
    reserved("app_opened", JSONObject().put("fromBackground", false))
}

internal fun Pulso.appOpened() = enqueue { reserved("app_opened", JSONObject().put("fromBackground", true)) }

internal fun Pulso.appBackgrounded() {
    enqueue { reserved("app_backgrounded", JSONObject()) }
    background()
}
