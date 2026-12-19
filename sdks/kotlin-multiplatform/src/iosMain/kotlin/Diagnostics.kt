@file:OptIn(ExperimentalForeignApi::class, ExperimentalNativeApi::class)

package dev.pulso.shared

import kotlin.experimental.ExperimentalNativeApi
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSString
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.create
import platform.Foundation.timeIntervalSince1970
import platform.MetricKit.MXCrashDiagnostic
import platform.MetricKit.MXDiagnosticPayload
import platform.MetricKit.MXMetricManager
import platform.MetricKit.MXMetricManagerSubscriberProtocol
import platform.darwin.NSObject

private class MetricKitSubscriber : NSObject(), MXMetricManagerSubscriberProtocol {
    override fun didReceiveDiagnosticPayloads(payloads: List<*>) {}
}

private var subscriber: MetricKitSubscriber? = null

internal fun metricKitCrashes(payloads: List<*>): List<NativeCrash> =
    payloads.filterIsInstance<MXDiagnosticPayload>().flatMap { payload ->
        val ts = (payload.timeStampEnd.timeIntervalSince1970 * 1000).toLong()
        payload.crashDiagnostics.orEmpty().filterIsInstance<MXCrashDiagnostic>().map { crash ->
            val json = crash.callStackTree.JSONRepresentation()
            val stack = NSString.create(json, NSUTF8StringEncoding)?.toString()?.take(10000)
            NativeCrash("MetricKitCrash", ts, stack, crash.applicationVersion)
        }
    }

/**
 * Subscribe to MetricKit and forward crash diagnostics delivered since the previous launch.
 * Call on the worker that owns this client.
 */
fun Pulso.collectNativeCrashes(): Int {
    if (consent["crashes"] != true) return 0
    val manager = MXMetricManager.sharedManager
    if (subscriber == null) subscriber = MetricKitSubscriber().also { manager.addSubscriber(it) }
    return captureNativeCrashes(metricKitCrashes(manager.pastDiagnosticPayloads))
}

/** Record unhandled Kotlin exceptions as fatal errors, then run the previous hook. */
fun Pulso.installCrashHandler(): () -> Unit {
    var previous: ReportUnhandledExceptionHook? = null
    previous =
        setUnhandledExceptionHook { error ->
            runCatching { captureFatal(error) }
            previous?.invoke(error)
        }
    handlesFatal = true
    return {
        setUnhandledExceptionHook(previous)
        handlesFatal = false
    }
}
