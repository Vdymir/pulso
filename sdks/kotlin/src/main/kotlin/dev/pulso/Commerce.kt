package dev.pulso

import org.json.JSONArray
import org.json.JSONObject

/** Records the subscription status of a person when it changes. Runs on the worker. */
internal fun Pulso.subscriptionStatus(id: String, active: List<String>, entitlement: String?) {
    if (!enabled) return
    if (customer != id) {
        record("alias", JSONObject().put("externalId", id).put("provider", "revenuecat"))
        customer = id
        subscription = null
    }
    val keys = active.distinct().sorted()
    val premium = entitlement?.let { it in keys } ?: keys.isNotEmpty()
    extras["premium"] = premium
    val signature = premium to keys
    if (subscription != signature)
        record(
            "track",
            JSONObject()
                .put(
                    "name",
                    if (subscription == null) "subscription_status"
                    else "subscription_changed",
                )
                .put("props", JSONObject(extras).put("entitlements", JSONArray(keys))),
        )
    subscription = signature
}

/** Tracks the start and the result of [action], or the opening and closing of a paywall. */
internal fun <T> Pulso.purchaseFlow(
    kind: String,
    product: String?,
    cancelled: (Throwable) -> Boolean,
    action: () -> T,
): T {
    val props = if (product == null) emptyMap() else mapOf("product" to product)
    track(if (kind == "paywall") "paywall_viewed" else kind + "_started", props)
    try {
        val result = action()
        if (kind != "paywall") track(kind + "_completed", props)
        return result
    } catch (error: Throwable) {
        track(kind + if (cancelled(error)) "_cancelled" else "_failed", props)
        throw error
    } finally {
        if (kind == "paywall") track("paywall_closed")
    }
}
