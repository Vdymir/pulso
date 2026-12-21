package dev.pulso.compose

import dev.pulso.Pulso

/**
 * Reports one presentation of a survey to the SDK: `shown` at most once, then either `completed` or
 * `dismissed`, never both. The flags are plain values so the composable can save them across
 * configuration changes and process death.
 */
internal class SurveyRecorder(
    private val client: Pulso,
    private val surveyId: String,
    shown: Boolean = false,
    finished: Boolean = false,
) {
    var shown = shown
        private set

    var finished = finished
        private set

    /** Records that the survey is on screen, once per presentation. */
    fun shown() {
        if (shown || finished) return
        shown = true
        client.surveyShown(surveyId)
    }

    /** Sends the answers. Returns false when the survey was already completed or dismissed. */
    fun complete(answers: Map<String, Any>): Boolean {
        if (finished) return false
        finished = true
        client.completeSurvey(surveyId, answers)
        return true
    }

    /** Records that the person closed the survey. Returns false when it was already finished. */
    fun dismiss(): Boolean {
        if (finished) return false
        finished = true
        client.dismissSurvey(surveyId)
        return true
    }
}
