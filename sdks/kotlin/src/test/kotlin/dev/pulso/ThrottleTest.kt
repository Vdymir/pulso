package dev.pulso

import java.io.File
import java.net.URL
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.*
import org.json.JSONObject

private val QUEUED = listOf("/v1/ingest", "/v1/feedback", "/v1/surveys/responses")

/** Fake server that throttles the queued uploads while [status] is not 200. */
private class ThrottlingServer(private val retryAfter: Long?, @Volatile var status: Int = 429) {
    val bodies: MutableMap<String, MutableList<JSONObject>> = Collections.synchronizedMap(mutableMapOf())

    fun count(path: String) = bodies[path]?.size ?: 0

    fun queued() = QUEUED.sumOf { count(it) }

    fun ids(path: String) =
        bodies.getValue(path).map { body ->
            val events = body.optJSONArray("events") ?: return@map listOf(body.getString("id"))
            (0 until events.length()).map { events.getJSONObject(it).getString("id") }
        }

    val send: Sender = { url: URL, text: String ->
        val body = JSONObject(text)
        bodies.getOrPut(url.path) { CopyOnWriteArrayList() }.add(body)
        when (url.path) {
            "/v1/flags" -> """{"flags":{}}"""
            "/v1/surveys" -> """{"surveys":[]}"""
            else -> {
                if (status != 200) throw PulsoHttpException(status, retryAfter)
                when (url.path) {
                    "/v1/ingest" -> {
                        val count = body.getJSONArray("events").length()
                        """{"accepted":$count,"rejected":0}"""
                    }
                    "/v1/surveys/responses" -> """{"accepted":true}"""
                    else -> JSONObject().put("id", body.getString("id")).toString()
                }
            }
        }
    }
}

class ThrottleTest {
    private fun client(server: ThrottlingServer, dir: File = Files.createTempDirectory("pulso").toFile()) =
        Pulso("pk_throttle", "https://example.invalid", dir, "android", "2.1.0", server.send)

    @Test
    fun pausesTheThreeQueuesAndResumesWithTheSameIds() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val server = ThrottlingServer(60)
        val sdk = client(server, dir)
        sdk.track("first")
        assertFalse(sdk.flush().get())
        assertEquals(1, server.queued())

        // Enough events to reach the size trigger, then every other way to send.
        repeat(60) { sdk.track("more") }
        assertFalse(sdk.flush().get())
        assertFalse(sdk.feedback("hello").get())
        assertFalse(sdk.completeSurvey("s1", emptyMap()).get())
        sdk.captureNativeCrash("Crash", 1_700_000_000_000)
        sdk.background()
        assertFalse(sdk.flush().get())
        assertEquals(1, server.queued())
        assertEquals(1, sdk.pendingFeedback().get())
        assertEquals(1, sdk.pendingSurveyResponses().get())
        assertTrue(File(dir, "pulso-pk_throttle.json").readText().contains("native"))

        // Flags and survey fetches are not limited.
        assertTrue(sdk.refreshFlags().get())
        sdk.surveys().get()
        assertEquals(1, server.count("/v1/flags"))
        assertEquals(1, server.count("/v1/surveys"))

        sdk.elapsePause(30.0)
        assertFalse(sdk.flush().get())
        assertEquals(1, server.queued())

        server.status = 200
        sdk.elapsePause(31.0)
        assertTrue(sdk.flush().get())
        val batches = server.ids("/v1/ingest")
        assertEquals(batches[0], batches[1].take(batches[0].size))
        val all = batches.drop(1).flatten()
        assertEquals(all.size, all.toSet().size)
        assertEquals(1, server.count("/v1/feedback"))
        assertEquals(1, server.count("/v1/surveys/responses"))
        sdk.close()
    }

    @Test
    fun feedbackAndSurveyOutcomesStartThePause() {
        for (path in listOf("/v1/feedback", "/v1/surveys/responses")) {
            val server = ThrottlingServer(60, 503)
            val sdk = client(server)
            if (path == "/v1/feedback") assertFalse(sdk.feedback("hello").get())
            else assertFalse(sdk.completeSurvey("s1", emptyMap()).get())
            sdk.track("event")
            assertFalse(sdk.flush().get())
            assertEquals(1, server.queued())
            server.status = 200
            sdk.elapsePause(60.0)
            assertTrue(sdk.flush().get())
            assertEquals(server.ids(path)[0], server.ids(path)[1])
            assertEquals(3, server.queued())
            sdk.close()
        }
    }

    @Test
    fun ignoresMissingAndInvalidValues() {
        for ((value, status) in listOf(null to 429, 0L to 429, -5L to 429, 60L to 500)) {
            val server = ThrottlingServer(value, status)
            val sdk = client(server)
            sdk.track("event")
            assertFalse(sdk.flush().get())
            assertFalse(sdk.flush().get())
            assertEquals(2, server.queued(), "$value $status")
            sdk.close()
        }
        assertEquals(30L, retryAfterSeconds(" 30 "))
        for (header in listOf(null, "", "-5", "+5", "1.5", "soon", "60, 60", "Wed, 21 Oct 2015 07:28:00 GMT")) {
            assertNull(retryAfterSeconds(header), "$header")
        }
    }

    @Test
    fun waitsOneHourAtMost() {
        for (value in listOf(86_400L, retryAfterSeconds("9".repeat(40)))) {
            val server = ThrottlingServer(value)
            val sdk = client(server)
            sdk.track("event")
            assertFalse(sdk.flush().get())
            sdk.elapsePause(3570.0)
            assertFalse(sdk.flush().get())
            assertEquals(1, server.queued())
            sdk.elapsePause(31.0)
            assertFalse(sdk.flush().get())
            assertEquals(2, server.queued())
            sdk.close()
        }
    }

    @Test
    fun keepsTheExceptionConstructorForExistingSenders() {
        val old = PulsoHttpException::class.java.getConstructor(Int::class.javaPrimitiveType)
        assertNull(old.newInstance(503).retryAfter)
    }
}
