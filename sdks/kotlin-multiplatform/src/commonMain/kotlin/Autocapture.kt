package dev.pulso.shared

/**
 * Turns Android activity callbacks into screens and lifecycle events. Use it on the client's worker.
 * A configuration change (such as a rotation) stops and starts an activity without leaving the app.
 */
internal class ActivityTracker(
    private val client: Pulso,
    private val screens: Boolean,
    private val lifecycle: Boolean,
) {
    private var started = 0
    private var changing = false
    private var cold = true
    private var last: String? = null
    var active = true

    fun started() {
        if (!active) return
        started++
        if (started == 1 && lifecycle && !changing) {
            // The first activity of the process is the cold start, so a launch without UI opens nothing.
            if (cold) client.recordLaunch() else client.appOpened()
        }
        cold = false
        changing = false
    }

    fun stopped(changingConfigurations: Boolean) {
        if (!active || started == 0) return
        started--
        changing = changingConfigurations
        if (started == 0 && lifecycle && !changing) client.appBackgrounded()
    }

    fun resumed(name: String) {
        if (!active || !screens || name.isEmpty() || name == last) return
        last = name
        client.screen(name)
    }
}
