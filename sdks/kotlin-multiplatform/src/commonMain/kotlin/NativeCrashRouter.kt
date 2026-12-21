@file:OptIn(ExperimentalAtomicApi::class)

package dev.pulso.shared

import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * Hands crash reports that the operating system delivers on its own thread, such as MetricKit's, to
 * every client that asked for them. Each client is confined to one worker, so its reports are
 * captured inside that client's [worker]. [register] and [dispatch] may run on any thread.
 */
internal class NativeCrashRouter {
    /** [client] may be a weak reference: a client that was collected is dropped on the next delivery. */
    private class Route(val client: () -> Pulso?, val worker: (() -> Unit) -> Unit)

    private val routes = AtomicReference(emptyList<Route>())

    val size
        get() = routes.load().size

    private fun update(change: (List<Route>) -> List<Route>) {
        while (true) {
            val current = routes.load()
            if (routes.compareAndSet(current, change(current))) return
        }
    }

    /**
     * Send later deliveries to [owner], resolved through [client], inside [worker]. Replaces an earlier
     * route of the same client and drops routes of collected clients. Returns a function that removes it.
     */
    fun register(owner: Pulso, client: () -> Pulso?, worker: (() -> Unit) -> Unit): () -> Unit {
        val route = Route(client, worker)
        update { list -> list.filter { it.client().let { c -> c != null && c !== owner } } + route }
        return { update { list -> list.filter { it !== route } } }
    }

    /** Hand [reports] to each registered client's worker, which captures those it has not seen yet. */
    fun dispatch(reports: List<NativeCrash>) {
        if (reports.isEmpty()) return
        val collected = mutableListOf<Route>()
        for (route in routes.load()) {
            if (route.client() == null) {
                collected += route
                continue
            }
            // A worker that rejects the work must not keep the other clients from their reports.
            runCatching {
                route.worker {
                    // The client is checked again on its own worker; a closed one or one without crash
                    // consent captures nothing.
                    runCatching { route.client()?.captureNativeCrashes(reports) }
                }
            }
        }
        if (collected.isNotEmpty()) update { list -> list.filter { it !in collected } }
    }
}
