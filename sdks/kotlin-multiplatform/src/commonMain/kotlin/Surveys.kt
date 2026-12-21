package dev.pulso.shared

import kotlinx.serialization.json.*

/**
 * A survey the app may show, from [Pulso.surveys] or a [Pulso.onSurvey] listener. The app draws it
 * and reports [Pulso.surveyShown], [Pulso.dismissSurvey] or [Pulso.completeSurvey].
 */
data class PulsoSurvey(
    val id: String,
    val name: String,
    /** Event name that opens the survey, or null when the app may show it at any time. */
    val trigger: String?,
    /** Questions in the order to show them. */
    val questions: List<PulsoSurveyQuestion>,
)

data class PulsoSurveyQuestion(
    val id: String,
    val type: PulsoSurveyQuestionType,
    val prompt: String,
    val required: Boolean = false,
    /** Choices of single and multiple questions, empty for the other types. */
    val choices: List<String> = emptyList(),
    /** Labels for the ends of a rating or NPS scale. */
    val lowLabel: String? = null,
    val highLabel: String? = null,
)

/**
 * Answers to [Pulso.completeSurvey]: an Int for [RATING] (1 to 5) and [NPS] (0 to 10), a String
 * for [SINGLE] and [TEXT], and a List of Strings for [MULTIPLE].
 */
enum class PulsoSurveyQuestionType(val value: String) {
    RATING("rating"),
    NPS("nps"),
    SINGLE("single"),
    MULTIPLE("multiple"),
    TEXT("text"),
}

/**
 * Throw it from the host's post function for a response other than 200, so that survey outcomes the
 * server rejects (4xx other than 408 and 429) are dropped instead of retried.
 *
 * [retryAfter] is the `Retry-After` header of a 429 or 503 in whole seconds: [Pulso.flush] then returns
 * false without sending anything for that long, one hour at most. Null or a value below 1 is ignored.
 */
class PulsoHttpException(val status: Int, val retryAfter: Long?) : IllegalStateException("HTTP $status") {
    constructor(status: Int) : this(status, null)
}

private fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * Decodes a delivered survey leniently, so a newer server never breaks an older app: questions of an
 * unknown type are skipped, and the whole survey is skipped when one of them is required or when no
 * question is left.
 */
internal fun parseSurvey(json: JsonElement?): PulsoSurvey? {
    val survey = json as? JsonObject ?: return null
    val id = survey.text("id")?.takeIf { it.isNotEmpty() } ?: return null
    val raw = survey["questions"] as? JsonArray ?: return null
    val questions = mutableListOf<PulsoSurveyQuestion>()
    for (item in raw) {
        val question = parseQuestion(item as? JsonObject)
        if (question != null) questions.add(question)
        else if ((item as? JsonObject)?.get("required") == JsonPrimitive(true)) return null
    }
    if (questions.isEmpty()) return null
    return PulsoSurvey(id, survey.text("name") ?: "", survey.text("trigger"), questions)
}

private fun parseQuestion(json: JsonObject?): PulsoSurveyQuestion? {
    val id = json?.text("id") ?: return null
    val prompt = json.text("prompt") ?: return null
    val type = PulsoSurveyQuestionType.entries.firstOrNull { it.value == json.text("type") } ?: return null
    val withChoices = type == PulsoSurveyQuestionType.SINGLE || type == PulsoSurveyQuestionType.MULTIPLE
    val choices =
        (json["choices"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            ?: emptyList()
    if (withChoices && choices.isEmpty()) return null
    return PulsoSurveyQuestion(
        id,
        type,
        prompt,
        json["required"] == JsonPrimitive(true),
        if (withChoices) choices else emptyList(),
        json.text("lowLabel"),
        json.text("highLabel"),
    )
}

/** An answer value as given: numbers and strings as they are, lists as arrays of strings. */
internal fun answerJson(value: Any?): JsonElement =
    when (value) {
        is JsonElement -> value
        is Number -> JsonPrimitive(value)
        is String -> JsonPrimitive(value)
        is Boolean -> JsonPrimitive(value)
        is Iterable<*> -> JsonArray(value.map { answerJson(it) })
        is Array<*> -> JsonArray(value.map { answerJson(it) })
        null -> JsonNull
        else -> JsonPrimitive(value.toString())
    }
