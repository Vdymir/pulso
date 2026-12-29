package dev.pulso

import org.json.JSONArray
import org.json.JSONObject

// Removes identifiers from screen names, and secrets and personal data from everything the SDK records.

private val secret =
    Regex(
        "password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card",
        RegexOption.IGNORE_CASE,
    )
/** The end is optional, so that a long word without it is read once and not again from each of its characters. */
private val emailPattern = Regex("""[\w.+-]+(@[\w.-]+\.[a-z]{2,})?""", RegexOption.IGNORE_CASE)
private val bearer = Regex("""Bearer\s+\S+""", RegexOption.IGNORE_CASE)
private val querySecret =
    Regex("""([?&](?:token|key|password|secret)=)[^&\s]+""", RegexOption.IGNORE_CASE)
private val routeId = Regex("[0-9]+|[a-fA-F0-9-]{32,36}")
private val identifiers = setOf("id", "userId", "anonymousId", "externalId", "sessionId")

internal fun Pulso.route(name: String): String? {
    if (name in excludeScreens) return null
    val normalized =
        name.substringBefore('?').substringBefore('#').split('/').joinToString("/") {
            if (routeId.matches(it)) "[id]" else it
        }
    return normalized.takeIf { it.isNotBlank() && it !in excludeScreens }
}

private fun redactEmails(value: String) =
    if ('@' !in value) value
    else emailPattern.replace(value) { if (it.groupValues[1].isEmpty()) it.value else "[email]" }

private fun redactText(value: String) =
    querySecret.replace(bearer.replace(redactEmails(value), "Bearer [redacted]")) {
        it.groupValues[1] + "[redacted]"
    }

internal fun redact(value: Any, key: String = ""): Any =
    when {
        secret.containsMatchIn(key) -> "[redacted]"
        value is JSONObject ->
            JSONObject().also { copy ->
                value.keys().forEach { k -> copy.put(k, redact(value.get(k), k)) }
            }
        value is JSONArray ->
            JSONArray().also { copy ->
                repeat(value.length()) { copy.put(redact(value.get(it))) }
            }
        value is String && key !in identifiers -> redactText(value)
        else -> value
    }
