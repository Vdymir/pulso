package dev.pulso.shared

import kotlinx.serialization.json.*

/**
 * The release and deployment this copy of the app belongs to, sent with every event. Leave out what the
 * app cannot know: a missing value is stored as unknown, never guessed. Values are trimmed, and one that
 * is empty, longer than 80 characters or has square brackets or control characters is left out.
 */
class PulsoDeployment(releaseId: String? = null, deploymentId: String? = null, environment: String? = null) {
    /** Your name for the logical release, shared by all its builds and deployments. */
    val releaseId = known(releaseId)
    /** The one rollout that delivered this copy, as your CI or host names it. */
    val deploymentId = known(deploymentId)
    /** Where it was deployed, such as `production` or `preview`. Not the environment of purchases. */
    val environment = known(environment)
}

/** A cut ID could name another release, so a value that does not fit is dropped rather than shortened. */
private fun known(value: String?) =
    value?.trim()?.takeIf { it.length in 1..80 && it.none { c -> c < ' ' || c in "[]\u007f" } }

/** The build and deployment of this process, sent with its events. */
internal fun Pulso.context() = buildJsonObject {
    put("platform", platform)
    appVersion?.let { put("appVersion", it) }
    buildNumber?.let { put("buildNumber", it) }
    deployment.releaseId?.let { put("releaseId", it) }
    deployment.deploymentId?.let { put("deploymentId", it) }
    deployment.environment?.let { put("environment", it) }
}
