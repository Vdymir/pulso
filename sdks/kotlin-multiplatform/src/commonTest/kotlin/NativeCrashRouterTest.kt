package dev.pulso.shared

import kotlin.test.*

class NativeCrashRouterTest {
    private fun client() = Pulso("https://example.invalid", "pk_demo", "ios", null, {}) { _, _ -> "{}" }

    /** A worker that holds work until the test runs it, like a serial queue that has not drained yet. */
    private class Queue {
        val work = mutableListOf<() -> Unit>()
        val worker: (() -> Unit) -> Unit = { work += it }

        fun drain() {
            val ready = work.toList()
            work.clear()
            ready.forEach { it() }
        }
    }

    private val crash = NativeCrash("MetricKitCrash", 1_700_000_000_000, message = "EXC_BAD_ACCESS (SIGSEGV)")
    private val hang = NativeCrash("AppHang", 1_700_000_000_000, message = "App hang for 2500 ms", fatal = false)

    @Test
    fun capturesDeliveriesOnTheClientsWorker() {
        val router = NativeCrashRouter()
        val sdk = client()
        val queue = Queue()
        router.register(sdk, { sdk }, queue.worker)
        router.dispatch(listOf(crash, hang))
        // Nothing touches the client until its worker runs the delivery.
        assertEquals(0, sdk.pending)
        assertEquals(1, queue.work.size)
        queue.drain()
        assertEquals(2, sdk.pending)
    }

    @Test
    fun reachesEveryRegisteredClient() {
        val router = NativeCrashRouter()
        val first = client()
        val second = client()
        val firstQueue = Queue()
        val secondQueue = Queue()
        router.register(first, { first }, firstQueue.worker)
        router.register(second, { second }, secondQueue.worker)
        router.dispatch(listOf(crash))
        firstQueue.drain()
        secondQueue.drain()
        assertEquals(1, first.pending)
        assertEquals(1, second.pending)
    }

    @Test
    fun registeringAgainReplacesTheRoute() {
        val router = NativeCrashRouter()
        val sdk = client()
        val old = Queue()
        val new = Queue()
        router.register(sdk, { sdk }, old.worker)
        router.register(sdk, { sdk }, new.worker)
        assertEquals(1, router.size)
        router.dispatch(listOf(crash))
        assertTrue(old.work.isEmpty())
        new.drain()
        assertEquals(1, sdk.pending)
    }

    @Test
    fun forwardsEachReportOnce() {
        val router = NativeCrashRouter()
        val sdk = client()
        // Reports already waiting at launch were forwarded, then MetricKit delivers the same payload.
        assertEquals(1, sdk.captureNativeCrashes(listOf(crash)))
        router.register(sdk, { sdk }, { it() })
        router.dispatch(listOf(crash))
        assertEquals(1, sdk.pending)
        val newer = crash.copy(ts = crash.ts + 1)
        router.dispatch(listOf(newer))
        assertEquals(2, sdk.pending)
    }

    @Test
    fun closingReleasesTheClient() {
        val router = NativeCrashRouter()
        val sdk = client()
        val queue = Queue()
        sdk.onClose("metrickit", router.register(sdk, { sdk }, queue.worker))
        sdk.onClose("metrickit", router.register(sdk, { sdk }, queue.worker))
        assertEquals(1, router.size)
        router.dispatch(listOf(crash))
        sdk.close()
        assertEquals(0, router.size)
        // A delivery queued before close finds the client closed on its worker.
        queue.drain()
        assertEquals(0, sdk.pending)
        router.dispatch(listOf(crash))
        assertTrue(queue.work.isEmpty())
    }

    @Test
    fun registeringAClosedClientKeepsNothing() {
        val router = NativeCrashRouter()
        val sdk = client()
        sdk.close()
        sdk.onClose("metrickit", router.register(sdk, { sdk }, { it() }))
        assertEquals(0, router.size)
    }

    @Test
    fun needsCrashConsentAtDelivery() {
        val router = NativeCrashRouter()
        val sdk = client()
        val queue = Queue()
        router.register(sdk, { sdk }, queue.worker)
        router.dispatch(listOf(crash))
        sdk.configureConsent(crashes = false)
        queue.drain()
        assertEquals(0, sdk.pending)
    }

    @Test
    fun dropsCollectedClients() {
        val router = NativeCrashRouter()
        val sdk = client()
        var alive: Pulso? = client()
        val queue = Queue()
        router.register(sdk, { sdk }, queue.worker)
        router.register(alive!!, { alive }, queue.worker)
        alive = null
        router.dispatch(listOf(crash))
        assertEquals(1, router.size)
        assertEquals(1, queue.work.size)
    }

    @Test
    fun aFailingWorkerDoesNotBlockOthers() {
        val router = NativeCrashRouter()
        val broken = client()
        val sdk = client()
        router.register(broken, { broken }, { error("queue is gone") })
        router.register(sdk, { sdk }, { it() })
        router.dispatch(listOf(crash))
        assertEquals(1, sdk.pending)
    }

    @Test
    fun ignoresEmptyDeliveries() {
        val router = NativeCrashRouter()
        val sdk = client()
        val queue = Queue()
        router.register(sdk, { sdk }, queue.worker)
        router.dispatch(emptyList())
        assertTrue(queue.work.isEmpty())
    }
}
