package dev.pulso

import java.io.File
import java.io.IOException
import java.net.URL
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.*
import org.json.JSONArray
import org.json.JSONObject

private const val DELIVERED =
    """{"surveys":[
    {"id":"checkout","name":"Checkout","trigger":"checkout_completed","questions":[
      {"id":"nps","type":"nps","prompt":"Recommend us?","required":true,"lowLabel":"No","highLabel":"Yes"},
      {"id":"uses","type":"multiple","prompt":"What do you use?","required":false,"choices":["Charts","Alerts"]},
      {"id":"why","type":"text","prompt":"Anything else?","required":false}]},
    {"id":"anytime","name":"Anytime","trigger":null,"questions":[
      {"id":"stars","type":"rating","prompt":"Rate us","required":true}]}]}"""

/** Fake server: records every request body by path and answers with a status per path. */
private class FakeServer {
    val bodies: MutableMap<String, MutableList<JSONObject>> = Collections.synchronizedMap(mutableMapOf())
    @Volatile var surveys = DELIVERED
    @Volatile var status = 200
    @Volatile var offline = false

    fun count(path: String) = bodies[path]?.size ?: 0

    val send: Sender = { url: URL, body: String ->
        bodies.getOrPut(url.path) { CopyOnWriteArrayList() }.add(JSONObject(body))
        if (offline) throw IOException("offline")
        when (url.path) {
            "/v1/surveys" -> surveys
            "/v1/surveys/responses" -> if (status == 200) """{"accepted":true}""" else throw PulsoHttpException(status)
            "/v1/ingest" -> {
                val count = JSONObject(body).getJSONArray("events").length()
                """{"accepted":$count,"rejected":0}"""
            }
            else -> "{}"
        }
    }
}

class SurveysTest {
    private fun client(server: FakeServer, dir: File) =
        Pulso("pk_surveys", "https://example.invalid", dir, "android", "2.1.0", server.send)

    /** Lets the worker run the triggers queued behind earlier tasks. */
    private fun settle(sdk: Pulso) {
        repeat(3) { sdk.pendingSurveyResponses().get() }
    }

    @Test
    fun fetchCachesGatesAndExcludes() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val server = FakeServer()
        val sdk = client(server, dir)
        val surveys = sdk.surveys().get()
        assertEquals(listOf("checkout", "anytime"), surveys.map { it.id })
        assertEquals(
            listOf(PulsoSurveyQuestionType.NPS, PulsoSurveyQuestionType.MULTIPLE, PulsoSurveyQuestionType.TEXT),
            surveys[0].questions.map { it.type },
        )
        assertEquals(listOf("Charts", "Alerts"), surveys[0].questions[1].choices)
        assertEquals("No", surveys[0].questions[0].lowLabel)
        assertNull(surveys[1].trigger)
        val request = server.bodies.getValue("/v1/surveys")[0]
        assertEquals("android", request.getString("platform"))
        assertEquals("2.1.0", request.getString("appVersion"))
        assertEquals(sdk.anonymousId().get(), request.getString("anonymousId"))
        assertFalse(request.has("userId"))
        assertFalse(request.has("context"))

        // Cached, then refreshed once stale and after identify.
        sdk.surveys().get()
        assertEquals(1, server.count("/v1/surveys"))
        sdk.expireSurveyCache()
        sdk.surveys().get()
        assertEquals(2, server.count("/v1/surveys"))
        sdk.identify("user-1")
        sdk.surveys().get()
        assertEquals("user-1", server.bodies.getValue("/v1/surveys").last().getString("userId"))

        // A network error keeps the previous cache.
        server.offline = true
        sdk.expireSurveyCache()
        assertEquals(2, sdk.surveys().get().size)
        server.offline = false

        // Shown doesn't exclude; dismissed and completed do, across a restart.
        sdk.surveyShown("anytime").get()
        sdk.dismissSurvey("checkout").get()
        assertEquals(listOf("anytime"), sdk.surveys().get().map { it.id })
        assertTrue(sdk.completeSurvey("anytime", mapOf("stars" to 5)).get())
        sdk.close()
        assertEquals(emptyList(), sdk.surveys().get())
        val restarted = client(server, dir)
        assertEquals(emptyList(), restarted.surveys().get())

        // Without consent: nothing, and no request.
        restarted.setConsent(false)
        val before = server.count("/v1/surveys")
        assertEquals(emptyList(), restarted.surveys().get())
        assertFalse(restarted.completeSurvey("anytime", mapOf("stars" to 5)).get())
        assertEquals(0, restarted.pendingSurveyResponses().get())
        assertEquals(before, server.count("/v1/surveys"))
        // Revoking consent resets the person, so a new one may see both surveys again.
        restarted.setConsent(true)
        assertEquals(listOf("checkout", "anytime"), restarted.surveys().get().map { it.id })
        restarted.close()
        dir.deleteRecursively()
    }

    @Test
    fun triggersFireOnceWithConsent() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val server = FakeServer()
        val sdk = client(server, dir)
        // No listener, no fetch.
        sdk.track("checkout_completed")
        settle(sdk)
        assertEquals(0, server.count("/v1/surveys"))

        val seen = CopyOnWriteArrayList<String>()
        val remove = sdk.onSurvey { seen.add(it.id) }
        sdk.track("checkout_completed")
        settle(sdk)
        sdk.track("checkout_completed")
        sdk.track("anything")
        settle(sdk)
        assertEquals(listOf("checkout"), seen)
        assertEquals(1, server.count("/v1/surveys"))
        remove()
        sdk.close()

        // Without consent the listener never fires.
        val other = client(server, Files.createTempDirectory("pulso").toFile())
        val blocked = CopyOnWriteArrayList<String>()
        other.onSurvey { blocked.add(it.id) }
        other.setConsent(false)
        other.track("checkout_completed")
        settle(other)
        assertEquals(emptyList(), blocked)
        other.close()
        dir.deleteRecursively()
    }

    @Test
    fun nullTriggerNeverFires() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val server = FakeServer()
        server.surveys =
            """{"surveys":[{"id":"anytime","name":"Anytime","trigger":null,"questions":[
            {"id":"stars","type":"rating","prompt":"Rate us","required":true}]}]}"""
        val sdk = client(server, dir)
        val seen = CopyOnWriteArrayList<String>()
        sdk.onSurvey { seen.add(it.id) }
        sdk.track("anytime")
        sdk.track("checkout_completed")
        settle(sdk)
        assertEquals(emptyList(), seen)
        assertEquals(listOf("anytime"), sdk.surveys().get().map { it.id })
        sdk.close()
        dir.deleteRecursively()
    }

    @Test
    fun outboxPersistsRetriesAndDrops() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val server = FakeServer()
        server.offline = true
        val sdk = client(server, dir)
        sdk.identify("user-1")
        assertFalse(
            sdk.completeSurvey("checkout", mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Fast")).get()
        )
        assertEquals(1, sdk.pendingSurveyResponses().get())
        sdk.close()

        // Restored after a restart, retried on 500, 429 and 408 with the same ID, then sent.
        server.offline = false
        val restored = client(server, dir)
        assertEquals(1, restored.pendingSurveyResponses().get())
        for (status in listOf(500, 429, 408)) {
            server.status = status
            assertFalse(restored.flush().get())
            assertEquals(1, restored.pendingSurveyResponses().get(), "retries $status")
        }
        server.status = 200
        assertTrue(restored.flush().get())
        assertEquals(0, restored.pendingSurveyResponses().get())
        val attempts = server.bodies.getValue("/v1/surveys/responses")
        assertEquals(4, attempts.size)
        assertEquals(1, attempts.map { it.getString("id") }.toSet().size)
        val sent = attempts.last()
        assertEquals("checkout", sent.getString("surveyId"))
        assertEquals("completed", sent.getString("kind"))
        assertEquals("user-1", sent.getString("userId"))
        assertEquals("android", sent.getString("platform"))
        assertEquals("2.1.0", sent.getString("appVersion"))
        assertTrue(sent.has("sessionId") && sent.has("anonymousId"))
        assertTrue(sent.getLong("ts") > 0)
        val answers = sent.getJSONObject("answers")
        assertEquals(9, answers.getInt("nps"))
        assertEquals(listOf<Any>("Charts"), answers.getJSONArray("uses").toList())
        assertEquals("Fast", answers.getString("why"))

        // Dropped on 422 and 404, without blocking the next outcome.
        for (status in listOf(422, 404)) {
            server.status = status
            restored.surveyShown("gone").get()
            assertEquals(0, restored.pendingSurveyResponses().get(), "drops $status")
        }
        server.status = 200
        assertTrue(restored.dismissSurvey("checkout").get())
        assertTrue(restored.surveyShown("anytime").get())
        val all = server.bodies.getValue("/v1/surveys/responses")
        all.takeLast(2).forEach { assertFalse(it.has("answers")) }
        restored.surveys().get()
        restored.close()

        // Requests for the conformance check against the protocol schemas. Retries repeat an ID.
        System.getenv("PULSO_CAPTURE")?.let { path ->
            val unique = all.distinctBy { it.getString("id") }
            File("$path.surveys")
                .writeText(
                    JSONObject()
                        .put("request", server.bodies.getValue("/v1/surveys").first())
                        .put("responses", JSONArray(unique))
                        .toString()
                )
        }
        dir.deleteRecursively()
    }

    @Test
    fun lenientDecoding() {
        val unknownOptional =
            JSONObject(
                """{"id":"a","name":"A","trigger":"open","questions":[
                {"id":"slider","type":"slider","prompt":"New type","required":false},
                {"id":"stars","type":"rating","prompt":"Rate us","required":true},
                {"id":"pick","type":"single","prompt":"No choices","required":false}]}"""
            )
        val survey = assertNotNull(parseSurvey(unknownOptional))
        assertEquals(listOf("stars"), survey.questions.map { it.id })
        assertEquals("open", survey.trigger)
        val unknownRequired =
            JSONObject(
                """{"id":"b","name":"B","questions":[
                {"id":"slider","type":"slider","prompt":"New type","required":true},
                {"id":"stars","type":"rating","prompt":"Rate us","required":true}]}"""
            )
        assertNull(parseSurvey(unknownRequired))
        assertNull(parseSurvey(JSONObject("""{"id":"c","name":"C","questions":[{"id":"x","type":"slider","prompt":"?"}]}""")))
        assertNull(parseSurvey(JSONObject("""{"id":"d"}""")))

        val dir = Files.createTempDirectory("pulso").toFile()
        val server = FakeServer()
        server.surveys =
            """{"surveys":["not a survey",
            {"id":"future","name":"Future","trigger":null,"questions":[{"id":"x","type":"slider","prompt":"?","required":true}]},
            {"id":"ok","name":"OK","trigger":null,"extra":{"new":true},"questions":[{"id":"why","type":"text","prompt":"Why?","required":true}]}]}"""
        val sdk = client(server, dir)
        assertEquals(listOf("ok"), sdk.surveys().get().map { it.id })
        sdk.close()
        dir.deleteRecursively()
    }
}
