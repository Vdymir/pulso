package dev.pulso.shared

import platform.Foundation.NSNotificationCenter
import platform.UIKit.UIApplicationDidEnterBackgroundNotification
import platform.UIKit.UIApplicationWillEnterForegroundNotification

/**
 * Record app lifecycle events automatically on iOS. Off by default. Call it once at launch, on the
 * client's worker: it sends `app_installed` or `app_updated` (from `appVersion` and `buildNumber`) and
 * `app_opened` now, then `app_backgrounded` and `app_opened` as the app leaves and returns to the
 * foreground, and runs [Pulso.background] for you. UIKit posts those notifications on the main thread,
 * so they are handed to [worker], which must run them on the client's worker. Screens are not captured
 * on iOS: call [Pulso.screen]. Everything follows analytics consent like [Pulso.track]. Returns a
 * function that stops it.
 */
fun Pulso.enableAutocapture(worker: (() -> Unit) -> Unit): () -> Unit {
    var active = true
    recordLaunch()
    val center = NSNotificationCenter.defaultCenter
    val observers =
        listOf(
            center.addObserverForName(UIApplicationDidEnterBackgroundNotification, null, null) { _ ->
                worker { if (active) appBackgrounded() }
            },
            center.addObserverForName(UIApplicationWillEnterForegroundNotification, null, null) { _ ->
                worker { if (active) appOpened() }
            },
        )
    return {
        observers.forEach { center.removeObserver(it) }
        worker { active = false }
    }
}
