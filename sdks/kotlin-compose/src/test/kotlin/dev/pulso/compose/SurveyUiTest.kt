package dev.pulso.compose

import dev.pulso.Pulso
import dev.pulso.PulsoSurvey
import dev.pulso.PulsoSurveyQuestion
import dev.pulso.PulsoSurveyQuestionType
import java.net.URL
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.json.JSONObject

private val SURVEY =
    PulsoSurvey(
        id = "checkout",
        name = "Checkout",
        trigger = "checkout_completed",
        questions =
            listOf(
                PulsoSurveyQuestion("stars", PulsoSurveyQuestionType.RATING, "Rate us", required = true),
                PulsoSurveyQuestion("nps", PulsoSurveyQuestionType.NPS, "Recommend us?", true, lowLabel = "No", highLabel = "Yes"),
                PulsoSurveyQuestion("plan", PulsoSurveyQuestionType.SINGLE, "Plan?", choices = listOf("Free", "Pro")),
                PulsoSurveyQuestion("uses", PulsoSurveyQuestionType.MULTIPLE, "Uses?", true, listOf("Charts", "Alerts", "Flags")),
                PulsoSurveyQuestion("why", PulsoSurveyQuestionType.TEXT, "Anything else?"),
            ),
    )

class SurveyUiTest {
    @Test
    fun answersFitEachQuestionType() {
        val (stars, nps, plan, uses, why) = SURVEY.questions
        assertEquals(5, answerOf(stars, 5))
        assertNull(answerOf(stars, 0))
        assertNull(answerOf(stars, "5"))
        assertEquals(0, answerOf(nps, 0))
        assertNull(answerOf(nps, 11))
        assertEquals("Pro", answerOf(plan, "Pro"))
        assertNull(answerOf(plan, "Team"))
        // Choices keep the survey's order, unknown ones are dropped, and none at all is no answer.
        assertEquals(listOf("Charts", "Flags"), answerOf(uses, arrayListOf("Flags", "Charts", "Other")))
        assertNull(answerOf(uses, arrayListOf<String>()))
        assertEquals("Fast", answerOf(why, "  Fast \n"))
        assertNull(answerOf(why, "   "))
        assertEquals(MAX_TEXT, (answerOf(why, "x".repeat(MAX_TEXT + 5)) as String).length)
    }

    @Test
    fun requiredQuestionsBlockSubmitAndSkippedOnesAreLeftOut() {
        assertEquals(listOf("stars", "nps", "uses"), missingRequired(SURVEY, emptyMap()))
        val drafts = mapOf("stars" to 4, "nps" to 9, "uses" to arrayListOf("Alerts"), "why" to " ")
        assertEquals(emptyList(), missingRequired(SURVEY, drafts))
        assertEquals(mapOf("stars" to 4, "nps" to 9, "uses" to listOf("Alerts")), answersOf(SURVEY, drafts))
        assertEquals(listOf("Charts"), toggle(null, "Charts"))
        assertEquals(listOf("Alerts"), toggle(arrayListOf("Charts", "Alerts"), "Charts"))
    }

    @Test
    fun surveysSurviveTheInstanceStateRoundTrip() {
        assertEquals(listOf(SURVEY), surveyListSaverRoundTrip(listOf(SURVEY)))
        val spanish = PulsoSurveyLabels("Encuesta", "Enviar", "Ahora no", "Obligatoria", "Responde", "Tu respuesta", "%1\$d de %2\$d")
        assertEquals("9 de 10", spanish.valueDescription(9, 10))
    }

    @Test
    fun recorderReportsShownOnceAndOneOutcomeThroughTheSdk() {
        val outcomes = CopyOnWriteArrayList<JSONObject>()
        val send = { url: URL, body: String ->
            if (url.path == "/v1/surveys/responses") {
                outcomes.add(JSONObject(body))
                """{"accepted":true}"""
            } else "{}"
        }
        val dir = Files.createTempDirectory("pulso-compose").toFile()
        val client = Pulso("pk_demo", "https://example.invalid", dir, "android", "1.0.0", send)
        val recorder = SurveyRecorder(client, SURVEY.id)
        recorder.shown()
        recorder.shown()
        assertTrue(recorder.complete(mapOf("stars" to 5, "nps" to 9, "uses" to listOf("Charts"))))
        assertFalse(recorder.dismiss())
        assertFalse(recorder.complete(mapOf("stars" to 1)))
        // A restored recorder that already recorded shown doesn't record it again.
        SurveyRecorder(client, "other", shown = true).apply {
            shown()
            assertTrue(dismiss())
        }
        client.flush().get()
        client.pendingSurveyResponses().get()
        assertEquals(listOf("shown", "completed", "dismissed"), outcomes.map { it.getString("kind") })
        assertEquals(listOf("checkout", "checkout", "other"), outcomes.map { it.getString("surveyId") })
        val answers = outcomes[1].getJSONObject("answers")
        assertEquals(9, answers.getInt("nps"))
        assertEquals("Charts", answers.getJSONArray("uses").getString(0))
        assertEquals(0, client.pendingSurveyResponses().get())
        client.close()
    }
}

@Suppress("UNCHECKED_CAST")
private fun surveyListSaverRoundTrip(surveys: List<PulsoSurvey>): List<PulsoSurvey> {
    val saved = ArrayList(surveys.map(::encodeSurvey))
    // What the instance state keeps must be serializable to a Bundle.
    java.io.ObjectOutputStream(java.io.ByteArrayOutputStream()).writeObject(saved)
    return saved.map(::decodeSurvey)
}
