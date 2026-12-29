package dev.pulso

import java.io.File
import java.util.concurrent.CountDownLatch
import kotlin.test.Test
import kotlin.test.assertEquals
import org.json.JSONArray
import org.json.JSONObject

/** Which requests get a `traceparent`: the cases that every SDK runs. */
class PropagationTest {
    private val api = "https://api.example.invalid"
    private val cases = JSONObject(File("../../protocol/fixtures/trace-propagation.json").readText())

    private fun JSONArray.objects() = (0 until length()).map(::getJSONObject)

    private fun JSONArray.strings() = (0 until length()).map(::getString)

    private fun client() = Pulso("pk_trace", "https://example.invalid", null, debug = true) { _, _ -> error("offline") }

    @Test
    fun sharedRequests() {
        for (case in cases.getJSONArray("requests").objects()) {
            val sdk = client()
            sdk.setTracePropagationTargets(case.getJSONArray("targets").strings())
            val opposite = "kotlin" in (case.optJSONArray("except")?.strings() ?: emptyList())
            val expected = case.getBoolean("send") != opposite
            val headers = sdk.startRequest("GET", case.getString("url")).headers
            assertEquals(if (expected) setOf("traceparent") else emptySet(), headers.keys, case.getString("id"))
            sdk.close()
        }
    }

    @Test
    fun sharedStates() {
        for (case in cases.getJSONArray("states").objects()) {
            val sdk = client()
            sdk.setTracePropagationTargets(listOf(api))
            sdk.configureConsent(case.getBoolean("analytics"), null, case.getBoolean("performance"))
            if (case.getBoolean("closed")) sdk.close()
            assertEquals(case.getBoolean("send"), sdk.startRequest("GET", api).headers.isNotEmpty(), case.getString("id"))
            sdk.close()
        }
    }

    @Test
    fun withdrawnConsentStopsTheHeaderAtOnce() {
        val sdk = client()
        val busy = CountDownLatch(1)
        sdk.setTracePropagationTargets(listOf(api))
        // The worker applies consent, and it may be waiting for the network.
        sdk.enqueue { busy.await() }
        sdk.configureConsent(performance = false)
        sdk.configureConsent(performance = true)
        assertEquals(emptyMap(), sdk.startRequest("GET", api).headers)
        busy.countDown()
        sdk.inspect().get()
        assertEquals(setOf("traceparent"), sdk.startRequest("GET", api).headers.keys)
        sdk.close()
    }

    @Test
    fun spansSayWhetherTheHeaderWent() {
        val sdk = client()
        sdk.startRequest("GET", api).end(200)
        sdk.setTracePropagationTargets(listOf(api))
        sdk.startRequest("GET", api).end(200)
        sdk.startRequest("GET", "https://other.invalid").end(200)
        val spans = sdk.inspect().get().getJSONArray("events").objects().filter { it.optString("name") == "http.request" }
        assertEquals(listOf(null, true, false), spans.map { it.opt("propagated") })
        sdk.close()
    }
}
