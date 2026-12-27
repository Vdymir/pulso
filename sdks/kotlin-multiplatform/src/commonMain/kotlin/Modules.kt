package dev.pulso.shared

import kotlinx.serialization.json.*

/** A part of Pulso. A client with only some of them records and requests nothing for the others. */
enum class PulsoModule {
    /** Exceptions, messages, breadcrumbs and native crashes. */
    ERRORS,
    /** Events, screens, sessions and purchases. */
    ANALYTICS,
    /** Startup, screens, requests and spans. It also needs analytics consent. */
    PERFORMANCE,
    FLAGS,
    /** Messages from people. Surveys also need [ANALYTICS]. */
    FEEDBACK,
    /** When sessions start and end, for crash-free rates in an app without [ANALYTICS], which has them already. */
    SESSIONS,
}

/** What the app's modules and the person's consent allow, decided in one place. */
internal class Access(private val modules: Set<PulsoModule>) {
    // What the person granted, kept as given: a module that the app adds later finds the right answer.
    var grantedAnalytics = true
    var grantedCrashes = true
    var grantedPerformance = true

    /** Whether anything in the app depends on analytics consent. */
    private val asksForAnalytics =
        modules.any { it == PulsoModule.ANALYTICS || it == PulsoModule.PERFORMANCE || it == PulsoModule.SESSIONS }

    val analytics
        get() = grantedAnalytics && asksForAnalytics

    val crashes
        get() = grantedCrashes && PulsoModule.ERRORS in modules

    val performance
        get() = grantedPerformance && PulsoModule.PERFORMANCE in modules

    /** What is sent may say who it is about: analytics consent, or an app with no analytics to consent to. */
    val identity
        get() = analytics || !asksForAnalytics

    val flags
        get() = identity && PulsoModule.FLAGS in modules

    val feedback
        get() = identity && PulsoModule.FEEDBACK in modules

    val surveys
        get() = analytics && PulsoModule.ANALYTICS in modules && PulsoModule.FEEDBACK in modules

    fun allows(kind: String) =
        when (kind) {
            "error" -> crashes
            "perf" -> analytics && performance
            "session_start",
            "session_end",
            "identify" -> analytics
            else -> analytics && PulsoModule.ANALYTICS in modules
        }

    fun grant(analytics: Boolean?, crashes: Boolean?, performance: Boolean?) {
        analytics?.let { grantedAnalytics = it }
        crashes?.let { grantedCrashes = it }
        performance?.let { grantedPerformance = it }
    }
}

/** Applies new consent and drops what it no longer allows. */
internal fun Pulso.applyConsent(analytics: Boolean?, crashes: Boolean?, performance: Boolean?) {
    access.grant(analytics, crashes, performance)
    events.removeAll { !access.allows(it.getValue("kind").jsonPrimitive.content) }
    history.clear()
    crumbs.clear()
    if (!access.identity) {
        events.removeAll { "sessionId" in it }
        outbox.clear()
        surveyOutbox.clear()
        reset()
    } else {
        save()
        notifyChanges()
    }
}
