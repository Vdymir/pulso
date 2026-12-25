package dev.pulso.shared

import kotlinx.serialization.json.*

/** Records the subscription status of a person when it changes. */
internal fun Pulso.subscriptionStatus(id: String, active: List<String>, entitlement: String?) {
    if (!enabled || closed) return
    if (customer != id) {
        linkRevenueCat(id)
        customer = id
        subscription = null
    }
    val keys = active.distinct().sorted()
    val premium = entitlement?.let { it in keys } ?: keys.isNotEmpty()
    setSuperProperties(buildJsonObject { put("premium", premium) })
    val signature = premium to keys
    if (signature != subscription)
        track(
            if (subscription == null) "subscription_status" else "subscription_changed",
            buildJsonObject { put("entitlements", JsonArray(keys.map { JsonPrimitive(it) })) },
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
    val props = buildJsonObject { product?.let { put("product", it) } }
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
