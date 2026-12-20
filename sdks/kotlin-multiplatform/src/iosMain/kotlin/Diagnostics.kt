@file:OptIn(ExperimentalForeignApi::class, ExperimentalNativeApi::class)

package dev.pulso.shared

import kotlin.experimental.ExperimentalNativeApi
import kotlinx.cinterop.ExperimentalForeignApi
import platform.Foundation.NSString
import platform.Foundation.NSUTF8StringEncoding
import platform.Foundation.create
import platform.Foundation.timeIntervalSince1970
import platform.MetricKit.MXCrashDiagnostic
import platform.Foundation.NSUnitDuration
import platform.MetricKit.MXDiagnosticPayload
import platform.MetricKit.MXHangDiagnostic
import platform.MetricKit.MXMetricManager
import platform.MetricKit.MXMetricManagerSubscriberProtocol
import platform.darwin.NSObject

private class MetricKitSubscriber : NSObject(), MXMetricManagerSubscriberProtocol {
    override fun didReceiveDiagnosticPayloads(payloads: List<*>) {}
}

private var subscriber: MetricKitSubscriber? = null

private fun json(data: platform.Foundation.NSData) = NSString.create(data, NSUTF8StringEncoding)?.toString()

internal fun metricKitCrashes(payloads: List<*>): List<NativeCrash> =
    payloads.filterIsInstance<MXDiagnosticPayload>().flatMap { payload ->
        val ts = (payload.timeStampEnd.timeIntervalSince1970 * 1000).toLong()
        val crashes =
            payload.crashDiagnostics.orEmpty().filterIsInstance<MXCrashDiagnostic>().map { crash ->
                NativeCrash(
                    "MetricKitCrash",
                    ts,
                    json(crash.callStackTree.JSONRepresentation())?.let { NativeFormat.appleFrames(it) },
                    crash.applicationVersion,
                    NativeFormat.appleCrashMessage(
                        crash.exceptionType?.intValue,
                        crash.signal?.intValue,
                        crash.exceptionReason?.composedMessage,
                    ),
                    build = crash.metaData.applicationBuildVersion,
                )
            }
        // Hangs did not end the process, so they are not fatal.
        val hangs =
            payload.hangDiagnostics.orEmpty().filterIsInstance<MXHangDiagnostic>().map { hang ->
                val seconds = hang.hangDuration.measurementByConvertingToUnit(NSUnitDuration.seconds).doubleValue
                NativeCrash(
                    "AppHang",
                    ts,
                    json(hang.callStackTree.JSONRepresentation())?.let { NativeFormat.appleFrames(it) },
                    hang.applicationVersion,
                    "App hang for ${(seconds * 1000).toLong()} ms",
                    fatal = false,
                    build = hang.metaData.applicationBuildVersion,
                )
            }
        crashes + hangs
    }

/**
 * Subscribe to MetricKit and forward crash and hang diagnostics delivered since the previous launch.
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
