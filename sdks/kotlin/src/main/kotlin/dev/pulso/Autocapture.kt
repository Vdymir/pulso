package dev.pulso

import java.lang.reflect.InvocationHandler
import java.lang.reflect.Proxy

/**
 * Turns activity callbacks into screens and lifecycle events. Android calls it on the main thread.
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
    @Volatile var active = true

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

/**
 * Record screens and app lifecycle events automatically. Off by default. Call it once in
 * Application.onCreate with the android.app.Application. [screens] sends a `screen` event named after
 * the activity's simple class name when it resumes. [lifecycle] sends `app_installed` or
 * `app_updated` (from `version` and `buildNumber`) and `app_opened` when the first activity starts,
 * then `app_backgrounded` and `app_opened` as the app leaves and returns to the foreground, and runs
 * [Pulso.background] for you. Everything follows analytics consent like [Pulso.track]. Android only:
 * elsewhere it does nothing. Returns a function that stops autocapture.
 */
fun Pulso.enableAutocapture(application: Any, screens: Boolean = true, lifecycle: Boolean = true): () -> Unit =
    runCatching {
            val callbacks = Class.forName("android.app.Application\$ActivityLifecycleCallbacks")
            enableAutocapture(application, callbacks, screens, lifecycle)
        }
        .getOrDefault {}

internal fun Pulso.enableAutocapture(
    application: Any,
    callbacks: Class<*>,
    screens: Boolean,
    lifecycle: Boolean,
): () -> Unit {
    if (!screens && !lifecycle) return {}
    val app =
        runCatching { application.javaClass.getMethod("getApplicationContext").invoke(application) }.getOrNull()
            ?: application
    val tracker = ActivityTracker(this, screens, lifecycle)
    fun changing(activity: Any?) =
        runCatching { activity?.javaClass?.getMethod("isChangingConfigurations")?.invoke(activity) == true }
            .getOrDefault(false)
    val handler = InvocationHandler { self, method, args ->
        val activity = args?.firstOrNull()
        when (method.name) {
            "equals" -> self === activity
            "hashCode" -> System.identityHashCode(self)
            "toString" -> "PulsoAutocapture"
            else -> {
                // Never let analytics break the app's own lifecycle.
                runCatching {
                    when (method.name) {
                        "onActivityStarted" -> tracker.started()
                        "onActivityStopped" -> tracker.stopped(changing(activity))
                        "onActivityResumed" -> activity?.let { tracker.resumed(it.javaClass.simpleName) }
                    }
                }
                null
            }
        }
    }
    val proxy = Proxy.newProxyInstance(callbacks.classLoader, arrayOf(callbacks), handler)
    app.javaClass.getMethod("registerActivityLifecycleCallbacks", callbacks).invoke(app, proxy)
    return {
        tracker.active = false
        runCatching { app.javaClass.getMethod("unregisterActivityLifecycleCallbacks", callbacks).invoke(app, proxy) }
    }
}
