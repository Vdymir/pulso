package dev.pulso

import java.net.URI
import java.net.URLDecoder

/** Where an app open came from: the `utm_*` query parameters without their prefix. */
data class PulsoCampaign(
    val source: String? = null,
    val medium: String? = null,
    val campaign: String? = null,
    val term: String? = null,
    val content: String? = null,
) {
    /**
     * The allowed fields, trimmed and cut to 100 characters. Values that look like a URL, query or email are dropped.
     * Null when source, medium and campaign are all missing.
     */
    internal fun props(): Map<String, String>? {
        val out =
            linkedMapOf("source" to source, "medium" to medium, "campaign" to campaign, "term" to term, "content" to content)
                .mapNotNull { (key, raw) -> clean(raw)?.let { key to it } }
                .toMap()
        return if ((out["source"] ?: out["medium"] ?: out["campaign"]) == null) null else out
    }

    companion object {
        private fun clean(raw: String?): String? {
            val value = raw?.trim()?.take(100)?.trim() ?: return null
            return value.takeIf { it.isNotEmpty() && "://" !in it && it.none { c -> c in "@?&=" } }
        }

        /**
         * Reads the `utm_*` parameters of a deep or app link. Only those values are kept, never the URL.
         * Returns null when the link has no source, medium or campaign.
         */
        @JvmStatic
        fun fromUrl(url: String): PulsoCampaign? {
            val query = runCatching { URI(url).rawQuery }.getOrNull() ?: return null
            val params =
                query.split("&").mapNotNull { pair ->
                    val parts = pair.split("=", limit = 2)
                    if (parts.size != 2 || !parts[0].startsWith("utm_")) null
                    else runCatching { parts[0] to URLDecoder.decode(parts[1], "UTF-8") }.getOrNull()
                }.toMap()
            val campaign =
                PulsoCampaign(
                    params["utm_source"],
                    params["utm_medium"],
                    params["utm_campaign"],
                    params["utm_term"],
                    params["utm_content"],
                )
            return campaign.takeIf { it.props() != null }
        }
    }
}
