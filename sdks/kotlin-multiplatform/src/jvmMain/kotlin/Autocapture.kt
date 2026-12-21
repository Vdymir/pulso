package dev.pulso.shared

import java.lang.reflect.InvocationHandler
import java.lang.reflect.Proxy

/**
 * Record screens and app lifecycle events automatically on Android. Off by default. Call it once in
 * Application.onCreate, on the client's worker, with the android.app.Application. Android delivers
 * activity callbacks on the main thread, so they are handed to [worker], which must run them on the
 * client's worker. [screens] sends a `screen` event named after the activity's simple class name when it
 * resumes. [lifecycle] sends `app_installed` or `app_updated` (from `appVersion` and `buildNumber`) and
 * `app_opened` when the first activity starts, then `app_backgrounded` and `app_opened` as the app
 * leaves and returns to the foreground, and runs [Pulso.background] for you. Everything follows
 * analytics consent like [Pulso.track]. Elsewhere it does nothing. Returns a function that stops it.
 */
fun Pulso.enableAutocapture(
    application: Any,
    worker: (() -> Unit) -> Unit,
    screens: Boolean = true,
    lifecycle: Boolean = true,
): () -> Unit =
    runCatching {
            val callbacks = Class.forName("android.app.Application\$ActivityLifecycleCallbacks")
            enableAutocapture(application, callbacks, worker, screens, lifecycle)
        }
        .getOrDefault {}

internal fun Pulso.enableAutocapture(
    application: Any,
    callbacks: Class<*>,
    worker: (() -> Unit) -> Unit,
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
                        "onActivityStarted" -> worker { tracker.started() }
                        "onActivityStopped" -> changing(activity).let { worker { tracker.stopped(it) } }
                        "onActivityResumed" -> activity?.javaClass?.simpleName?.let { worker { tracker.resumed(it) } }
                    }
                }
                null
            }
        }
    }
    val proxy = Proxy.newProxyInstance(callbacks.classLoader, arrayOf(callbacks), handler)
    app.javaClass.getMethod("registerActivityLifecycleCallbacks", callbacks).invoke(app, proxy)
    return {
        runCatching { app.javaClass.getMethod("unregisterActivityLifecycleCallbacks", callbacks).invoke(app, proxy) }
        worker { tracker.active = false }
    }
}
