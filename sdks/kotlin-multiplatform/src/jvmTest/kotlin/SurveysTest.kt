import dev.pulso.shared.*
import java.io.File
import java.io.IOException
import kotlin.test.*
import kotlinx.serialization.json.*

private const val DELIVERED =
    """{"surveys":[
    {"id":"checkout","name":"Checkout","trigger":"checkout_completed","questions":[
      {"id":"nps","type":"nps","prompt":"Recommend us?","required":true,"lowLabel":"No","highLabel":"Yes"},
      {"id":"uses","type":"multiple","prompt":"What do you use?","required":false,"choices":["Charts","Alerts"]},
      {"id":"why","type":"text","prompt":"Anything else?","required":false}]},
    {"id":"anytime","name":"Anytime","trigger":null,"questions":[
      {"id":"stars","type":"rating","prompt":"Rate us","required":true}]}]}"""

/** Fake server: records every request body by route and answers with a status per route. */
private class FakeServer {
    val bodies = mutableMapOf<String, MutableList<JsonObject>>()
    var surveys = DELIVERED
    var status = 200
    var offline = false
    var state: String? = null

    fun count(route: String) = bodies[route]?.size ?: 0

    fun client() =
        Pulso(
            "https://example.invalid",
            "pk_surveys",
            "ios",
            state,
            { state = it },
            appVersion = "2.1.0",
        ) { url, body ->
            val route = url.substringAfter("/v1/").substringBefore("?")
            bodies.getOrPut(route) { mutableListOf() }.add(Json.parseToJsonElement(body).jsonObject)
            if (offline) throw IOException("offline")
            when (route) {
                "surveys" -> surveys
                "surveys/responses" -> if (status == 200) """{"accepted":true}""" else throw PulsoHttpException(status)
                "ingest" -> {
                    val count = Json.parseToJsonElement(body).jsonObject.getValue("events").jsonArray.size
                    """{"accepted":$count,"rejected":0}"""
                }
                else -> "{}"
            }
        }
}

private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

class SurveysTest {
    @Test
    fun fetchCachesGatesAndExcludes() {
        val server = FakeServer()
        val sdk = server.client()
        val surveys = sdk.surveys()
        assertEquals(listOf("checkout", "anytime"), surveys.map { it.id })
        assertEquals(
            listOf(PulsoSurveyQuestionType.NPS, PulsoSurveyQuestionType.MULTIPLE, PulsoSurveyQuestionType.TEXT),
            surveys[0].questions.map { it.type },
        )
        assertEquals(listOf("Charts", "Alerts"), surveys[0].questions[1].choices)
        assertEquals("No", surveys[0].questions[0].lowLabel)
        assertNull(surveys[1].trigger)
        val request = server.bodies.getValue("surveys")[0]
        assertEquals("ios", request.text("platform"))
        assertEquals("2.1.0", request.text("appVersion"))
        assertEquals(sdk.anonymousId, request.text("anonymousId"))
        assertFalse("userId" in request)
        assertFalse("context" in request)

        // Cached, then refreshed once stale and after identify.
        sdk.surveys()
        assertEquals(1, server.count("surveys"))
        sdk.expireSurveyCache()
        sdk.surveys()
        assertEquals(2, server.count("surveys"))
        sdk.identify("user-1")
        sdk.surveys()
        assertEquals("user-1", server.bodies.getValue("surveys").last().text("userId"))

        // A network error keeps the previous cache.
        server.offline = true
        sdk.expireSurveyCache()
        assertEquals(2, sdk.surveys().size)
        server.offline = false

        // Shown doesn't exclude; dismissed and completed do, across a restart.
        sdk.surveyShown("anytime")
        sdk.dismissSurvey("checkout")
        assertEquals(listOf("anytime"), sdk.surveys().map { it.id })
        assertTrue(sdk.completeSurvey("anytime", mapOf("stars" to 5)))
        sdk.close()
        assertEquals(emptyList(), sdk.surveys())
        val restarted = server.client()
        assertEquals(emptyList(), restarted.surveys())

        // Without consent: nothing, and no request.
        restarted.setConsent(false)
        val before = server.count("surveys")
        assertEquals(emptyList(), restarted.surveys())
        assertFalse(restarted.completeSurvey("anytime", mapOf("stars" to 5)))
        assertEquals(0, restarted.pendingSurveyResponses)
        assertEquals(before, server.count("surveys"))
        // Revoking consent resets the person, so a new one may see both surveys again.
        restarted.setConsent(true)
        assertEquals(listOf("checkout", "anytime"), restarted.surveys().map { it.id })
        restarted.close()
    }

    @Test
    fun triggersFireOnceWithConsent() {
        val server = FakeServer()
        val sdk = server.client()
        // No listener, no fetch.
        sdk.track("checkout_completed")
        sdk.flush()
        assertEquals(0, server.count("surveys"))

        val seen = mutableListOf<String>()
        val remove = sdk.onSurvey { seen.add(it.id) }
        // Without fresh surveys, the trigger waits for the next flush, which fetches them.
        sdk.track("checkout_completed")
        assertEquals(emptyList(), seen)
        assertEquals(0, server.count("surveys"))
        sdk.flush()
        assertEquals(listOf("checkout"), seen)
        // With fresh surveys it fires right after track, but only once.
        sdk.track("checkout_completed")
        sdk.track("anything")
        sdk.flush()
        assertEquals(listOf("checkout"), seen)
        assertEquals(1, server.count("surveys"))
        remove()
        sdk.close()

        // Without consent the listener never fires.
        val other = FakeServer().client()
        val blocked = mutableListOf<String>()
        other.onSurvey { blocked.add(it.id) }
        other.setConsent(false)
        other.track("checkout_completed")
        other.flush()
        assertEquals(emptyList(), blocked)
        other.close()
    }

    @Test
    fun nullTriggerNeverFires() {
        val server = FakeServer()
        server.surveys =
            """{"surveys":[{"id":"anytime","name":"Anytime","trigger":null,"questions":[
            {"id":"stars","type":"rating","prompt":"Rate us","required":true}]}]}"""
        val sdk = server.client()
        val seen = mutableListOf<String>()
        sdk.onSurvey { seen.add(it.id) }
        assertEquals(listOf("anytime"), sdk.surveys().map { it.id })
        sdk.track("anytime")
        sdk.track("checkout_completed")
        sdk.flush()
        assertEquals(emptyList(), seen)
        sdk.close()
    }

    @Test
    fun outboxPersistsRetriesAndDrops() {
        val server = FakeServer()
        server.offline = true
        val sdk = server.client()
        sdk.identify("user-1")
        assertFalse(sdk.completeSurvey("checkout", mapOf("nps" to 9, "uses" to listOf("Charts"), "why" to "Fast")))
        assertEquals(1, sdk.pendingSurveyResponses)
        sdk.close()

        // Restored after a restart, retried on 500, 429 and 408 with the same ID, then sent.
        server.offline = false
        val restored = server.client()
        assertEquals(1, restored.pendingSurveyResponses)
        for (status in listOf(500, 429, 408)) {
            server.status = status
            assertFalse(restored.flush())
            assertEquals(1, restored.pendingSurveyResponses, "retries $status")
        }
        server.status = 200
        assertTrue(restored.flush())
        assertEquals(0, restored.pendingSurveyResponses)
        val attempts = server.bodies.getValue("surveys/responses")
        assertEquals(4, attempts.size)
        assertEquals(1, attempts.map { it.text("id") }.toSet().size)
        val sent = attempts.last()
        assertEquals("checkout", sent.text("surveyId"))
        assertEquals("completed", sent.text("kind"))
        assertEquals("user-1", sent.text("userId"))
        assertEquals("ios", sent.text("platform"))
        assertEquals("2.1.0", sent.text("appVersion"))
        assertTrue("sessionId" in sent && "anonymousId" in sent)
        assertTrue(sent.getValue("ts").jsonPrimitive.long > 0)
        val answers = sent.getValue("answers").jsonObject
        assertEquals(9, answers.getValue("nps").jsonPrimitive.int)
        assertEquals(listOf("Charts"), answers.getValue("uses").jsonArray.map { it.jsonPrimitive.content })
        assertEquals("Fast", answers.text("why"))

        // Dropped on 422 and 404, without blocking the next outcome.
        for (status in listOf(422, 404)) {
            server.status = status
            restored.surveyShown("gone")
            assertEquals(0, restored.pendingSurveyResponses, "drops $status")
        }
        server.status = 200
        assertTrue(restored.dismissSurvey("checkout"))
        assertTrue(restored.surveyShown("anytime"))
        val all = server.bodies.getValue("surveys/responses")
        all.takeLast(2).forEach { assertFalse("answers" in it) }
        restored.surveys()
        restored.close()

        // Requests for the conformance check against the protocol schemas. Retries repeat an ID.
        System.getenv("PULSO_CAPTURE")?.let { path ->
            val capture = buildJsonObject {
                put("request", server.bodies.getValue("surveys").first())
                put("responses", JsonArray(all.distinctBy { it.text("id") }))
            }
            File("$path.surveys").writeText(capture.toString())
        }
    }

    @Test
    fun lenientDecoding() {
        val server = FakeServer()
        server.surveys =
            """{"surveys":["not a survey",
            {"id":"future","name":"Future","trigger":null,"questions":[{"id":"x","type":"slider","prompt":"?","required":true}]},
            {"id":"empty","name":"Empty","trigger":null,"questions":[{"id":"x","type":"slider","prompt":"?"}]},
            {"id":"mixed","name":"Mixed","trigger":"open","questions":[
              {"id":"slider","type":"slider","prompt":"New type","required":false},
              {"id":"stars","type":"rating","prompt":"Rate us","required":true},
              {"id":"pick","type":"single","prompt":"No choices","required":false}]},
            {"id":"ok","name":"OK","trigger":null,"extra":{"new":true},"questions":[{"id":"why","type":"text","prompt":"Why?","required":true}]}]}"""
        val sdk = server.client()
        val surveys = sdk.surveys()
        assertEquals(listOf("mixed", "ok"), surveys.map { it.id })
        assertEquals(listOf("stars"), surveys[0].questions.map { it.id })
        assertEquals("open", surveys[0].trigger)
        sdk.close()
    }
}
