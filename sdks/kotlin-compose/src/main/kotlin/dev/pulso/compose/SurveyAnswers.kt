package dev.pulso.compose

import dev.pulso.PulsoSurvey
import dev.pulso.PulsoSurveyQuestion
import dev.pulso.PulsoSurveyQuestionType

/** Longest text answer the server accepts. */
internal const val MAX_TEXT = 2000

/** Values of a rating (1 to 5) or NPS (0 to 10) scale. */
internal val PulsoSurveyQuestion.scale: IntRange
    get() = if (type == PulsoSurveyQuestionType.NPS) 0..10 else 1..5

/**
 * The answer to [question] in the form [dev.pulso.Pulso.completeSurvey] takes, or null when the person
 * left it empty or the draft doesn't fit the question: an Int on the scale, one of the choices, the
 * selected choices in their original order, or trimmed text of at most 2000 characters.
 */
internal fun answerOf(question: PulsoSurveyQuestion, draft: Any?): Any? =
    when (question.type) {
        PulsoSurveyQuestionType.RATING,
        PulsoSurveyQuestionType.NPS -> (draft as? Int)?.takeIf { it in question.scale }
        PulsoSurveyQuestionType.SINGLE -> (draft as? String)?.takeIf { it in question.choices }
        PulsoSurveyQuestionType.MULTIPLE -> {
            val picked = (draft as? Collection<*>).orEmpty()
            question.choices.filter { it in picked }.ifEmpty { null }
        }
        PulsoSurveyQuestionType.TEXT -> (draft as? String)?.trim()?.take(MAX_TEXT)?.ifEmpty { null }
    }

/** IDs of the required questions without an answer, in question order. */
internal fun missingRequired(survey: PulsoSurvey, drafts: Map<String, Any>): List<String> =
    survey.questions.filter { it.required && answerOf(it, drafts[it.id]) == null }.map { it.id }

/** The answers to send, keyed by question ID, leaving out the questions the person skipped. */
internal fun answersOf(survey: PulsoSurvey, drafts: Map<String, Any>): Map<String, Any> =
    survey.questions.mapNotNull { question -> answerOf(question, drafts[question.id])?.let { question.id to it } }.toMap()

/** Selects or clears [choice] in the draft of a multiple choice question. */
internal fun toggle(draft: Any?, choice: String): ArrayList<String> {
    val picked = ArrayList((draft as? Collection<*>).orEmpty().filterIsInstance<String>())
    if (!picked.remove(choice)) picked.add(choice)
    return picked
}
