@file:OptIn(ExperimentalForeignApi::class, ExperimentalNativeApi::class, ExperimentalAtomicApi::class)

package dev.pulso.shared

import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.experimental.ExperimentalNativeApi
import kotlin.native.ref.WeakReference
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

/** Clients that passed a worker to [collectNativeCrashes], held weakly. */
private val metricKitRoutes = NativeCrashRouter()

// MetricKit calls this on a thread of its own, a few seconds after launch for the previous one.
private class MetricKitSubscriber : NSObject(), MXMetricManagerSubscriberProtocol {
    override fun didReceiveDiagnosticPayloads(payloads: List<*>) {
        metricKitRoutes.dispatch(metricKitCrashes(payloads))
    }
}

private val subscriber = AtomicReference<MetricKitSubscriber?>(null)

/** Subscribe once per process, even when several clients or workers call this at once. */
private fun subscribe(manager: MXMetricManager) {
    if (subscriber.load() != null) return
    val created = MetricKitSubscriber()
    if (subscriber.compareAndSet(null, created)) manager.addSubscriber(created)
}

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
 * Subscribe to MetricKit and forward the crash and hang diagnostics it already delivered. Reports
 * MetricKit delivers later in this process, usually a few seconds after launch, are not forwarded
 * until the next launch: pass a worker to forward them as they arrive. Call on the worker that owns
 * this client. Requires crash consent. Returns the number of reports forwarded now.
 */
fun Pulso.collectNativeCrashes(): Int {
    if (consent["crashes"] != true) return 0
    val manager = MXMetricManager.sharedManager
    subscribe(manager)
    return captureNativeCrashes(metricKitCrashes(manager.pastDiagnosticPayloads))
}

/**
 * Subscribe to MetricKit, forward the crash and hang diagnostics it already delivered, and forward
 * later deliveries as they arrive. MetricKit delivers them on a thread of its own, so they are handed
 * to [worker], which must run them on the client's worker, like `enableAutocapture`. Call on that
 * worker. Requires crash consent, checked again for each delivery. Each report is forwarded once, even
 * when MetricKit returns it again at a later launch. The client is held weakly and released on
 * [Pulso.close]. Returns the number of reports already waiting, forwarded now.
 */
fun Pulso.collectNativeCrashes(worker: (() -> Unit) -> Unit): Int {
    if (consent["crashes"] != true) return 0
    val manager = MXMetricManager.sharedManager
    val ref = WeakReference(this)
    onClose("metrickit", metricKitRoutes.register(this, { ref.value }, worker))
    subscribe(manager)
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
