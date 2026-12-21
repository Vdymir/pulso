package dev.pulso

import org.json.JSONObject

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
 * Thrown by the default sender for a response other than 200. Custom senders may throw it too.
 *
 * [retryAfter] is the `Retry-After` header of a 429 or 503 in whole seconds: the client then sends
 * nothing queued for that long, one hour at most. Null or a value below 1 keeps the usual schedule.
 */
class PulsoHttpException(val status: Int, val retryAfter: Long?) : IllegalStateException("HTTP $status") {
    constructor(status: Int) : this(status, null)
}

/** Whole seconds of a `Retry-After` header, or null for anything else (a date, a sign, a decimal). */
internal fun retryAfterSeconds(header: String?): Long? {
    val text = header?.trim()
    if (text.isNullOrEmpty() || text.any { it !in '0'..'9' }) return null
    return text.toLongOrNull() ?: Long.MAX_VALUE
}

/**
 * Decodes a delivered survey leniently, so a newer server never breaks an older app: questions of an
 * unknown type are skipped, and the whole survey is skipped when one of them is required or when no
 * question is left.
 */
internal fun parseSurvey(json: JSONObject?): PulsoSurvey? {
    val id = json?.opt("id") as? String ?: return null
    val raw = json.optJSONArray("questions") ?: return null
    if (id.isEmpty()) return null
    val questions = mutableListOf<PulsoSurveyQuestion>()
    for (index in 0 until raw.length()) {
        val item = raw.optJSONObject(index)
        val question = parseQuestion(item)
        if (question != null) questions.add(question)
        else if (item?.opt("required") == true) return null
    }
    if (questions.isEmpty()) return null
    return PulsoSurvey(id, json.opt("name") as? String ?: "", json.opt("trigger") as? String, questions)
}

private fun parseQuestion(json: JSONObject?): PulsoSurveyQuestion? {
    val id = json?.opt("id") as? String ?: return null
    val prompt = json.opt("prompt") as? String ?: return null
    val type = PulsoSurveyQuestionType.entries.firstOrNull { it.value == json.opt("type") } ?: return null
    val withChoices = type == PulsoSurveyQuestionType.SINGLE || type == PulsoSurveyQuestionType.MULTIPLE
    val list = json.optJSONArray("choices")
    val choices = if (list == null) emptyList() else (0 until list.length()).mapNotNull { list.opt(it) as? String }
    if (withChoices && choices.isEmpty()) return null
    return PulsoSurveyQuestion(
        id,
        type,
        prompt,
        json.opt("required") as? Boolean ?: false,
        if (withChoices) choices else emptyList(),
        json.opt("lowLabel") as? String,
        json.opt("highLabel") as? String,
    )
}
